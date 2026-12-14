import type { TrafficReading } from "./contracts";

export function evaluateBurstLimit(reading: TrafficReading, burstRatio = 2.0, queueLimit = 78, staleCutoff = 5) {
  if (reading.telemetryLagSeconds > staleCutoff) return "stale_guard";
  if (reading.burstMultiple >= burstRatio && reading.queueCapacityPct >= queueLimit) return "shed_burst";
  return "calm";
}
