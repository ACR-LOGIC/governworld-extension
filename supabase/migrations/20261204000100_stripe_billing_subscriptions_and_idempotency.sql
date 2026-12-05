-- Migration 5: Stripe Billing, Idempotent Webhook Event Deduplication,
-- Dunning / Grace Periods, Subscription Recovery, and 402/410 Policy Delivery Parity.

-- 1. Extend public.organisations with Stripe billing & dunning state columns.
DO $$
DECLARE
  v_constraint_name text;
BEGIN
  SELECT c.conname INTO v_constraint_name
  FROM pg_constraint c
  JOIN pg_attribute a
    ON a.attrelid = c.conrelid
   AND a.attnum = ANY(c.conkey)
  WHERE c.conrelid = 'public.organisations'::regclass
    AND c.contype = 'c'
    AND a.attname = 'subscription_status'
  LIMIT 1;

  IF v_constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.organisations DROP CONSTRAINT %I', v_constraint_name);
  END IF;
END $$;

ALTER TABLE public.organisations
  ADD CONSTRAINT organisations_subscription_status_check
  CHECK (subscription_status IN ('trialing', 'active', 'past_due', 'lapsed', 'unpaid', 'canceled', 'incomplete'));

ALTER TABLE public.organisations
  ADD COLUMN IF NOT EXISTS stripe_customer_id text,
  ADD COLUMN IF NOT EXISTS stripe_subscription_id text,
  ADD COLUMN IF NOT EXISTS stripe_price_id text,
  ADD COLUMN IF NOT EXISTS billing_tier text NOT NULL DEFAULT 'free'
    CHECK (billing_tier IN ('free', 'starter', 'growth', 'enterprise')),
  ADD COLUMN IF NOT EXISTS current_period_end timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS past_due_since timestamptz,
  ADD COLUMN IF NOT EXISTS grace_period_ends_at timestamptz,
  ADD COLUMN IF NOT EXISTS dunning_attempt_count integer NOT NULL DEFAULT 0
    CHECK (dunning_attempt_count >= 0),
  ADD COLUMN IF NOT EXISTS last_hosted_invoice_url text,
  ADD COLUMN IF NOT EXISTS last_stripe_event_created bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS billing_updated_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS organisations_stripe_customer_id_unique_idx
  ON public.organisations (stripe_customer_id)
  WHERE stripe_customer_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS organisations_stripe_subscription_id_unique_idx
  ON public.organisations (stripe_subscription_id)
  WHERE stripe_subscription_id IS NOT NULL;

-- 2. Private idempotent Stripe webhook ledger in internal schema (never exposed via PostgREST).
CREATE TABLE IF NOT EXISTS internal.stripe_webhook_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  stripe_created bigint NOT NULL,
  organisation_id uuid REFERENCES public.organisations(id) ON DELETE SET NULL,
  stripe_customer_id text,
  stripe_subscription_id text,
  processing_status text NOT NULL DEFAULT 'processed'
    CHECK (processing_status IN ('processed', 'ignored_out_of_order', 'ignored_unmatched', 'failed')),
  error_message text,
  received_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  processed_at timestamptz
);

CREATE INDEX IF NOT EXISTS stripe_webhook_events_org_id_idx
  ON internal.stripe_webhook_events (organisation_id);

CREATE INDEX IF NOT EXISTS stripe_webhook_events_customer_created_idx
  ON internal.stripe_webhook_events (stripe_customer_id, stripe_created DESC);

ALTER TABLE internal.stripe_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal.stripe_webhook_events FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE internal.stripe_webhook_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE internal.stripe_webhook_events TO service_role;

DROP POLICY IF EXISTS stripe_webhook_events_deny_anon ON internal.stripe_webhook_events;
CREATE POLICY stripe_webhook_events_deny_anon
  ON internal.stripe_webhook_events
  FOR ALL
  TO anon
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS stripe_webhook_events_deny_authenticated ON internal.stripe_webhook_events;
CREATE POLICY stripe_webhook_events_deny_authenticated
  ON internal.stripe_webhook_events
  FOR ALL
  TO authenticated
  USING (false)
  WITH CHECK (false);

