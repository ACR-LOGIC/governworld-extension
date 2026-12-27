// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
/**
 * Directional policy floor ratchet across local, Supabase, and GovernWorld Proxy.
 * Neither authority can ever downgrade or weaken a stricter floor set by another.
 */

export interface PolicyFloorInputs {
  localFloor: number;
  supabaseFloor: number;
  proxyFloor: number;
}

export function computeEffectivePolicyFloor(inputs: PolicyFloorInputs): number {
  const safe = (v: number): number => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  return Math.max(
    safe(inputs.localFloor),
    safe(inputs.supabaseFloor),
    safe(inputs.proxyFloor)
  );
}
