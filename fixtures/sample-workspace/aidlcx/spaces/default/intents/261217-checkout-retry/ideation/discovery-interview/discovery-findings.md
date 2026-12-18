# Discovery Findings

- **E1:** Gateway returns HTTP 504 on transient upstream stalls (~0.4% of peak checkout volume).
- **E2:** Existing `Idempotency-Key` column already has a unique index in PostgreSQL.