-- 3. Deterministic lapse helper (handles terminal states + expired past_due grace windows).
CREATE OR REPLACE FUNCTION internal.is_org_subscription_lapsed(
  p_status text,
  p_grace_ends_at timestamptz,
  p_now timestamptz DEFAULT timezone('utc', now())
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_status IN ('lapsed', 'canceled', 'unpaid') THEN
    RETURN true;
  END IF;
  IF p_status = 'past_due' AND p_grace_ends_at IS NOT NULL AND p_grace_ends_at <= p_now THEN
    RETURN true;
  END IF;
  RETURN false;
END;
$$;

-- 4. Atomic idempotent Stripe webhook event processor.
CREATE OR REPLACE FUNCTION internal.process_stripe_billing_event(
  p_event_id text,
  p_event_type text,
  p_stripe_created bigint,
  p_organisation_id uuid DEFAULT NULL,
  p_stripe_customer_id text DEFAULT NULL,
  p_stripe_subscription_id text DEFAULT NULL,
  p_stripe_price_id text DEFAULT NULL,
  p_billing_tier text DEFAULT NULL,
  p_paid_seat_count integer DEFAULT NULL,
  p_subscription_status text DEFAULT NULL,
  p_current_period_end timestamptz DEFAULT NULL,
  p_cancel_at_period_end boolean DEFAULT NULL,
  p_trial_ends_at timestamptz DEFAULT NULL,
  p_hosted_invoice_url text DEFAULT NULL,
  p_grace_days integer DEFAULT 7,
  p_authoritative boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_inserted_event_id text;
  v_org public.organisations%ROWTYPE;
  v_org_found boolean := false;
  v_grace_interval interval;
  v_next_attempts integer;
  v_next_grace_end timestamptz;
  v_next_status text;
  v_next_tier text;
  v_next_seats integer;
  v_before jsonb;
  v_after jsonb;
  v_action text;
BEGIN
  PERFORM internal.require_service_role();

  IF NULLIF(btrim(p_event_id), '') IS NULL OR NULLIF(btrim(p_event_type), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 400, 'error', 'Missing Stripe event_id or event_type');
  END IF;

  INSERT INTO internal.stripe_webhook_events (
    event_id,
    event_type,
    stripe_created,
    organisation_id,
    stripe_customer_id,
    stripe_subscription_id,
    processing_status,
    received_at
  ) VALUES (
    p_event_id,
    p_event_type,
    COALESCE(p_stripe_created, 0),
    p_organisation_id,
    NULLIF(btrim(p_stripe_customer_id), ''),
    NULLIF(btrim(p_stripe_subscription_id), ''),
    'processed',
    v_now
  )
  ON CONFLICT (event_id) DO NOTHING
  RETURNING event_id INTO v_inserted_event_id;

  IF v_inserted_event_id IS NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'status', 'already_processed',
      'event_id', p_event_id
    );
  END IF;

  -- Locate target organisation (explicit org ID -> subscription ID -> customer ID).
  IF p_organisation_id IS NOT NULL THEN
    SELECT * INTO v_org
    FROM public.organisations
    WHERE id = p_organisation_id
    FOR UPDATE;
    v_org_found := FOUND;
  END IF;

  IF NOT v_org_found AND NULLIF(btrim(p_stripe_subscription_id), '') IS NOT NULL THEN
    SELECT * INTO v_org
    FROM public.organisations
    WHERE stripe_subscription_id = btrim(p_stripe_subscription_id)
    FOR UPDATE;
    v_org_found := FOUND;
  END IF;

  IF NOT v_org_found AND NULLIF(btrim(p_stripe_customer_id), '') IS NOT NULL THEN
    SELECT * INTO v_org
    FROM public.organisations
    WHERE stripe_customer_id = btrim(p_stripe_customer_id)
    FOR UPDATE;
    v_org_found := FOUND;
  END IF;

  IF NOT v_org_found THEN
    UPDATE internal.stripe_webhook_events
    SET processing_status = 'ignored_unmatched',
        processed_at = v_now
    WHERE event_id = p_event_id;

    RETURN jsonb_build_object(
      'ok', false,
      'http_status', 404,
      'unmatched', true,
      'event_id', p_event_id,
      'error', 'No matching organisation found for Stripe billing event'
    );
  END IF;

  -- Out-of-order guard for unrefreshed event payloads; authoritative API-refreshed calls always apply.
  IF NOT COALESCE(p_authoritative, false)
     AND COALESCE(p_stripe_created, 0) < v_org.last_stripe_event_created
     AND p_event_type NOT IN ('checkout.session.completed', 'checkout.session.async_payment_succeeded') THEN
    UPDATE internal.stripe_webhook_events
    SET organisation_id = v_org.id,
        processing_status = 'ignored_out_of_order',
        processed_at = v_now
    WHERE event_id = p_event_id;

    RETURN jsonb_build_object(
      'ok', true,
      'ignored_out_of_order', true,
      'organisation_id', v_org.id,
      'event_id', p_event_id
    );
  END IF;

  v_grace_interval := make_interval(days => GREATEST(1, LEAST(COALESCE(p_grace_days, 7), 30)));
  v_before := jsonb_build_object(
    'subscription_status', v_org.subscription_status,
    'billing_tier', v_org.billing_tier,
    'paid_seat_count', v_org.paid_seat_count,
    'dunning_attempt_count', v_org.dunning_attempt_count
  );

  v_next_tier := CASE
    WHEN p_billing_tier IN ('free', 'starter', 'growth', 'enterprise') THEN p_billing_tier
    ELSE v_org.billing_tier
  END;
  v_next_seats := CASE
    WHEN p_paid_seat_count IS NOT NULL AND p_paid_seat_count >= 0 THEN p_paid_seat_count
    ELSE v_org.paid_seat_count
  END;

  IF p_event_type IN ('checkout.session.completed', 'checkout.session.async_payment_succeeded') THEN
    v_next_status := CASE
      WHEN p_subscription_status IN ('trialing', 'active', 'past_due', 'lapsed', 'unpaid', 'canceled', 'incomplete')
        THEN p_subscription_status
      ELSE 'active'
    END;

    UPDATE public.organisations
    SET stripe_customer_id = COALESCE(NULLIF(btrim(p_stripe_customer_id), ''), stripe_customer_id),
        stripe_subscription_id = COALESCE(NULLIF(btrim(p_stripe_subscription_id), ''), stripe_subscription_id),
        stripe_price_id = COALESCE(NULLIF(btrim(p_stripe_price_id), ''), stripe_price_id),
        billing_tier = v_next_tier,
        paid_seat_count = v_next_seats,
        subscription_status = v_next_status,
        current_period_end = COALESCE(p_current_period_end, current_period_end),
        cancel_at_period_end = COALESCE(p_cancel_at_period_end, false),
        trial_ends_at = COALESCE(p_trial_ends_at, trial_ends_at),
        past_due_since = NULL,
        grace_period_ends_at = NULL,
        dunning_attempt_count = 0,
        last_hosted_invoice_url = NULL,
        last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
        billing_updated_at = v_now
    WHERE id = v_org.id
    RETURNING * INTO v_org;

  ELSIF p_event_type IN ('customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.resumed') THEN
    v_next_status := CASE
      WHEN p_subscription_status IN ('trialing', 'active', 'past_due', 'lapsed', 'unpaid', 'canceled', 'incomplete')
        THEN p_subscription_status
      ELSE v_org.subscription_status
    END;

    IF v_next_status = 'past_due' THEN
      v_next_grace_end := COALESCE(v_org.grace_period_ends_at, v_now + v_grace_interval);
      UPDATE public.organisations
      SET stripe_customer_id = COALESCE(NULLIF(btrim(p_stripe_customer_id), ''), stripe_customer_id),
          stripe_subscription_id = COALESCE(NULLIF(btrim(p_stripe_subscription_id), ''), stripe_subscription_id),
          stripe_price_id = COALESCE(NULLIF(btrim(p_stripe_price_id), ''), stripe_price_id),
          billing_tier = v_next_tier,
          paid_seat_count = v_next_seats,
          subscription_status = CASE WHEN v_next_grace_end <= v_now THEN 'lapsed' ELSE 'past_due' END,
          current_period_end = COALESCE(p_current_period_end, current_period_end),
          cancel_at_period_end = COALESCE(p_cancel_at_period_end, cancel_at_period_end),
          trial_ends_at = COALESCE(p_trial_ends_at, trial_ends_at),
          past_due_since = COALESCE(past_due_since, v_now),
          grace_period_ends_at = v_next_grace_end,
          last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
          billing_updated_at = v_now
      WHERE id = v_org.id
      RETURNING * INTO v_org;
    ELSIF v_next_status IN ('active', 'trialing') THEN
      UPDATE public.organisations
      SET stripe_customer_id = COALESCE(NULLIF(btrim(p_stripe_customer_id), ''), stripe_customer_id),
          stripe_subscription_id = COALESCE(NULLIF(btrim(p_stripe_subscription_id), ''), stripe_subscription_id),
          stripe_price_id = COALESCE(NULLIF(btrim(p_stripe_price_id), ''), stripe_price_id),
          billing_tier = v_next_tier,
          paid_seat_count = v_next_seats,
          subscription_status = v_next_status,
          current_period_end = COALESCE(p_current_period_end, current_period_end),
          cancel_at_period_end = COALESCE(p_cancel_at_period_end, cancel_at_period_end),
          trial_ends_at = p_trial_ends_at,
          past_due_since = NULL,
          grace_period_ends_at = NULL,
          dunning_attempt_count = 0,
          last_hosted_invoice_url = NULL,
          last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
          billing_updated_at = v_now
      WHERE id = v_org.id
      RETURNING * INTO v_org;
    ELSE
      UPDATE public.organisations
      SET stripe_customer_id = COALESCE(NULLIF(btrim(p_stripe_customer_id), ''), stripe_customer_id),
          stripe_subscription_id = COALESCE(NULLIF(btrim(p_stripe_subscription_id), ''), stripe_subscription_id),
          stripe_price_id = COALESCE(NULLIF(btrim(p_stripe_price_id), ''), stripe_price_id),
          billing_tier = v_next_tier,
          paid_seat_count = CASE WHEN v_next_status IN ('canceled', 'unpaid', 'lapsed') THEN 0 ELSE v_next_seats END,
          subscription_status = v_next_status,
          current_period_end = COALESCE(p_current_period_end, current_period_end),
          cancel_at_period_end = COALESCE(p_cancel_at_period_end, cancel_at_period_end),
          trial_ends_at = COALESCE(p_trial_ends_at, trial_ends_at),
          last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
          billing_updated_at = v_now
      WHERE id = v_org.id
      RETURNING * INTO v_org;
    END IF;

  ELSIF p_event_type = 'customer.subscription.deleted' THEN
    -- Terminal cancellation: never delete or unlink paired seats (fail-closed local continuity).
    UPDATE public.organisations
    SET stripe_customer_id = COALESCE(NULLIF(btrim(p_stripe_customer_id), ''), stripe_customer_id),
        stripe_subscription_id = COALESCE(NULLIF(btrim(p_stripe_subscription_id), ''), stripe_subscription_id),
        subscription_status = 'canceled',
        cancel_at_period_end = false,
        paid_seat_count = 0,
        current_period_end = COALESCE(p_current_period_end, current_period_end),
        last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
        billing_updated_at = v_now
    WHERE id = v_org.id
    RETURNING * INTO v_org;

  ELSIF p_event_type = 'customer.subscription.paused' THEN
    UPDATE public.organisations
    SET stripe_customer_id = COALESCE(NULLIF(btrim(p_stripe_customer_id), ''), stripe_customer_id),
        stripe_subscription_id = COALESCE(NULLIF(btrim(p_stripe_subscription_id), ''), stripe_subscription_id),
        subscription_status = 'lapsed',
        current_period_end = COALESCE(p_current_period_end, current_period_end),
        last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
        billing_updated_at = v_now
    WHERE id = v_org.id
    RETURNING * INTO v_org;

  ELSIF p_event_type = 'customer.subscription.trial_will_end' THEN
    UPDATE public.organisations
    SET trial_ends_at = COALESCE(p_trial_ends_at, trial_ends_at),
        last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
        billing_updated_at = v_now
    WHERE id = v_org.id
    RETURNING * INTO v_org;

  ELSIF p_event_type = 'invoice.paid' THEN
    v_next_status := CASE
      WHEN p_subscription_status IN ('trialing', 'active') THEN p_subscription_status
      ELSE 'active'
    END;
    UPDATE public.organisations
    SET stripe_customer_id = COALESCE(NULLIF(btrim(p_stripe_customer_id), ''), stripe_customer_id),
        stripe_subscription_id = COALESCE(NULLIF(btrim(p_stripe_subscription_id), ''), stripe_subscription_id),
        stripe_price_id = COALESCE(NULLIF(btrim(p_stripe_price_id), ''), stripe_price_id),
        billing_tier = v_next_tier,
        paid_seat_count = v_next_seats,
        subscription_status = v_next_status,
        current_period_end = COALESCE(p_current_period_end, current_period_end),
        past_due_since = NULL,
        grace_period_ends_at = NULL,
        dunning_attempt_count = 0,
        last_hosted_invoice_url = NULL,
        last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
        billing_updated_at = v_now
    WHERE id = v_org.id
    RETURNING * INTO v_org;

  ELSIF p_event_type IN ('invoice.payment_failed', 'invoice.payment_action_required', 'checkout.session.async_payment_failed') THEN
    v_next_attempts := v_org.dunning_attempt_count + 1;
    v_next_grace_end := COALESCE(v_org.grace_period_ends_at, v_now + v_grace_interval);
    v_next_status := CASE
      WHEN v_next_attempts >= 4 OR v_next_grace_end <= v_now THEN 'lapsed'
      ELSE 'past_due'
    END;

    UPDATE public.organisations
    SET stripe_customer_id = COALESCE(NULLIF(btrim(p_stripe_customer_id), ''), stripe_customer_id),
        stripe_subscription_id = COALESCE(NULLIF(btrim(p_stripe_subscription_id), ''), stripe_subscription_id),
        subscription_status = v_next_status,
        past_due_since = COALESCE(past_due_since, v_now),
        grace_period_ends_at = v_next_grace_end,
        dunning_attempt_count = v_next_attempts,
        last_hosted_invoice_url = COALESCE(NULLIF(btrim(p_hosted_invoice_url), ''), last_hosted_invoice_url),
        last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
        billing_updated_at = v_now
    WHERE id = v_org.id
    RETURNING * INTO v_org;

  ELSIF p_event_type = 'invoice.marked_uncollectible' THEN
    UPDATE public.organisations
    SET subscription_status = 'lapsed',
        grace_period_ends_at = LEAST(COALESCE(grace_period_ends_at, v_now), v_now),
        last_hosted_invoice_url = COALESCE(NULLIF(btrim(p_hosted_invoice_url), ''), last_hosted_invoice_url),
        last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
        billing_updated_at = v_now
    WHERE id = v_org.id
    RETURNING * INTO v_org;

  ELSE
    UPDATE public.organisations
    SET last_stripe_event_created = GREATEST(last_stripe_event_created, COALESCE(p_stripe_created, 0)),
        billing_updated_at = v_now
    WHERE id = v_org.id
    RETURNING * INTO v_org;
  END IF;

  UPDATE internal.stripe_webhook_events
  SET organisation_id = v_org.id,
      stripe_customer_id = COALESCE(stripe_customer_id, v_org.stripe_customer_id),
      stripe_subscription_id = COALESCE(stripe_subscription_id, v_org.stripe_subscription_id),
      processing_status = 'processed',
      processed_at = v_now
  WHERE event_id = p_event_id;

  v_after := jsonb_build_object(
    'event_id', p_event_id,
    'event_type', p_event_type,
    'subscription_status', v_org.subscription_status,
    'billing_tier', v_org.billing_tier,
    'paid_seat_count', v_org.paid_seat_count,
    'dunning_attempt_count', v_org.dunning_attempt_count,
    'grace_period_ends_at', v_org.grace_period_ends_at
  );

  v_action := left('system.billing_' || regexp_replace(p_event_type, '[^a-zA-Z0-9_]+', '_', 'g'), 120);

  INSERT INTO public.audit_log (organisation_id, admin_id, action, target_type, target_id, before, after)
  VALUES (v_org.id, NULL, v_action, 'organisation', v_org.id, v_before, v_after);

  RETURN jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'event_id', p_event_id,
    'organisation_id', v_org.id,
    'subscription_status', v_org.subscription_status,
    'billing_tier', v_org.billing_tier,
    'paid_seat_count', v_org.paid_seat_count,
    'is_lapsed', internal.is_org_subscription_lapsed(v_org.subscription_status, v_org.grace_period_ends_at, v_now)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_process_stripe_billing_event(
  p_event_id text,
  p_event_type text,
  p_stripe_created bigint,
  p_organisation_id uuid DEFAULT NULL,
  p_stripe_customer_id text DEFAULT NULL,
  p_stripe_subscription_id text DEFAULT NULL,
  p_stripe_price_id text DEFAULT NULL,
  p_billing_tier text DEFAULT NULL,
  p_paid_seat_count integer DEFAULT NULL,
  p_subscription_status text DEFAULT NULL,
  p_current_period_end timestamptz DEFAULT NULL,
  p_cancel_at_period_end boolean DEFAULT NULL,
  p_trial_ends_at timestamptz DEFAULT NULL,
  p_hosted_invoice_url text DEFAULT NULL,
  p_grace_days integer DEFAULT 7,
  p_authoritative boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM internal.require_service_role();
  RETURN internal.process_stripe_billing_event(
    p_event_id,
    p_event_type,
    p_stripe_created,
    p_organisation_id,
    p_stripe_customer_id,
    p_stripe_subscription_id,
    p_stripe_price_id,
    p_billing_tier,
    p_paid_seat_count,
    p_subscription_status,
    p_current_period_end,
    p_cancel_at_period_end,
    p_trial_ends_at,
    p_hosted_invoice_url,
    p_grace_days,
    p_authoritative
  );
END;
$$;

-- 5. Billing context & Stripe customer binding RPCs for admin endpoints.
CREATE OR REPLACE FUNCTION public.rpc_get_org_billing_context(p_admin_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_admin public.admins%ROWTYPE;
  v_org public.organisations%ROWTYPE;
  v_active_seat_count integer;
BEGIN
  PERFORM internal.require_service_role();

  SELECT * INTO v_admin FROM public.admins WHERE id = p_admin_id;
  IF NOT FOUND OR v_admin.status <> 'active' OR v_admin.must_change_password THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'Admin account is not active');
  END IF;

  SELECT * INTO v_org FROM public.organisations WHERE id = v_admin.organisation_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 404, 'error', 'Organisation not found');
  END IF;

  SELECT count(*)::integer INTO v_active_seat_count
  FROM public.seats s
  WHERE s.organisation_id = v_org.id
    AND s.status IN ('code_issued', 'paired');

  RETURN jsonb_build_object(
    'ok', true,
    'organisation_id', v_org.id,
    'organisation_name', v_org.name,
    'admin_email', v_admin.email,
    'admin_role', v_admin.role,
    'subscription_status', v_org.subscription_status,
    'billing_tier', v_org.billing_tier,
    'paid_seat_count', v_org.paid_seat_count,
    'active_seat_count', v_active_seat_count,
    'stripe_customer_id', v_org.stripe_customer_id,
    'stripe_subscription_id', v_org.stripe_subscription_id,
    'stripe_price_id', v_org.stripe_price_id,
    'current_period_end', v_org.current_period_end,
    'cancel_at_period_end', v_org.cancel_at_period_end,
    'trial_ends_at', v_org.trial_ends_at,
    'past_due_since', v_org.past_due_since,
    'grace_period_ends_at', v_org.grace_period_ends_at,
    'dunning_attempt_count', v_org.dunning_attempt_count,
    'last_hosted_invoice_url', v_org.last_hosted_invoice_url,
    'is_lapsed', internal.is_org_subscription_lapsed(v_org.subscription_status, v_org.grace_period_ends_at, v_now)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_bind_org_stripe_customer(
  p_admin_id uuid,
  p_stripe_customer_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin public.admins%ROWTYPE;
  v_org public.organisations%ROWTYPE;
  v_trimmed_customer text := NULLIF(btrim(p_stripe_customer_id), '');
BEGIN
  PERFORM internal.require_service_role();

  IF v_trimmed_customer IS NULL OR v_trimmed_customer NOT LIKE 'cus_%' THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 400, 'error', 'Valid Stripe customer ID required');
  END IF;

  SELECT * INTO v_admin FROM public.admins WHERE id = p_admin_id;
  IF NOT FOUND OR v_admin.status <> 'active' OR v_admin.must_change_password OR v_admin.role <> 'primary' THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'Primary admin required');
  END IF;

  SELECT * INTO v_org FROM public.organisations WHERE id = v_admin.organisation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 404, 'error', 'Organisation not found');
  END IF;

  IF v_org.stripe_customer_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'already_bound', true,
      'organisation_id', v_org.id,
      'stripe_customer_id', v_org.stripe_customer_id
    );
  END IF;

  UPDATE public.organisations
  SET stripe_customer_id = v_trimmed_customer,
      billing_updated_at = timezone('utc', now())
  WHERE id = v_org.id
  RETURNING * INTO v_org;

  INSERT INTO public.audit_log (organisation_id, admin_id, action, target_type, target_id, after)
  VALUES (v_org.id, v_admin.id, 'organisation.stripe_customer_bound', 'organisation', v_org.id, jsonb_build_object('stripe_customer_id', v_trimmed_customer));

  RETURN jsonb_build_object(
    'ok', true,
    'already_bound', false,
    'organisation_id', v_org.id,
    'stripe_customer_id', v_org.stripe_customer_id
  );
