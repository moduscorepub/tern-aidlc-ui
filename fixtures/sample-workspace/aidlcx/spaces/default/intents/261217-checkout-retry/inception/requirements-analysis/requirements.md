# Requirements Specification

## Goal
Guarantee idempotent retry handling on transient checkout gateway timeouts without duplicate charges.

## Functional Requirements
- **FR-001:** Retry HTTP 502/503/504 up to 3 attempts with bounded exponential backoff + jitter.
- **FR-002:** Enforce unique `Idempotency-Key` replay returning cached receipt on retry.

## Non-Functional Requirements
- **NFR-001:** Total retry budget must not exceed 4,500 ms.

## Acceptance Criteria
- **AC-001:** Given a transient 504 followed by 200, When confirm runs, Then one charge succeeds and receipt is returned.
- **AC-002:** Given a duplicate Idempotency-Key, When confirm is retried, Then cached receipt is returned with zero second charge.
