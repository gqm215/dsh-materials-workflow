# ADR-0002: Workspace files are the single source of truth with an enforced directory contract

- Status: Accepted
- Date: 2026-12-30

## Context

Runs must be portable, auditable, reproducible and Git-friendly. Users need clean deliverables separated from working artifacts. Earlier 0.1.0 placed runs under `runs/<id>/...`.

## Decision

- Workspace files are the only source of truth; DSH storage holds only session/UI temporary state.
- Enforced default layout per requirement/preload-declared directories:
  - `requirements/<req-id>.json` — effective requirement;
  - `_dsh/` — working directory: intermediate artifacts, task board, ledger, logs, snapshots;
  - `deliverables/<req-id>/` — final deliverables only;
  - `evidence/<req-id>/` — independent proof pack (machine JSON + human-readable report).
- The engine validates boundaries, timestamps/cleanup, and refuses silent omissions.
- History is never auto-deleted; zero telemetry; schema versions are explicit with migration paths.

## Consequences

- 0.1.0 `runs/` layout is superseded; migration/read compatibility is required per baseline §2.3.
- Users can inspect, diff and archive everything without a database; multi-process access requires file locks (see verification model).
- DSH UI must not become a hidden second store.