END;
$$;

-- 6. Harden policy delivery, heartbeat, pairing, and manual status RPCs for 402/410 parity.
CREATE OR REPLACE FUNCTION internal.deliver_policy_for_seat(p_token_hash text, p_installation_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_revocation_reason text;
  v_session jsonb;
  v_org_status text;
  v_grace_ends_at timestamptz;
  v_resolved jsonb;
BEGIN
  PERFORM internal.require_service_role();

  SELECT ss.revocation_reason INTO v_revocation_reason
  FROM internal.seat_sessions ss
  WHERE ss.token_hash = p_token_hash
  LIMIT 1;

  IF v_revocation_reason = 'replaced_by_repairing' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'http_status', 410,
      'status', 'replaced_by_repairing',
      'error', 'This browser instance was replaced by a newer pairing.'
    );
  END IF;

  v_session := internal.verify_seat_session(p_token_hash, p_installation_id);
  IF NOT COALESCE((v_session ->> 'ok')::boolean, false) THEN
    RETURN v_session;
  END IF;

  SELECT o.subscription_status, o.grace_period_ends_at
    INTO v_org_status, v_grace_ends_at
  FROM public.organisations o
  WHERE o.id = (v_session ->> 'organisation_id')::uuid;

  IF internal.is_org_subscription_lapsed(v_org_status, v_grace_ends_at, v_now) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'http_status', 402,
      'status', 'subscription_lapsed',
      'fail_closed_continuity', true,
      'error', 'Subscription lapsed; cease cloud sync and preserve local enforcement locks.'
    );
  END IF;

  v_resolved := internal.resolve_effective_policy((v_session ->> 'seat_id')::uuid);
  RETURN jsonb_build_object(
    'ok', true,
    'status', 'active',
    'subscription_status', v_org_status,
    'grace_period_ends_at', v_grace_ends_at,
    'organisation_id', v_resolved -> 'organisation_id',
    'organisation_name', v_resolved -> 'organisation_name',
    'seat_id', v_resolved -> 'seat_id',
    'installation_id', v_resolved -> 'installation_id',
    'unlocked', v_resolved -> 'unlocked',
    'unlocked_features', COALESCE(v_resolved -> 'unlocked_features', '[]'::jsonb),
    'policy_seq', v_resolved -> 'policy_seq',
    'policy', v_resolved -> 'policy'
  );
