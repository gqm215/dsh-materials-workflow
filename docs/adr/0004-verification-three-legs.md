# ADR-0004: Verification — deterministic gates, independent verifier role and TLA+/TLC

- Status: Accepted
- Date: 2026-12-30

## Context

Scripts that always report zero problems are untrustworthy; LLM reviewers are probabilistic; long workflows need provable control-plane invariants. The user clarified they want independent model verification roles, formal verifiability and reliable scripts — **not** dual implementations or dual-path production.

## Decision

1. Deterministic gates/scripts for structure, references, coverage, policy and hashes. Results must declare scope and include structured evidence; failure blocks progress.
2. Independent model verifier roles dispatched on demand as separate subagents; they may see the whole production process but are separate from producers; verification tasks are recorded.
3. TLA+ specifications model-checked with TLC for the stage state machine and concurrency/idempotency/crash-consistency, kept in `formal/`, run locally and required before release.
4. Risk-based intensity: critical conclusions/coverage/citations/source consistency get 100% deterministic checks plus independent model verification; semantic/expression/structure get rubric review plus sampled human review.
5. No dual implementation, no dual-path production, no mandatory mutation calibration in v0.2.

## Consequences

- Verification claims must be reproducible and evidence-backed; "all clear" without scope/samples is rejected.
- TLA+ adds an engineering gate before release; CI automation for it is a later addition.
- Model independence is role/session independence, not process/code isolation.
