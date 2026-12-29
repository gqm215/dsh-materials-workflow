# ADR-0001: DSH-native bundle; no standalone service or custom UI

- Status: Accepted
- Date: 2026-12-30

## Context

Reliability of the workflow must not depend on prompt instructions (Skills) alone. The product should be reusable by other DSH users. The user explicitly rejected opening another port or maintaining a separate panel/service, and chose zero custom UI for v0.2.

## Decision

- Ship as a DSH bundle: Host plugin tools + bundled workflow definitions/presets + docs/metadata.
- All capabilities execute inside the DSH Host process; state and evidence live in the workspace as files.
- No standalone HTTP service, no additional listening port, no custom Web/Client UI in v0.2.
- Pure CLI is only an engine-level verification/test surface.

## Consequences

- Interaction happens in existing DSH session surfaces (tool results, commands, workspace/evidence files).
- Product features are bounded by DSH plugin APIs; upgrades must track DSH 0.4.x.
- A future UI, if any, must be a native DSH Client plugin inside the existing GUI, never a separate service.