END;
$$;

CREATE OR REPLACE FUNCTION internal.ingest_heartbeat_atomic(
  p_token_hash text,
  p_installation_id text,
  p_seat_id uuid,
  p_organisation_id uuid,
  p_extension_version text,
  p_browser_name text,
  p_browser_version text,
  p_platform text,
  p_policy_version integer,
  p_policy_status text,
  p_health_status text,
  p_reported_policy jsonb,
  p_browser_family text DEFAULT 'unknown',
  p_lifecycle_state text DEFAULT 'online',
  p_clean_shutdown_flag boolean DEFAULT false,
  p_last_clean_shutdown_at timestamptz DEFAULT NULL,
  p_policy_hash text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_session jsonb;
  v_org_status text;
  v_grace_ends_at timestamptz;
  v_revocation_reason text;
BEGIN
  PERFORM internal.require_service_role();

  SELECT ss.revocation_reason INTO v_revocation_reason
  FROM internal.seat_sessions ss
  WHERE ss.token_hash = p_token_hash
  LIMIT 1;

  IF v_revocation_reason = 'replaced_by_repairing' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'http_status', 410,
      'status', 'replaced_by_repairing',
      'error', 'This browser instance was replaced by a newer pairing.'
    );
  END IF;

  v_session := internal.verify_seat_session(p_token_hash, p_installation_id);
  IF NOT COALESCE((v_session ->> 'ok')::boolean, false) THEN
    RETURN v_session;
  END IF;

  IF (v_session ->> 'seat_id')::uuid <> p_seat_id
     OR (v_session ->> 'organisation_id')::uuid <> p_organisation_id THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'Heartbeat identity mismatch');
  END IF;

  SELECT o.subscription_status, o.grace_period_ends_at
    INTO v_org_status, v_grace_ends_at
  FROM public.organisations o
  WHERE o.id = p_organisation_id;

  IF internal.is_org_subscription_lapsed(v_org_status, v_grace_ends_at, v_now) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'http_status', 402,
      'status', 'subscription_lapsed',
      'fail_closed_continuity', true,
      'error', 'Subscription lapsed; cease cloud sync and preserve local enforcement locks.'
    );
  END IF;

  INSERT INTO public.heartbeat_state (
    seat_id,
    received_at,
    extension_version,
    browser_name,
    browser_version,
    platform,
    policy_version,
    policy_status,
    health_status,
    reported_policy,
    browser_family,
    lifecycle_state,
    clean_shutdown_flag,
    last_clean_shutdown_at,
    policy_hash
  ) VALUES (
    p_seat_id,
    v_now,
    p_extension_version,
    p_browser_name,
    p_browser_version,
    p_platform,
    p_policy_version,
    p_policy_status,
    p_health_status,
    COALESCE(p_reported_policy, '{}'::jsonb),
    COALESCE(NULLIF(btrim(p_browser_family), ''), 'unknown'),
    COALESCE(NULLIF(btrim(p_lifecycle_state), ''), 'online'),
    COALESCE(p_clean_shutdown_flag, false),
    p_last_clean_shutdown_at,
    p_policy_hash
  )
  ON CONFLICT (seat_id) DO UPDATE SET
    received_at = EXCLUDED.received_at,
    extension_version = EXCLUDED.extension_version,
    browser_name = EXCLUDED.browser_name,
    browser_version = EXCLUDED.browser_version,
    platform = EXCLUDED.platform,
    policy_version = EXCLUDED.policy_version,
    policy_status = EXCLUDED.policy_status,
    health_status = EXCLUDED.health_status,
    reported_policy = EXCLUDED.reported_policy,
    browser_family = EXCLUDED.browser_family,
    lifecycle_state = EXCLUDED.lifecycle_state,
    clean_shutdown_flag = EXCLUDED.clean_shutdown_flag,
    last_clean_shutdown_at = COALESCE(EXCLUDED.last_clean_shutdown_at, public.heartbeat_state.last_clean_shutdown_at),
    policy_hash = COALESCE(EXCLUDED.policy_hash, public.heartbeat_state.policy_hash);

  UPDATE public.seats
  SET last_heartbeat_at = v_now
  WHERE id = p_seat_id;

  UPDATE public.seat_browser_instances
  SET lifecycle_state = COALESCE(NULLIF(btrim(p_lifecycle_state), ''), 'online'),
      clean_shutdown_flag = COALESCE(p_clean_shutdown_flag, false),
      last_clean_shutdown_at = COALESCE(p_last_clean_shutdown_at, last_clean_shutdown_at),
      last_heartbeat_at = v_now
  WHERE seat_id = p_seat_id
    AND installation_id = p_installation_id
    AND status = 'active';

  RETURN jsonb_build_object(
    'ok', true,
    'received_at', v_now,
    'lifecycle_state', COALESCE(NULLIF(btrim(p_lifecycle_state), ''), 'online'),
    'subscription_status', v_org_status,
    'grace_period_ends_at', v_grace_ends_at,
    'unlocked', (v_session ->> 'unlocked')::boolean,
    'policy_version', (v_session ->> 'policy_seq')::bigint
  );
