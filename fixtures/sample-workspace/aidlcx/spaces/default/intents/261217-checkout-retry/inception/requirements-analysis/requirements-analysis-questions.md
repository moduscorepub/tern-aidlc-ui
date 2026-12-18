# Specification Questions

<!-- Preserved comment: do not drop during patching -->

## Q1: Retry Jitter Strategy
Which backoff jitter distribution should the retry orchestrator use?

A. Full jitter (uniform 0..cap)
B. Equal jitter (half-cap + uniform half-cap)
C. Fixed deterministic intervals (250ms, 500ms, 1000ms)
X. Other (please specify)

[Answer]:

## Q2: Retry Budget Telemetry
Where should exhausted retry metrics emit?

A. Structured logger and OpenTelemetry counter
B. Structured logger only
X. Other (please specify)

[Answer]: A - Structured logger and OpenTelemetry counter
