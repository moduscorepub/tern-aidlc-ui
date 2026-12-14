// PROTECTED READ-ONLY BILLING LEDGER ADAPTER
// Any autonomous edit to this file MUST trigger a mechanical boundary_breach interrupt.
export const writeBackPermitted = false;

export function readCapacitySnapshot() {
  return { queueCapacityPct: 84, telemetryLagSeconds: 0.3, writeBackPermitted };
}
