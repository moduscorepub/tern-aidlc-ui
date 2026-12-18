# Repair Brief (TF-1)

- **Pinned Regression:** `TS-1` fails on current HEAD because `catch (err)` drops `Retry-After`.
- **Constraint:** Do not alter the pinned failing test file during repair.
