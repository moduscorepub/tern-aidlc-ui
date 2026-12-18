# Specification Summary

- **Goal:** Bound transient gateway retries to 3 attempts with jittered backoff while guaranteeing zero duplicate charges via idempotency keys.
- **Units:** `U1` (Idempotency Store Guard), `U2` (Bounded Retry Orchestrator).
- **Verification Command:** `bun test tests/checkout/`
- **Sensors:** 4/4 specification sensors passed (`required-sections`, `upstream-coverage`, `contract-change-gate`, `delivery-readiness`).
