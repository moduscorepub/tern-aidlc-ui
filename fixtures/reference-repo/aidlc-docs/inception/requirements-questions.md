# Requirements Clarification — Checkout Burst Rate Limiter
<!-- Preserve this header comment verbatim across clickable answers -->

## Q1: Stale telemetry safety behavior during upstream outages
How should the traffic monitor behave if upstream queue metrics lag past the stale cutoff?
- [x] Freeze into amber Stale Guard and alert platform operations automatically
- [ ] Hold the last known reading with a quiet elapsed timer
[Answer]: Freeze into amber Stale Guard and alert platform operations automatically

## Q2: Daily operations burst summary
Should triggered burst-shedding windows appear in the end-of-day operations summary?
- [ ] Yes, log anonymized burst counts and recovery duration
- [ ] No, keep visible only on the real-time operator view
[Answer]:

## Q3: Cross-region zero-data blueprint export
Should locking this specification publish a customer-stripped blueprint to the regional catalogue?
- [ ] Yes, publish closed-enum visual and threshold blueprint (0 customer bytes)
- [ ] Keep scoped strictly to the primary region
[Answer]:
