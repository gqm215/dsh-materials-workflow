# Architecture Decision Records

ADRs record decisions that are expensive to reverse or constrain future implementation. They are append-only: an accepted ADR is not rewritten; a later ADR supersedes it and links back.

- Format: [TEMPLATE.md](TEMPLATE.md)
- Naming: `NNNN-short-title.md`, monotonically increasing.
- Status: Proposed / Accepted / Superseded / Deprecated.

## Index

| ADR | Title | Status | Date |
|---|---|---|---|
| [0001](0001-dsh-native-bundle-no-standalone-service.md) | DSH-native bundle; no standalone service or custom UI | Accepted | 2026-12-30 |
| [0002](0002-workspace-files-source-of-truth.md) | Workspace files are the single source of truth with an enforced directory contract | Accepted | 2026-12-30 |
| [0003](0003-coverage-ledger-task-board-proof-pack.md) | Coverage ledger, persistent task board and proof pack as engine primitives | Accepted | 2026-12-30 |
| [0004](0004-verification-three-legs.md) | Verification: deterministic gates, independent verifier role and TLA+/TLC | Accepted | 2026-12-30 |