END;
$$;

CREATE OR REPLACE FUNCTION internal.generate_pairing_code_atomic(
  p_admin_id uuid,
  p_seat_id uuid,
  p_code_hash text,
  p_lookup_hash text,
  p_expires_at timestamptz,
  p_target_email_hash text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_admin public.admins%ROWTYPE;
  v_org public.organisations%ROWTYPE;
  v_seat public.seats%ROWTYPE;
  v_active_count integer;
  v_code_id uuid;
  v_effective_email_hash text;
BEGIN
  PERFORM internal.require_service_role();

  SELECT * INTO v_admin FROM public.admins WHERE id = p_admin_id;
  IF NOT FOUND OR v_admin.status <> 'active' OR v_admin.must_change_password THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'Admin account is not active');
  END IF;

  SELECT * INTO v_org FROM public.organisations WHERE id = v_admin.organisation_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 404, 'error', 'Organisation not found');
  END IF;

  IF NOT internal.admin_has_permission(v_admin, 'code.manage') THEN
    INSERT INTO public.audit_log (organisation_id, admin_id, action, target_type, target_id, before)
    VALUES (v_org.id, v_admin.id, 'security.refused', 'seat', p_seat_id, jsonb_build_object('attempted_action', 'code.generate'));
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'Missing code.manage permission');
  END IF;

  IF internal.is_org_subscription_lapsed(v_org.subscription_status, v_org.grace_period_ends_at, v_now) THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 402, 'status', 'subscription_lapsed', 'error', 'Subscription lapsed; renew billing before issuing pairing codes.');
  END IF;

  SELECT * INTO v_seat FROM public.seats WHERE id = p_seat_id AND organisation_id = v_org.id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 404, 'error', 'Seat not found');
  END IF;

  IF v_seat.status = 'revoked' THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 409, 'error', 'Seat is revoked');
  END IF;

  v_effective_email_hash := COALESCE(NULLIF(btrim(p_target_email_hash), ''), v_seat.user_email_hash);

  UPDATE public.pairing_codes
  SET revoked_at = v_now
  WHERE seat_id = v_seat.id
    AND used_at IS NULL
    AND revoked_at IS NULL
    AND expires_at <= v_now;

  IF FOUND AND v_seat.status = 'code_issued' THEN
    UPDATE public.seats SET status = 'free' WHERE id = v_seat.id;
    v_seat.status := 'free';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pairing_codes pc
    WHERE pc.seat_id = v_seat.id
      AND pc.used_at IS NULL
      AND pc.revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 409, 'error', 'Seat already has an active pairing code');
  END IF;

  SELECT count(*)::integer INTO v_active_count
  FROM public.seats s
  WHERE s.organisation_id = v_org.id
    AND s.id <> v_seat.id
    AND (
      s.status = 'paired'
      OR (
        s.status = 'code_issued'
        AND EXISTS (
          SELECT 1 FROM public.pairing_codes pc
          WHERE pc.seat_id = s.id
            AND pc.used_at IS NULL
            AND pc.revoked_at IS NULL
            AND pc.expires_at > v_now
        )
      )
    );

  IF v_seat.status <> 'paired' AND (v_org.paid_seat_count <= 0 OR v_active_count >= v_org.paid_seat_count) THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'No free paid seats available');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.pairing_codes pc
    WHERE pc.code_lookup_hash = p_lookup_hash
      AND pc.used_at IS NULL
      AND pc.revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 409, 'error', 'CODE_COLLISION');
  END IF;

  INSERT INTO public.pairing_codes (
    organisation_id,
    seat_id,
    code_hash,
    code_lookup_hash,
    target_email_hash,
    created_by_admin_id,
    expires_at
  ) VALUES (
    v_org.id,
    v_seat.id,
    p_code_hash,
    p_lookup_hash,
    v_effective_email_hash,
    v_admin.id,
    p_expires_at
  )
  RETURNING id INTO v_code_id;

  IF v_effective_email_hash IS NOT NULL AND v_seat.user_email_hash IS NULL THEN
    UPDATE public.seats SET user_email_hash = v_effective_email_hash WHERE id = v_seat.id;
  END IF;

  IF v_seat.status = 'free' THEN
    UPDATE public.seats SET status = 'code_issued' WHERE id = v_seat.id;
  END IF;

  INSERT INTO public.audit_log (organisation_id, admin_id, action, target_type, target_id, after)
  VALUES (
    v_org.id,
    v_admin.id,
    'code.generate',
    'seat',
    v_seat.id,
    jsonb_build_object('code_id', v_code_id, 'expires_at', p_expires_at, 'email_bound', v_effective_email_hash IS NOT NULL)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'code_id', v_code_id,
    'seat_id', v_seat.id,
    'organisation_id', v_org.id,
    'organisation_name', v_org.name,
    'expires_at', p_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION internal.redeem_pairing_code_atomic(
  p_lookup_hash text,
  p_code_hash text,
  p_installation_id text,
  p_ip_hash text,
  p_session_token_hash text,
  p_session_expires_at timestamptz,
  p_browser_family text DEFAULT 'unknown',
  p_user_email_hash text DEFAULT NULL,
  p_device_activation_hash text DEFAULT NULL,
  p_confirm_replace boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_keys text[];
  v_k text;
  v_locked boolean := false;
  v_candidate public.pairing_codes%ROWTYPE;
  v_org public.organisations%ROWTYPE;
  v_seat public.seats%ROWTYPE;
  v_code public.pairing_codes%ROWTYPE;
  v_existing_instance public.seat_browser_instances%ROWTYPE;
  v_effective_email_hash text;
  v_paired_count integer;
  v_new_fails integer;
  v_policy jsonb;
BEGIN
  PERFORM internal.require_service_role();

  SELECT array_agg(k ORDER BY k) INTO v_keys
  FROM unnest(ARRAY['inst:' || p_installation_id, 'ip:' || p_ip_hash]) AS k;

  FOREACH v_k IN ARRAY v_keys LOOP
    INSERT INTO internal.redemption_rate_limits (scope_key, failure_count, window_started_at, updated_at)
    VALUES (v_k, 0, v_now, v_now)
    ON CONFLICT (scope_key) DO NOTHING;
  END LOOP;

  SELECT EXISTS (
    SELECT 1
    FROM internal.redemption_rate_limits rl
    WHERE rl.scope_key = ANY(v_keys)
      AND rl.locked_until IS NOT NULL
      AND rl.locked_until > v_now
    FOR UPDATE
  ) INTO v_locked;

  IF v_locked THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 429, 'error', 'That code could not be accepted');
  END IF;

  SELECT * INTO v_candidate
  FROM public.pairing_codes pc
  WHERE pc.code_lookup_hash = p_lookup_hash
    AND pc.used_at IS NULL
    AND pc.revoked_at IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT * INTO v_candidate
    FROM public.pairing_codes pc
    WHERE pc.code_lookup_hash = p_lookup_hash
    ORDER BY pc.created_at DESC
    LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    PERFORM internal.record_redemption_failure_keys(v_keys, v_now);
    RETURN jsonb_build_object('ok', false, 'http_status', 400, 'error', 'That code could not be accepted');
  END IF;

  SELECT * INTO v_org FROM public.organisations WHERE id = v_candidate.organisation_id FOR UPDATE;
  SELECT * INTO v_seat FROM public.seats WHERE id = v_candidate.seat_id FOR UPDATE;
  SELECT * INTO v_code FROM public.pairing_codes WHERE id = v_candidate.id FOR UPDATE;

  IF NOT FOUND THEN
    PERFORM internal.record_redemption_failure_keys(v_keys, v_now);
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'That code could not be accepted');
  END IF;

  IF v_code.code_hash IS DISTINCT FROM p_code_hash THEN
    v_new_fails := v_code.failed_attempts + 1;
    UPDATE public.pairing_codes
    SET failed_attempts = v_new_fails,
        revoked_at = CASE WHEN v_new_fails >= 5 AND revoked_at IS NULL THEN v_now ELSE revoked_at END
    WHERE id = v_code.id;

    IF v_new_fails >= 5 AND v_seat.status = 'code_issued' THEN
      UPDATE public.seats SET status = 'free' WHERE id = v_seat.id;
    END IF;

    PERFORM internal.record_redemption_failure_keys(v_keys, v_now);
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'That code could not be accepted');
  END IF;

  IF v_code.used_at IS NOT NULL THEN
    UPDATE public.pairing_codes SET failed_attempts = failed_attempts + 1 WHERE id = v_code.id;
    INSERT INTO public.audit_log (organisation_id, admin_id, action, target_type, target_id, after)
    VALUES (v_org.id, NULL, 'system.code_redeem_replay', 'seat', v_seat.id, jsonb_build_object('code_id', v_code.id));
    PERFORM internal.record_redemption_failure_keys(v_keys, v_now);
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'That code could not be accepted');
  END IF;

  IF v_code.revoked_at IS NOT NULL
     OR v_code.expires_at <= v_now
     OR v_code.failed_attempts >= 5
     OR v_seat.status = 'revoked' THEN
    v_new_fails := v_code.failed_attempts + 1;
    UPDATE public.pairing_codes
    SET failed_attempts = v_new_fails,
        revoked_at = CASE WHEN v_new_fails >= 5 AND revoked_at IS NULL THEN v_now ELSE revoked_at END
    WHERE id = v_code.id;

    IF v_new_fails >= 5 AND v_seat.status = 'code_issued' THEN
      UPDATE public.seats SET status = 'free' WHERE id = v_seat.id;
    END IF;

    INSERT INTO public.audit_log (organisation_id, admin_id, action, target_type, target_id, after)
    VALUES (v_org.id, NULL, 'system.code_redeem_rejected', 'seat', v_seat.id, jsonb_build_object('code_id', v_code.id));
    PERFORM internal.record_redemption_failure_keys(v_keys, v_now);
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'That code could not be accepted');
  END IF;

  IF internal.is_org_subscription_lapsed(v_org.subscription_status, v_org.grace_period_ends_at, v_now) THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 402, 'status', 'subscription_lapsed', 'error', 'Subscription lapsed; renew billing before pairing new devices.');
  END IF;

  v_effective_email_hash := COALESCE(NULLIF(btrim(p_user_email_hash), ''), v_code.target_email_hash, v_seat.user_email_hash);
  IF v_code.target_email_hash IS NOT NULL AND NULLIF(btrim(p_user_email_hash), '') IS NOT NULL
     AND v_code.target_email_hash IS DISTINCT FROM btrim(p_user_email_hash) THEN
    PERFORM internal.record_redemption_failure_keys(v_keys, v_now);
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'That code could not be accepted');
  END IF;

  SELECT * INTO v_existing_instance
  FROM public.seat_browser_instances sbi
  WHERE sbi.organisation_id = v_org.id
    AND sbi.status = 'active'
    AND sbi.browser_family = COALESCE(NULLIF(btrim(p_browser_family), ''), 'unknown')
    AND sbi.installation_id <> p_installation_id
    AND (
      (v_effective_email_hash IS NOT NULL AND sbi.user_email_hash = v_effective_email_hash)
      OR sbi.seat_id = v_seat.id
    )
  LIMIT 1
  FOR UPDATE;

  IF FOUND AND NOT COALESCE(p_confirm_replace, false) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'http_status', 409,
      'code', 'DUPLICATE_BROWSER_CONFLICT',
      'browser_family', v_existing_instance.browser_family,
      'existing_instance_id', v_existing_instance.installation_id,
      'error', 'Duplicate active browser extension requires user confirmation to replace.'
    );
  END IF;

  IF FOUND AND COALESCE(p_confirm_replace, false) THEN
    UPDATE public.seat_browser_instances
    SET status = 'replaced',
        replaced_at = v_now
    WHERE id = v_existing_instance.id;

    UPDATE internal.seat_sessions
    SET revoked_at = v_now,
        revocation_reason = 'replaced_by_repairing'
    WHERE seat_id = v_existing_instance.seat_id
      AND installation_id = v_existing_instance.installation_id
      AND revoked_at IS NULL;

    INSERT INTO public.audit_log (organisation_id, admin_id, action, target_type, target_id, after)
    VALUES (
      v_org.id,
      NULL,
      'system.browser_instance_replaced',
      'seat',
      v_seat.id,
      jsonb_build_object('browser_family', p_browser_family, 'replaced_installation_id', v_existing_instance.installation_id)
    );
  END IF;

  SELECT count(*)::integer INTO v_paired_count
  FROM public.seats s
  WHERE s.organisation_id = v_org.id
    AND s.id <> v_seat.id
    AND s.status = 'paired';

  IF v_seat.status <> 'paired' AND (v_org.paid_seat_count <= 0 OR v_paired_count >= v_org.paid_seat_count) THEN
    PERFORM internal.record_redemption_failure_keys(v_keys, v_now);
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'That code could not be accepted');
  END IF;

  UPDATE public.pairing_codes
  SET used_at = v_now
  WHERE id = v_code.id;

  UPDATE public.seats
  SET status = 'paired',
      installation_id = p_installation_id,
      user_email_hash = COALESCE(v_effective_email_hash, user_email_hash),
      unlocked = false,
      unlocked_features = '[]'::jsonb,
      paired_at = COALESCE(paired_at, v_now)
  WHERE id = v_seat.id;

  INSERT INTO public.seat_browser_instances (
    organisation_id,
    seat_id,
    user_email_hash,
    browser_family,
    installation_id,
    device_activation_hash,
    status,
    lifecycle_state,
    paired_at
  ) VALUES (
    v_org.id,
    v_seat.id,
    v_effective_email_hash,
    COALESCE(NULLIF(btrim(p_browser_family), ''), 'unknown'),
    p_installation_id,
    p_device_activation_hash,
    'active',
    'online',
    v_now
  );

  INSERT INTO internal.seat_sessions (
    seat_id,
    organisation_id,
    installation_id,
    token_hash,
    token_generation,
    created_at,
    rotated_at,
    expires_at,
    revoked_at,
    revocation_reason
  ) VALUES (
    v_seat.id,
    v_org.id,
    p_installation_id,
    p_session_token_hash,
    1,
    v_now,
    NULL,
    p_session_expires_at,
    NULL,
    NULL
  )
  ON CONFLICT (seat_id) DO UPDATE SET
    organisation_id = EXCLUDED.organisation_id,
    installation_id = EXCLUDED.installation_id,
    token_hash = EXCLUDED.token_hash,
    token_generation = internal.seat_sessions.token_generation + 1,
    rotated_at = NULL,
    expires_at = EXCLUDED.expires_at,
    revoked_at = NULL,
    revocation_reason = NULL;

  DELETE FROM internal.redemption_rate_limits WHERE scope_key = 'inst:' || p_installation_id;

  INSERT INTO public.audit_log (organisation_id, admin_id, action, target_type, target_id, after)
  VALUES (
    v_org.id,
    NULL,
    'system.seat_paired',
    'seat',
    v_seat.id,
    jsonb_build_object('installation_id', p_installation_id, 'browser_family', p_browser_family)
  );

  v_policy := internal.resolve_effective_policy(v_seat.id);

  RETURN jsonb_build_object(
    'ok', true,
    'organisation_id', v_org.id,
    'organisation_name', v_org.name,
    'seat_id', v_seat.id,
    'unlocked', false,
    'unlocked_features', '[]'::jsonb,
    'browser_family', COALESCE(NULLIF(btrim(p_browser_family), ''), 'unknown'),
    'session_expires_at', p_session_expires_at,
    'policy_seq', v_org.policy_seq,
    'policy', v_policy -> 'policy'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_set_org_subscription_status(
  p_admin_id uuid,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin public.admins%ROWTYPE;
  v_org public.organisations%ROWTYPE;
BEGIN
  PERFORM internal.require_service_role();

  IF p_status NOT IN ('trialing', 'active', 'past_due', 'lapsed', 'unpaid', 'canceled', 'incomplete') THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 400, 'error', 'Invalid subscription_status');
  END IF;

  SELECT * INTO v_admin FROM public.admins WHERE id = p_admin_id;
  IF NOT FOUND OR v_admin.status <> 'active' OR v_admin.must_change_password OR v_admin.role <> 'primary' THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 403, 'error', 'Primary admin required');
  END IF;

  UPDATE public.organisations
  SET subscription_status = p_status,
      billing_updated_at = timezone('utc', now())
  WHERE id = v_admin.organisation_id
  RETURNING * INTO v_org;

  INSERT INTO public.audit_log (organisation_id, admin_id, action, target_type, target_id, after)
  VALUES (v_org.id, v_admin.id, 'organisation.subscription_status', 'organisation', v_org.id, jsonb_build_object('subscription_status', p_status));

  RETURN jsonb_build_object('ok', true, 'organisation_id', v_org.id, 'subscription_status', v_org.subscription_status);
