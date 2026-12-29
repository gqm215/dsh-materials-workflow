# Roadmap

## v0.2.0 (planned)

Scope is frozen in [REQUIREMENTS-v0.2.md](REQUIREMENTS-v0.2.md). This release is delivered as one completed milestone, internally executed as **spec → implementation → verification**, and published to npm only after all release gates pass.

### Deliverables

- Data-driven workflow and preset loading (YAML primary, JSON accepted; workspace > user > bundle), built-in + workspace command validators.
- `/流程名 [--flags] 自然语言…` commands and the generic `/materials` fallback; rule-based natural-language requirement intake; requirement materialization to `requirements/<req-id>.json`.
- Engine primitives: source-unit coverage ledger, requirement traceability matrix, claim–source mapping, authority/conflict ledger, persistent workspace task board (DAG), enforced directory contract (`_dsh/`, `deliverables/`, `evidence/`), file lock/atomic state.
- Three workflows: `general-refine`, `faithful-reconstruct` (PPT → textbook/LaTeX PDF), `review-guide` (review + parameterized open-book preset).
- Built-in presets: strict digest card, research/due-diligence report, expand brief, generic custom template, review handbook/explain, open-book material, PPT → textbook.
- Extraction/rendering split: deterministic md/txt/docx/pptx extraction; PDF/HTML/OCR via existing skills; md/html deterministic rendering; docx/pptx/pdf via DSH Office tools/skills; single-file HTML; template override; LaTeX/Tesseract preflight.
- Verification three legs: deterministic gates, independent verifier role (on-demand subagent), TLA+ / TLC model checking of state machine, concurrency, idempotency, crash consistency.
- Proof pack in independent `evidence/<req-id>/`: machine JSON + human-readable report; final deliverables stay clean of internal markers.
- Harness: deterministic fixtures, NL intake corpus and metrics, output-quality rubric evaluation with absolute + relative thresholds blocking release.
- Migration/compatibility for 0.1.0 data; npm package identity `dsh-materials-workflow@0.2.0`, DSH `0.4.x`.

### Required gates

- TLA+ specs and TLC runs pass (local script; must pass before release).
- Deterministic tests and fixtures pass on Linux and Windows.
- Harness thresholds: critical-field accuracy ≥95%, ask-when-needed recall ≥95%, wrong-default rate ≤1%, invalid starts = 0; no relative regression.
- Requirements/ADR/traceability/changelog updated; packaging dry run reviewed.

### Out of scope for 0.2

- Standalone service/port/custom UI, generic BPM platform, security hardening program, dual implementation/dual-path production, mandatory verifier mutation calibration, `reference-review` workflow, XLSX/CSV/audio/video as formal inputs, XLSX output, data-defined operator registry (fixed seven operators + extension point), hosted CI gates for TLC (added later), remote repository setup beyond this GitHub repo.

## Later candidates

- `reference-review`: exhaustive reference enumeration, multi-source lookup, reading, coverage and synthesis for 1000+ work units; external search through DSH web/MCP/CLI.
- Hosted CI for TLC and Harness regression gates.
- Data-defined operator registry.
- Additional verification hardening (mutation fixtures, sampled audit tooling).
- Optional native DSH Client view (never a separate service or port).
