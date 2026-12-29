# ADR-0003: Coverage ledger, persistent task board and proof pack as engine primitives

- Status: Accepted
- Date: 2026-12-30

## Context

Examples such as PPT→textbook, open-book review guides and reference reviews require proving that every source unit was actually considered and every user requirement was addressed. Merely summarising or "finding no problems" is not acceptable evidence. Long tasks require coordinating many subagents across sessions.

## Decision

- The engine provides first-class primitives:
  - **coverage ledger** — workflow definitions declare unit types/extraction rules; the engine owns schema, states (used/cited/uncertain/failed/excluded+reason) and completeness gates;
  - **requirement traceability matrix** — each requirement maps to artifact location and evidence;
  - **claim–source mapping and authority/conflict ledger** — every key claim traces to anchors; authority order is explicit; conflicts recorded and adjudicated;
  - **persistent task board** — workspace-file DAG/work packages claimed by subagents; review and independent verification are tasks too;
  - **proof pack** — independent `evidence/<req-id>/` with machine evidence, human-readable report, hashes, reproducible commands and samples.
- Internal status/provenance markers never appear in final deliverables; unresolved gaps are disclosed only in the proof report and conversation summary.

## Consequences

- Workflow definitions become broader but declarative; new workflows reuse the same primitives.
- More artifacts and storage per run; cleanup is explicit and user-controlled.
- Verification can be audited independently of the final document's prose.