END;
$$;

-- 7. Enforce least-privilege EXECUTE grants (service_role only) on all internal and public RPCs.
REVOKE ALL ON FUNCTION
  internal.is_org_subscription_lapsed(text, timestamptz, timestamptz),
  internal.process_stripe_billing_event(text, text, bigint, uuid, text, text, text, text, integer, text, timestamptz, boolean, timestamptz, text, integer, boolean),
  internal.deliver_policy_for_seat(text, text),
  internal.ingest_heartbeat_atomic(text, text, uuid, uuid, text, text, text, text, integer, text, text, jsonb, text, text, boolean, timestamptz, text),
  internal.generate_pairing_code_atomic(uuid, uuid, text, text, timestamptz, text),
  internal.redeem_pairing_code_atomic(text, text, text, text, text, timestamptz, text, text, text, boolean)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  internal.is_org_subscription_lapsed(text, timestamptz, timestamptz),
  internal.process_stripe_billing_event(text, text, bigint, uuid, text, text, text, text, integer, text, timestamptz, boolean, timestamptz, text, integer, boolean),
  internal.deliver_policy_for_seat(text, text),
  internal.ingest_heartbeat_atomic(text, text, uuid, uuid, text, text, text, text, integer, text, text, jsonb, text, text, boolean, timestamptz, text),
  internal.generate_pairing_code_atomic(uuid, uuid, text, text, timestamptz, text),
  internal.redeem_pairing_code_atomic(text, text, text, text, text, timestamptz, text, text, text, boolean)
