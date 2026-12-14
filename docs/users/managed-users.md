# Managed users (administrator-paired)

Managed mode is the optional, opt-in organizational mode. A seat is paired to an organization with a one-time pairing code; pairing and policy synchronization run through a pinned Supabase backend origin declared in the extension manifest. Standalone installs that never pair make zero network requests.

## What an administrator sees

Management visibility is limited to:

- **Install** status (whether the extension is installed/paired),
- **Pairing** status (which seat is paired),
- **Health** status (closed-schema heartbeat: status enums, timestamps, browser family, policy/extension versions and hashes),
- **Policy** status (which signed policy version is applied).

## What an administrator never sees

GovernWorld is a managed policy-enforcement tool, not monitoring or surveillance. An administrator never sees:

- browsing history or visited URLs,
- search terms or page content,
- credentials, emails, or chats,
- files or document contents,
- priority items, client profiles, or custom rules.

The paid tier does **not** track employees or their history. Scan content has no network path in either mode: detection, OCR, and redaction run locally on the user's device, and only the closed-schema metadata above is synchronized when a seat is explicitly paired.

## Pricing

Starter — 7 seats, $29/month ($20/month beta). Growth — 20 seats, $69/month ($49/month beta). Enterprise — 50 seats, $249/month (proposed only, not yet offered). Single-user use stays free with no account — see [free single-user use](free-single-user.md).



---

Last verified on: December 14, 2026
