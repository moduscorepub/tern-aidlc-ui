# Handoff Brief: Idempotent Payments Retry

## 1. Factual State (Deterministic)

- **Intent ID.** `261218-payments-retry`
- **Phase and stage.** `construction` / `units`
- **Architecture gate.** Approved by `carol@example.com` (`PRR_214@a1b2c3d4e5f6`)
- **Open unit.** `unit-ui` (unclaimed, target repo `orders-ui`)

## 2. Working Reasoning Digest (Bounded and Sanitized)

- **Immediate next step.** Claim `unit-ui` and display retry state banner wired to the new idempotency header.
- **Approaches tried and ruled out.** Fixed 1s retry sleep caused upstream gateway burst saturation under load.
