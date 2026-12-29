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
| [0005](0005-run-lifecycle-identity-and-directory-contract.md) | Run lifecycle, identity and directory contract (amends ADR-0002) | Accepted | 2026-12-30 |
| [0006](0006-command-and-nl-entry.md) | Command and natural-language entry | Accepted | 2026-12-30 |
| [0007](0007-definition-v2-yaml-and-governance.md) | Definition v2, YAML data definitions and governance | Accepted | 2026-12-30 |
| [0008](0008-concurrency-persistence-lock-journal.md) | Concurrency, persistence, cross-process lock and journal | Accepted | 2026-12-30 |
| [0009](0009-independent-verification-and-trust-boundaries.md) | Independent verification protocol, provenance and trust boundaries | Accepted | 2026-12-30 |
| [0010](0010-harness-metrics-and-baselines.md) | Harness metrics, quality thresholds and frozen baselines | Accepted | 2026-12-30 |

> 0005–0010: Accepted by lead in PR-00 (2026-12-30) per spec v0.2.0 rev4. 0005 修订 ADR-0002；0009 扩展 ADR-0004。
