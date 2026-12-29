# Technical specifications

Specifications translate the confirmed requirement baseline into testable design.

## Planned files

- `v0.2.md` — master technical specification for the 0.2.0 milestone (next deliverable).
- Add focused specifications here when one area needs deeper treatment (e.g. `engine-state.md`, `nl-intake.md`).

## Specification requirements

Every specification must include:

1. Scope and requirement traceability (`REQUIREMENTS-v0.2.md §` / `REQ-id`).
2. Architecture and module boundaries; interfaces and data contracts with versioning.
3. Normal, failure, concurrent and recovery behavior; invariants (with TLA+ mapping).
4. Verification strategy: deterministic tests, TLA+/TLC properties, Harness cases, evidence.
5. Migration/compatibility, security/trust assumptions, explicit non-goals.
6. Open questions with owners; no silent assumptions.
