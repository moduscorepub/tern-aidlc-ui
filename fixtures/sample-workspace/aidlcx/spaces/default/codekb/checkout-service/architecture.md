# Checkout Service — Architecture

- HTTP API gateway -> Payment orchestrator -> Idempotency store.
- Retries bounded by exponential backoff with jitter.
