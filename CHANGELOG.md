# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-30 (unreleased; implemented / verification pending)

Core implementation is complete; the release gate has **not** passed and 0.2.0 has **not** been published to npm. See [Verification status](#verification-status) below and [docs/ROADMAP.md](docs/ROADMAP.md).

### Added

- **Nine Host tools** (replacing the four v0.1 tools): `materials_start`, `materials_status`, `materials_submit`, `materials_approve`, `materials_revise`, `materials_resume`, `materials_task`, `materials_ledger`, `materials_verify`. Identity (owner/producer/verifier) comes from the host execution context; arguments are strictly validated; results carry Chinese `text` plus structured JSON.
- **Three data-defined workflows**: `general-refine`, `faithful-reconstruct` (PPT/handout → textbook, LaTeX PDF), `review-guide` (review/open-book material); **seven presets**: `digest-card`, `research-report`, `expand-brief`, `custom-template`, `ppt2book`, `review-handbook`, `open-book`; fixed seven operators; `rubrics/base-v1.yaml` with per-preset overrides (effective rubric snapshotted).
- **Slash-command and natural-language entry**: `/materials <preset|workflow>` fallback plus nine built-in commands (`/general-refine`, `/digest-card`, `/research-report`, `/expand-brief`, `/faithful-reconstruct`, `/ppt2book`, `/review-guide`, `/review-handbook`, `/open-book`); prefix flags (`--mode`, `--ops`, `--format`, `--structure`, `--sources`, `--accept`, `--audience`, `--language`, `--min-chars`), `--set key=value`, `--yes`, `--help`, `--` terminator; workspace/user custom definitions.
- **Rule-based NL intake**: host-injected authoritative user utterance + two-layer grounding (quote substring + deterministic value derivation), provenance per field, conflict/ambiguity/negation handling, `preview` / `needs_input` / `pendingQuestions`; model-reported confidence/conflicts are not used; no authoritative utterance → never start from pure NL.
- **Requirement materialization**: engine-written `requirements/<req-id>.json` (schema v2) and byte-identical run snapshot; auto `<preset>-<date>-<hex>` or explicit `reqId`; idempotent start; start request archived in `.workflow/request.json`.
- **Run engine primitives**: state schema v2 with `revision` (control plane) and `dataRevisions` (coverage/board/evidence), CAS + idempotency, per-run file lock, journal-based recovery, single publish transaction, ownership hand-off (`materials_resume`), reconfirmation (`materials_revise` / major gaps), confirmation and approval records with subject hashes.
- **Directory contract**: default work dir `_dsh/`, deliverables `deliverables/<req-id>/`, evidence `evidence/<req-id>/`, engine-owned `requirements/`; `_dsh/.intake/`, `_dsh/migrations/`; overwrite-free req-id allocation; completion cleanup checks.
- **Coverage ledger, task board and traceability**: unit enumerators (`file`, `section`, `slide`, `image`, `question`), unit state machine with required reasons for `excluded`, gaps/conflicts/authority ledgers, requirement traceability matrix, persistent DAG task board with claim/lease/heartbeat/output contracts, producer/verifier role closure and verification-task materialization.
- **Independent verification protocol**: `materials_verify` (`next`/`claim`/`submit`/`status`, `run` required), independent-session role enforcement, structured reports bound to subject hashes, stale-report reopening, rubric weighted-average/threshold recomputation by the engine, final rendered-candidate approval subject.
- **Extraction**: built-in deterministic md/txt, DOCX (OOXML unpack; DTD/external entities rejected) and PPTX extraction with anchors, statuses and index (`extraction/`); skill/tool extraction contract for PDF/HTML/OCR/images; extraction statuses feed gaps and never enter final deliverables.
- **Rendering, templates and clean**: adapters `builtin-md`, `builtin-html`, `latex-pdf` (engine-run `xelatex`), `office-docx`, `office-pptx`, `office-pdf`; engine-generated `render.json`; `final-map` protocol and key-claim location checks; workspace template overrides snapshotted per run; single-file offline HTML; clean scanning of rendered artifacts (md/html/docx/pptx/pdf sidecar and `.tex`); citation policy `references`/`none` and `externalLinks` handling.
- **Toolchain preflight** (`00_intake/toolchain.json`): hard blockers for missing `xelatex`+`ctex` (faithful PDF) and non-present Office route; runtime warnings for OCR language packs/`pdftotext`; release-gate requirements for real Chinese OCR and Office/pdftotext smoke are documented and **not yet satisfied**.
- **Proof pack and reproduction**: independent `evidence/<req-id>/` with `manifest.json`, deterministic `report.md`/`report.html`, traceability/coverage/claims/sources/conflicts/gaps/checks/verification/approvals/board/commands/artifacts/reproductions JSON, provenance classes, hash-sealed manifest; CLI `verify`, `claim`, `evidence verify [--deep]`; completion disclosure in tool/CLI output.
- **CLI** `bin/materials.mjs`: `runs`, `status`, `verify`, `claim`, `evidence verify`, `migrate`, `definitions validate`; fixed exit codes; read-only by default (only `migrate` writes).
- **v0.1 compatibility and migration**: v1 `runs/` read-only (`legacy:true`, write attempts → `LEGACY_RUN_READ_ONLY`); `migrate [--run] [--dry-run] [--json]` non-destructive, idempotent, interrupt-safe; legacy archive runs, legacy requirements/evidence, unsupported-item reports (`xlsx`/`txt` archived only); see [docs/MIGRATION-0.1-to-0.2.md](docs/MIGRATION-0.1-to-0.2.md).
- **Verification assets**: unit tests under `tests/unit/` (including adapter, DSH, CLI, migration and harness tests), NL replay corpus/candidates/thresholds/baselines, quality rubric evaluation harness and templates (`harness/quality/`, not run for real yet), TLA+ specs `formal/` (`StageMachine`, `ConcurrentCommit` + three negative controls), release gate script (`npm run release:gate`, G1–G13), `npm run harness:nl|quality|tests|freeze`.
- **Docs and metadata**: rewritten [README.md](README.md), [docs/DETAIL.zh.md](docs/DETAIL.zh.md)/[docs/DETAIL.md](docs/DETAIL.md), new [docs/MIGRATION-0.1-to-0.2.md](docs/MIGRATION-0.1-to-0.2.md), updated [SECURITY.md](SECURITY.md), [docs/ROADMAP.md](docs/ROADMAP.md), [docs/TRACEABILITY.md](docs/TRACEABILITY.md), `locale/*.json` (中文 title 资料工坊), `templates/requirements/README.md`; added ADR-0005…0010 in `docs/adr/`.

### Changed

- **Directory model**: runs move to `_dsh/runs/<req-id>/` (`runId == req-id`); deliverables to `deliverables/<req-id>/`; evidence to `evidence/<req-id>/`; v0.1 `runs/` remains read-only for compatibility.
- **State schema v1 → v2**: versioned `schemaVersion: 2`; adds kind/requirementId/workflow/preset, hashes, revision, dataRevisions, confirmations, reconfirm, changeRecords, owner/ownership/actors, budget, outcome, startRequest, migratedFrom; stages now follow the v0.2 workflow stage lists.
- **Tools**: `materials_start` takes `commandRequestId`/`candidate`/`provenance`/`answers`/`source` instead of a requirement JSON and no longer accepts `runId`; `materials_submit` requires `stage` + `expectedRevision`; `materials_approve` requires `expectedRevision`, uses fixed human options (free text is a note only), and handles requirement/plan/final/change gates; `run` is omitted only for owner-scoped tools and never for `materials_verify`.
- **Entry flow**: commands only preview by default; `--yes` writes `.intake/<requestId>.json` and wakes the agent, and `materials_start` creates/replays the run idempotently; `--yes` and high-confidence NL never skip the requirement/plan/final gates.
- **Approval content**: final approval is on the **rendered candidate** (hash-bound subject) after `render` and `verify`; rejection reopens per `onReject`; publish is a single transaction (approval record + completed state + evidence sealed at the same revision).
- **Draft markers and clean**: `[S001 · p.3]` replaced by `[[mw:src/S001#slide.3]]` / `[[mw:claim/C001]]`; clean scans rendered artifacts; `VERIFY.md` is no longer produced.
- **Agent preset**: `materials` display name is now **资料工坊**; `modelSelection:false`; subagents inherit the main session model; guard extended to `apply_patch`/`str_replace_editor` and stage/adapter-aware protected paths (still best-effort).
- **Guard口径**: documented explicitly as best-effort (covers `write`/`edit`/`apply_patch`/`str_replace_editor` only; excludes shell/PTC/MCP/Office/skill internals/command handlers); submit-time hashes/gates/evidence verify are authoritative.
- **Dependencies/engines**: runtime dependency `yaml ^2.9.1`; `engines.node >= 24`, `engines.dsh ^0.4.0-rc.1`; `files` whitelist includes runtime, `README`/`CHANGELOG`/`LICENSE`, `docs/DETAIL*.md`, `docs/MIGRATION-0.1-to-0.2.md` (no whole `docs/` directory; ADR/specs/reviews/harness/formal/tests/scripts are not packed).
- **open-book preset**: user prompt archived verbatim (`prompt`, `promptSha256=2119bad7…b69f`) with parameterized `promptParameterized` using `{{workDir}}`; default format `html`; original `D:\…\_dsh` example path is not a default.

### Removed

- `engine.js` module API (no compatibility shim; engine entry is `src/api.js`; use the tools/CLI).
- v1 workflow definition `workflows/materials.json` / `materials-refine@1.0.0` (v1 definitions are not loaded; kept only in v1 run snapshots/migration archive).
- Old v1 requirement examples `templates/requirements/minimal.json` and `course-handbook.json` (replaced by `templates/requirements/README.md`; requirements are generated by the engine).
- v0.1 output formats `xlsx` and `txt` as deliverables (v1 `xlsx`/`txt` are archived by migration, not published); v0.1 `VERIFY.md`/`VERIFICATION.json` evidence flow; v0.1 `[S001 · p.3]` draft citation syntax.
- No `run cancel`, `run reopen` or `evidence build --force`; no `reference-review` workflow; no data-defined operator registry; no XLSX/CSV/audio/video formal inputs; no XLSX output; no standalone service/port/UI; no user-level skills; no per-role model routing.
- The v0.1 `[Unreleased]` placeholder is replaced by this 0.2.0 section.

### Migration

- See [docs/MIGRATION-0.1-to-0.2.md](docs/MIGRATION-0.1-to-0.2.md): backup → install 0.2.0 → `node bin/materials.mjs migrate --dry-run` → `migrate` → verify; v1 `runs/` stays untouched, migration is non-destructive/idempotent/explicit; migrated runs are read-only archives (not re-verified); v1 `xlsx`/`txt` are archived only; rollback keeps 0.1.0 install and v1 `runs/`.
- Old `requirements/*.json` files are never overwritten or deleted; v1 requirements are read through the v1 run snapshot/migration only.
- Existing tool consumers must switch `materials_start` to `commandRequestId`/`candidate` + `provenance`, pass `expectedRevision` to `submit`/`approve`, and read evidence from `evidence/<req-id>/` instead of `50_final/VERIFICATION.json`.

### Verification status

**Not released; not yet verified for release.** The following is the state recorded in this repository at the time of writing (2026-12-30); it will change as fixes land and the gate is re-run.

- **Recorded release-gate snapshot** (`harness/results/v0.2.0/release-gate.json`, generated at commit `63c7e40`): G1 definitions, G2 deterministic tests, G3 formal, G4 NL replay passed; **G5 quality rubric failed** (no `quality.json`: live-model judging + human blind scoring/sign-off missing), **G8 proof-pack samples failed** (`proof-samples.json` missing), **G10 packaging failed** (package whitelist/required files in that snapshot); **G6 three-workflow E2E, G7 migration record, G9 clean-profile install smoke, G11 docs, G12 independent review, G13 boundary audit were pending**. The worktree has changed since that snapshot (including `package.json` `files` and removal of v1 engine/workflow); **re-run `npm run release:gate` before any release decision**.
- **Live-model quality evaluation**: not run; no model/human scores exist; the small-sample rubric evaluation is a procedural gate, not statistical proof.
- **Real-tool E2E**: real Chinese OCR (`chi_sim`/`chi_tra`), Office default-path docx/pptx/pdf, `pdftotext` sidecar and real three-workflow E2E are **not completed**; the current baseline has Tesseract without `chi_sim`, no LibreOffice/soffice and no measured DSH Office surface, while `xelatex`/`pdftotext` exist but their real Chinese compile/smoke E2E has not been run; skipped real-tool tests do not count as passing.
- **DSH integration**: real 0.4.0-rc.1 clean-profile install smoke and A1–A10 probes (commands, wake, approval channel, authority log, Office probe, etc.) are **pending**.
- **npm**: `dsh-materials-workflow@0.2.0` is **not published**; npm publication happens only after all release gates pass.
- Final verification results are subject to pre-merge progress/CI and a fresh `npm run release:gate`; green CI or unit tests alone do not mean release-ready. See [docs/ROADMAP.md](docs/ROADMAP.md) for the gate list and [docs/TRACEABILITY.md](docs/TRACEABILITY.md) for the per-REQ implementation-evidence layer.

## [0.1.0] - 2026-12-29

### Added

- DSH Host plugin `dsh-materials-workflow` registering `materials_start`, `materials_status`, `materials_submit`, `materials_approve`.
- Deterministic run engine (`engine.js`): requirement validation, source SHA-256 manifest, stage state machine, artifact gates, evidence ledger, human approval channel.
- Built-in workflow definition `materials-refine@1.0.0`.
- Dedicated agent preset `materials` (Materials Workflow).
- Plugin metadata (locale en/zh, icon, detail docs) and requirement templates.
- Engine tests covering happy path, gate failures, tamper detection, claim validation, approval reject/approve, snapshots.
- Repository governance: CI, PR/issue templates, ADRs, engineering process, roadmap, changelog.

### Known limitations

- Shell tools can bypass the file guard; state files cannot be fully protected from shell edits.
- Independent review independence relies on workflow instructions; the engine validates report fields only.
- Approval requires an interactive human answerer.
- One built-in workflow definition; JSON configuration only; no custom UI.