TO service_role;

REVOKE ALL ON FUNCTION
  public.rpc_process_stripe_billing_event(text, text, bigint, uuid, text, text, text, text, integer, text, timestamptz, boolean, timestamptz, text, integer, boolean),
  public.rpc_get_org_billing_context(uuid),
  public.rpc_bind_org_stripe_customer(uuid, text),
  public.rpc_generate_pairing_code(uuid, uuid, text, text, timestamptz, text),
  public.rpc_redeem_pairing_code(text, text, text, text, text, timestamptz, text, text, text, boolean),
  public.rpc_ingest_heartbeat(text, text, uuid, uuid, text, text, text, text, integer, text, text, jsonb, text, text, boolean, timestamptz, text),
  public.rpc_set_org_subscription_status(uuid, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.rpc_process_stripe_billing_event(text, text, bigint, uuid, text, text, text, text, integer, text, timestamptz, boolean, timestamptz, text, integer, boolean),
  public.rpc_get_org_billing_context(uuid),
  public.rpc_bind_org_stripe_customer(uuid, text),
  public.rpc_generate_pairing_code(uuid, uuid, text, text, timestamptz, text),
  public.rpc_redeem_pairing_code(text, text, text, text, text, timestamptz, text, text, text, boolean),
  public.rpc_ingest_heartbeat(text, text, uuid, uuid, text, text, text, text, integer, text, text, jsonb, text, text, boolean, timestamptz, text),
  public.rpc_set_org_subscription_status(uuid, text)
TO service_role;
