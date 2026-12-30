# Materials Workflow (资料工坊) v0.2

Materials Workflow turns collected raw source material into **verified, requirement-specific deliverables** and makes the process controllable, verifiable and auditable. It is not a prompt: the stage state machine, artifact hashes, coverage ledger, task board, independent verification, proof pack and human approval are enforced by code in a DSH Host plugin; the model only does semantic work such as requirement extraction, drafting and reviewing.

> **0.2.0 status (2026-12-30)**: core implementation and **real-tool E2E** are complete (release-machine evidence: real Chinese OCR `chi_sim`, LibreOffice DOCX, `xelatex` Chinese PDF, `pdftotext`; `tests/e2e` 10/10 with 0 skips; G6/G7/G8 evidence exists). The status is still **implemented / verification pending**; it is **not yet published to npm** and the release gate has not passed: real quality rubric evaluation (model judging + human blind review sign-off, G5), clean-profile DSH Desktop install smoke / real interactive probes (G9; only source-static probes and local self-tests are done), and G11–G13 signed records remain outstanding; the current independent review (G12) is **FAIL** pending re-review after fixes. Final verification results are subject to the pre-merge progress/CI and a fresh `npm run release:gate` run. Installation and full limitations are in the repository [README](../README.md) (Chinese); this document replaces the v0.1 detail page.

## What the bundle provides

- **Host plugin** (`index.js`): registers **nine tools** with DSH, a **best-effort write guard**, optional slash commands (`/materials` + built-in commands + workspace/user custom commands), and human approval through the host `userQuestions` channel inside `materials_approve`.
- **Engine** (`src/`, pure Node ESM): requirement intake, directory contract, state machine with CAS/idempotency, file locks and recovery, gates, task board, coverage ledger, independent verification protocol, proof pack, migration, extraction/rendering and clean scanning. Business logic has no DSH package imports.
- **Three built-in workflows**: `general-refine`, `faithful-reconstruct`, `review-guide`; **seven built-in presets**: `digest-card`, `research-report`, `expand-brief`, `custom-template`, `ppt2book`, `review-handbook`, `open-book` (in `workflows/` and `presets/`).
- **Quality rubric**: `rubrics/base-v1.yaml` (seven dimensions: structure, completeness, accuracy, language, accessibility, clarity, lookup) plus per-preset `rubricOverrides` (weights/thresholds/notes); the effective rubric is merged and snapshotted by the engine.
- **CLI** (`bin/materials.mjs`): read-only `runs`/`status`/`verify`/`claim`/`evidence verify`, plus `migrate` and `definitions validate`.
- **Dedicated agent preset** `materials` (display name 资料工坊): file, PowerShell/Bash, subagent, question and Office/document tools; subagents inherit the main session model (`modelSelection:false`).
- **Documentation and metadata**: `locale/*.json`, `docs/DETAIL*.md`, `docs/MIGRATION-0.1-to-0.2.md`, `icon.svg`. Requirement examples are no longer hand-written JSON: the engine writes requirement documents (see below).

## Installation and upgrade

- Requires Node.js ≥ 24 and DSH 0.4.x (baseline 0.4.0-rc.1; real desktop install smoke is still a pre-release item).
- Current development build: run `npm install --omit=dev` in the package directory (installs `yaml`), then point `plugin_manager`'s `install_bundle` at the package directory, or use **Plugins → Add plugin** in the Web UI. After installation `list_plugins` should show `materials-workflow` and `preset-materials`.
- **The npm release has not happened yet**; only after release can `dsh-materials-workflow@0.2.0` be installed from npm through the DSH plugin install flow. Do not treat it as an already-published npm package.
- Upgrading from 0.1.0: old `runs/` stay read-only; explicit migration is `node bin/materials.mjs migrate [--dry-run]`. Steps, semantics, rollback and limitations are in [MIGRATION-0.1-to-0.2.md](MIGRATION-0.1-to-0.2.md).

## Getting started

1. Put sources in the workspace, e.g. under `sources/` (the default source directory): md/txt, DOCX, PPTX, PDF, saved HTML, images or scans.
2. In a session using the **资料工坊** preset, use a built-in command, for example:

```text
/open-book --yes
/ppt2book --sources slides --yes
/digest-card --sources sources --yes
/general-refine --mode faithful --ops understand,organize,digest --format md --structure 要点,来源 --accept 覆盖要点,来源可查 --sources sources --yes
```

(These are syntax examples, not executed one by one in a real DSH session; whether extra flags or toolchain prerequisites are needed depends on the actual preview/result.)

3. Or describe the requirement in natural language, e.g. "use Materials Workflow to turn the material under `sources/` into a strict digest card". The model extracts a candidate and calls `materials_start`; the engine decides by rules whether confidence is high enough. High confidence creates a run and immediately enters the **requirement confirmation gate**; otherwise it returns `needs_input` with pending questions and creates no run.

All tools are also available in other presets (they are not restricted by preset); commands are optional and tool-only hosts still load the plugin.

## Commands and flags

`/materials <preset|workflow> [flags] [NL]` is the fallback entry. Nine reserved built-in commands: `/general-refine`, `/digest-card`, `/research-report`, `/expand-brief`, `/faithful-reconstruct`, `/ppt2book`, `/review-guide`, `/review-handbook`, `/open-book`. Command names are lowercase English identifiers; Chinese names (e.g. 开卷资料) are display titles. Bare `/materials`, `/materials --help` and `/xxx --help` print help.

Syntax: after the command name only leading `--flag value` / `--set key=value` tokens are parsed; from the first non-flag token (or `--`) to the end, the raw text (including whitespace/newlines) is the natural-language prompt.

- Key flags: `--mode faithful|synthesize|expand`, `--ops a,b`, `--format md|docx|pptx|pdf|html`, `--structure a,b`, `--sources a,b`, `--accept a,b`.
- Common optional: `--audience`, `--language`, `--min-chars`.
- Control: `--yes`, `--set`, `--help`, `--`. Lists split on unescaped commas (`\,` is a literal comma).
- `--set`: reserved keys `reqId`, `template`; preset parameters such as `depth`, `granularity`, `citationPolicy`, `externalLinks` (custom-template), `imageMode` (ppt2book), `questionTypes`, `toc`, `workDir`, `deliverablesDir`, `evidenceDir` (open-book).
- Unknown/duplicate flags, duplicate `--set` keys, missing values, invalid enums/integers all error and list valid values.
- **`--yes` only consents to creating the run**; it never skips the requirement/plan/final gates or reconfirmation. Without `--yes` the command only validates and shows the requirement card preview, writing nothing. With NL, the engine still decides by rule whether confidence is high; if not, it only returns preview/pending and creates no run.
- The command handler never creates a run directly: `--yes` writes `_dsh/.intake/<requestId>.json` and wakes the agent; `materials_start({commandRequestId})` creates/replays the run idempotently. Repeating the same command returns the original run. A wake failure creates no run and changes no run state.

### Natural-language admission (rules, not model confidence)

- Key fields: `mode`, `operations`, `deliverable.format`, `deliverable.structure` (auto from slides for `ppt2book`), source scope, `acceptance`.
- Key fields must come from flags, preset defaults, authoritative user answers, or **grounded** natural language:
  - the model's `quote` must be a substring of the authoritative user utterance injected by the Host (the latest real user message before this tool call; for the command path, `nlPrompt`);
  - the value must be derivable from the full authoritative utterance by deterministic vocabulary/format rules: `mode`/`operations`/`format` vocabularies, `sources` path tokens, `structure`/`acceptance` from quoted fragments or clear fragments after keywords such as 目录/章节/结构/验收标准/要求, and for pure NL the `preset` id/command/title appearing literally;
  - negation/replacement/multiple values ("不要 PDF，改成 Word", "A 或 B") become conflicts/ambiguity and pending questions.
- Missing fields, conflicts, unknown enums, ambiguity or hard blockers → `needs_input` + `pendingQuestions`; the model relays the questions and calls `materials_start` again with authoritative answers.
- Without an authoritative user utterance, pure NL can only return `preview`/`needs_input` and never starts; use the `/materials … --yes` command path instead.
- Model-reported confidence/conflicts, `userUtterance` and `answers[].quote` do not participate in the decision (`answers[].value` is trusted only after matching the Host's authoritative answer text).

## Three workflows

| Workflow | Commands | Stages (fixed order) | Presets |
|---|---|---|---|
| `general-refine` | `/general-refine`, `/materials general-refine` | `intake → confirm-requirement → extract → corpus → plan → confirm-plan → draft → render → verify → approval(final) → publish` | `digest-card`, `research-report`, `expand-brief`, `custom-template` |
| `faithful-reconstruct` | `/faithful-reconstruct`, `/ppt2book`, `/materials faithful-reconstruct` | `intake → confirm-requirement → extract-outline → plan → confirm-plan → write → render → verify → approval(final) → publish` | `ppt2book` |
| `review-guide` | `/review-guide`, `/review-handbook`, `/open-book`, `/materials review-guide` | Same as `general-refine` (`draft`; `review-guide` units/rules) | `review-handbook`, `open-book` |

- `intake`: freeze sources (`00_intake/manifest.jsonl`: path/bytes/SHA-256), run built-in extraction (md/txt, DOCX, PPTX), enumerate units, preflight the toolchain (`00_intake/toolchain.json`); performed by the engine at start.
- `confirm-requirement`: requirement confirmation gate (`gate: requirement`, human); rejection stays by default (`stay`; use `materials_revise` then approve again).
- `extract` / `extract-outline`: requirement brief + skill extraction (PDF/HTML/OCR etc., written to `extraction/` per contract) and outline (`15_outline/outline.json` for faithful).
- `corpus`: `20_corpus/claims.jsonl`, `conflicts.jsonl`, `taxonomy.md`; claim labels/anchors/quotes/multi-source/mode rules are gate-checked.
- `plan`: `25_plan/plan.md` + WBS via `materials_task`; `confirm-plan` is the plan confirmation gate (rejection reopens `plan`).
- `draft` / `write`: body draft (`30_draft/textbook.md` for faithful), traceability matrix, claims/conflicts, `image-map.json` for faithful; checks cover `minChars`, structure, valid internal markers, coverage, task completion, etc.
- `render`: md/html rendered deterministically by the engine; docx/pptx/pdf via Office; faithful PDF compiled by the engine through `xelatex`; checks cover the render record, final-map, key-claim locations, clean, citation policy, single-file HTML, final traceability.
- `verify`: independent verification (`materials_verify`); the engine aggregates `40_verify/report.json`; the subject is the **rendered candidate deliverable**.
- `approval`: final confirmation gate (`gate: final`) showing candidate path/hash, traceability, gaps, unmet acceptance, verification and clean results; rejection reopens `draft`/`write`, keeping approval history.
- `publish`: the single publish transaction — atomically copy the candidate to `deliverables/<req-id>/`, run cleanup checks and hash re-verification, seal evidence into `evidence/<req-id>/`, and mark `completed`. `materials_submit` cannot advance the final approval/publish; successful `materials_approve(gate=final)` publishes.

## Seven presets

| preset id | Title | Command | Workflow | Default mode / format | Notes |
|---|---|---|---|---|---|
| `digest-card` | 严格摘要卡 | `/digest-card` | general-refine | faithful / md | compress only, no new facts; `citationPolicy: references`; sections: core conclusions, key points, basis & sources, boundaries & open questions |
| `research-report` | 调研/尽调报告 | `/research-report` | general-refine | synthesize / docx | allows `expand`; `docx`/`pdf` go through Office and require `office: present` in preflight; `references` |
| `expand-brief` | 拓展简报 | `/expand-brief` | general-refine | expand / md | the preset that allows external additions (`外部补充` needs URL + access date); `references` |
| `custom-template` | 通用自定义模板 | `/general-refine` (no separate command) | general-refine | no default mode/ops / md | `mode`, `ops`, `structure`, `acceptance` must be given explicitly; `--set citationPolicy/externalLinks` |
| `ppt2book` | PPT→教材 | `/ppt2book` | faithful-reconstruct | faithful / pdf | at least one `.pptx`; slide/image units; original images placed by default; PDF via `xelatex`; `--format md` is the no-TeX fallback; `imageMode` defaults to `original` (`redraw` is off by default, needs an external provider and is recorded honestly) |
| `review-handbook` | 复习手册/讲解 | `/review-handbook` | review-guide | synthesize / md | learning goals, knowledge map, core concepts, worked examples, pitfalls, self-test; `citationPolicy: none` |
| `open-book` | 开卷资料 | `/open-book` | review-guide | synthesize / html | default single-file offline HTML (no script/external resources); `formats: html/md/docx/pdf` (docx/pdf via Office require `office: present`; pptx unsupported); parameters `questionTypes`, `toc`, `workDir`, `deliverablesDir`, `evidenceDir`; `citationPolicy: none`, `externalLinks: allow` (plain http(s) URLs only in further-reading, not citations) |

**open-book prompt archive**: the user's original prompt is archived verbatim in `presets/open-book.yaml` as `prompt` (`promptSha256=2119bad7…b69f`); `promptParameterized` only replaces the example working directory in the original with `{{workDir}}`, which is then substituted from the requirement at runtime. **The `D:\…\复习\_dsh` path in the original prompt is the user's local example, not the default directory**; the default working directory remains `_dsh`, changed with `--set workDir=<relative path>`. `toc` is equivalent to `--structure`; giving both with different values raises `CONFLICTING_FIELDS`.

### Seven operators

`understand`, `organize`, `induce`, `refine`, `expand`, `digest`, `explain`. Definitions only select/order built-in operators; `expand` is allowed only in `expand` mode; `faithful-reconstruct` supports `[understand, organize, induce, refine]` with `induce` excluded from defaults (selectable via `--ops`); `review-guide` supports `[understand, organize, induce, digest, explain, refine]` and forbids `expand`.

## Requirement documents

- The engine generates the requirement at start: the effective requirement is written to `requirements/<req-id>.json`, the run snapshot to `_dsh/runs/<req-id>/.workflow/requirement.json`, byte-identical. Workflow definition, preset, rubric, templates and the start request are snapshotted too.
- `schemaVersion: 2`, `kind: materials-workflow/requirement`; fields include `id`, `title`, `workflow`, `preset`, `mode`, `operations`, `sources`, `deliverable` (`format`/`file`/`structure`/`minChars`/`minBytes`/`citationPolicy`), `acceptance` (`A#` + text + verification mode), `audience`, `language`, `depth`, `granularity`, `parameters`, `authority`, `directories`, `budget`, `template`, `rules`, per-field `provenance` (source + evidence), `assumptions`, `revision`, timestamps.
- **Do not hand-write v1 requirement JSON as a start input**: the 0.2.0 entries are command flags / authoritative NL / the tool `candidate`; the engine validates fields, applies defaults, labels provenance and computes conflicts. Old `requirements/*.json` files are kept untouched and never overwritten; v1 requirements are read only through the v1 run snapshot/migration.
- The full schema is in `docs/specs/v0.2.md` §3.2 in the repository (not shipped in the npm package); `templates/requirements/README.md` explains why examples were removed. A preview or the requirement gate shows the requirement card (fields, sources, defaults, assumptions, acceptance, preflight warnings).

## Tools (nine)

| Tool | Who may call | Purpose |
|---|---|---|
| `materials_start` | any session (creator becomes owner) | preview/admit a candidate requirement; command path uses the `.intake` request, pure NL uses the authoritative utterance; creates a run only at high confidence; returns the requirement card and next step |
| `materials_status` | any session (read-only) | current/given run: revision, `dataRevisions`, derived state, stage briefing, `lastChecks`, `nextActions`, gaps/verification/evidence; lists runs when no active run exists |
| `materials_submit` | owner only | submit the current stage; `stage`, `expectedRevision`, `summary` required; advances only when gates pass; `publish` only retries publishing |
| `materials_approve` | owner only, via human channel | requirement/plan/final confirmation and reconfirmation (`gate=change`); exact fixed-option mapping; `final` approval runs the single publish transaction; rejection follows `onReject` |
| `materials_revise` | owner only | revise requirement fields, write old snapshot/`changeRecords`; critical changes trigger reconfirmation; cannot add sources or change directories |
| `materials_resume` | eligible non-owner/non-producer/non-verifier | single ownership hand-off; old owner becomes permanently read-only; `run` required; completed/cancelled only return a read-only briefing |
| `materials_task` | owner / producer workers; verifiers refused | task board: `create/reopen` (owner only, in `plan` or after an approved change reconfirmation, before verify), `claim/heartbeat/complete/fail/release/status` |
| `materials_ledger` | owner / producer workers; verifiers refused | coverage ledger, claims, gaps, conflicts, traceability: read-only `summary/next/trace-get/check`; writes `enumerate/mark/mark-bulk/gap-add/gap-resolve/gap-accept/conflict-resolve/conflict-sync/authority-sync` |
| `materials_verify` | `next/status` any session; `claim/submit` only non-owner, non-producer independent sessions | independent verification: claim `VT-*`, submit structured reports; `run` required; a successful `claim` records the verifier, who then may not write production |

- Identity (owner/producer/verifier) comes from the host execution context and cannot be passed as parameters. When `run` is omitted, `materials_status`/`materials_task`/`materials_ledger`/`materials_submit`/`materials_approve`/`materials_revise` use the latest active run owned by the current session, otherwise `NO_ACTIVE_RUN`; `materials_verify` requires `run` explicitly.
- Each tool validates its arguments strictly (unknown keys/types/ranges → `{ok:false, code, message, hint?, details?, text}`); `materials_approve` has no `decision`/`answer` parameter — the model can only initiate the human question.
- Role constraints are engine-enforced (`NOT_RUN_OWNER`, `NOT_A_VERIFIER`, `VERIFIER_IS_PRODUCER`, `NOT_A_PRODUCER`, `TASK_BOARD_LOCKED`, `RUN_REQUIRED`, …). A verifier is refused every production write on the same run (task/ledger/revise/submit/approve).

## Confirmation gates, reconfirmation and approval

- Built-in workflows have three gates: **requirement** (all fields/provenance/defaults/assumptions/acceptance/sources/directories/preflight), **plan** (WBS, verification plan, budget, gap strategy), **final** (rendered candidate, traceability, gaps, unmet acceptance, verification and clean results; approval binds a `subjectHash` over candidate/sidecar/final traceability/final-map/verification report).
- Only a **human reject** can reopen via `onReject` (requirement `stay`; plan reopens `plan`; final reopens `draft`/`write`); reopening keeps approval history and events.
- Critical field revisions (`mode/operations/deliverable.format/structure/citationPolicy/acceptance/sources/authority/directories`, …) or a new `major/blocking` gap not in the confirmed `acceptKinds` set `reconfirm`; `materials_submit` returns `RECONFIRM_REQUIRED` and `materials_approve(gate=change)` must pass. After final approval, critical revise is refused (`INVALID_RUN_TRANSITION`).
- Approval channel: a missing `ctx.get('userQuestions')`, missing owning agent or host cancel/timeout leaves no approval recorded and state unchanged (`APPROVAL_CHANNEL_UNAVAILABLE`/`HUMAN_ANSWER_EMPTY`); free text is only a note and never approves.
- **Approval is a host-environment assumption**: it needs a human able to answer in an interactive session; unattended runs stop at approval gates. `humanApproval` is reported honestly as `approved/waived/none`; neither `--yes` nor high-confidence NL skips human gates.

## Workspace layout

```text
<workspace>/
  sources/                              # frozen at start; change/add/delete during a run is caught by submit-time hash checks
  requirements/<req-id>.json            # effective requirement written by the engine (v2)
  deliverables/<req-id>/<file>          # final deliverable only
  evidence/<req-id>/                    # independent proof pack
    manifest.json                       # manifest/hashes/generatedFromRevision/dataRevisions/sealedAt
    report.md / report.html             # human-readable reports generated deterministically from machine data
    requirement-trace.json coverage.json claims.json sources.json conflicts.json gaps.json
    checks.json verification.json approvals.json board.json commands.json artifacts.json reproductions.json
  .dsh/materials/                       # workspace custom workflows/ presets/ rubrics/ templates/
  _dsh/                                 # default engine work directory
    runs/<req-id>/
      .workflow/                        # state.json, requirement.json, definition.json, preset.json,
                                        # rubric.json, request.json, events.jsonl, idempotency.json, template snapshots, locks…
      00_intake/                        # manifest.jsonl, requirement-card.md, toolchain.json
      extraction/                       # index.jsonl, <S###>/{meta.json,blocks.jsonl,normalized.md,images/}
      10_brief/ 15_outline/ 20_corpus/ 25_plan/ 30_draft/ 40_verify/ 50_final/
      ledger/ board/ units/             # coverage ledger/gaps/conflicts/authority, task board, unit list
    templates/                          # workspace template overrides
    .intake/                            # command requests and idempotency index
    migrations/                         # v1→v2 migration reports
  runs/<id>/                            # v0.1 legacy runs: kept read-only, never modified by v0.2
```

- Definition resolution: workspace `.dsh/materials/` > user `~/.dsh/materials/` > bundle; built-in ids and command names are reserved and cannot be shadowed; definitions are YAML (primary)/JSON (accepted) with no arbitrary JS; invalid definitions do not fall back.
- Run id equals requirement id; rerunning the same requirement uses a new req-id (or `--set reqId=<free id>`); history is never overwritten or auto-deleted.
- Directory contract: `sources.dirs` must not overlap/contain work/deliverables/evidence/`requirements/`/`.dsh/materials`; work, deliverables and evidence are mutually exclusive; `deliverables/` contains deliverables only; cleanup is checked at completion.

## Evidence, verification and reproduction

- **Deterministic gates**: every check declares scope and structured evidence; zero checked items fail by default (unless explicitly allowed empty); source manifest, extraction index, render record, final-map, clean, citation policy, traceability and task completion are recomputed/verified by the engine.
- **Coverage ledger**: workflows declare `file`/`section`/`slide`/`image`/`question` units and enumerators; unit states `pending → used/cited/uncertain/failed/excluded`; `excluded` needs an allow-listed reason and adjudicator; `failed/uncertain` are not covered and must link a gap; changed only via `materials_ledger`, advancing only `dataRevisions.coverage`.
- **Task board**: persistent DAG (create/claim/lease/heartbeat/complete/fail/release/reopen); `outputContract` checks outputs; any write immediately records the actor in `producerSessionIds`; structural changes after plan confirmation are locked (`TASK_BOARD_LOCKED`); verification tasks `VT-*` are materialized at `verify` and can only be claimed/submitted via `materials_verify`.
- **Independent verification**: a non-owner, non-producer fresh subagent session (same model, different session — **role/session isolation, not process isolation**) reports `pass/fail/uncertain/not-checked` with scope and samples; critical items cannot pass as `not-checked`; reports bind subject hashes/task/session, and a changed artifact invalidates and reopens the VT; humans review at final approval. Semantic/location judgments are model-attested; hashes/coverage/clean are engine-recomputed.
- **Proof pack**: `evidence/<req-id>/` labels each evidence class with provenance (`engine-verified`/`model-attested`/`human-attested`/`workflow-declared`); `manifest.json` hashes all evidence files; the completion disclosure (tools/CLI) names deliverable + sha256, report path, `acceptanceMet`, unmet acceptance, gaps, `humanApproval` and verification summary — never just "completed".
- **Reproduction**: `node bin/materials.mjs verify --run <id>` (recompute deterministic gates, read-only) and `claim --run <id> --claim <C-id>` (anchor/quote/source hash/mode rules); `evidence verify [--deep]` does shallow verification or full re-runs (legacy archives skip deep re-runs). Semantic support of claims is not proven by the engine.

## Extraction, rendering and clean deliverables

- **Built-in deterministic extraction**: md/txt (line-range anchors), DOCX (OOXML unpack; `para.*`/`tbl.*`/`img.*`; rejects DTD/external entities), PPTX (slides/text/tables/images/notes; `slide.N` anchors); only `ok/partial/failed`. PDF/HTML/OCR/images are extracted by existing DSH skills/tools and registered per contract (tool + hashes recorded); unregistered = not extracted.
- **Extraction quality**: `partial`/`low_quality`/`doubtful`/`failed` go into internal lists and gaps; affected units must not be `used/cited` (or are `uncertain` per rules); unextracted/low-quality sources are never counted as processed; re-registration is possible after fixes.
- **Render adapters**: `builtin-md`, `builtin-html` (engine renders deterministically; writes candidate/sidecar/`render.json`/`final-map.json`), `latex-pdf` (agent writes `50_final/build/textbook.tex` and `final-map.json`; engine copies templates/assets, invokes `xelatex`, writes `render.json`/sidecar), `office-docx`/`office-pptx`/`office-pdf` (agent writes candidate, `render-notes.json`, `final-map.json` via DSH Office tools/skills; engine validates and writes `render.json`/sidecar). `50_final/render.json` is always engine-generated.
- **Templates**: built-in defaults + workspace `<work>/templates/` override of the same name; snapshotted at start so later workspace edits do not affect the run; whitelisted variables (`{{title}}`, `{{content}}`, `{{toc}}`, …), unknown variables/violations error; HTML is forced to have no script/external resources; templates are trusted input.
- **Clean**: draft internal markers are `[[mw:src/S001#slide.3]]`, `[[mw:claim/C001]]`; final candidates must contain no `[[mw:…]]` (including `.tex`). `references` converts to `[n]` + a reference list; `none` removes them and forbids `[n]`/reference sections/source anchors/source filename lists; `open-book` allows plain URLs only in further-reading. Scans target the rendered artifact; no text obtainable (empty sidecar/extraction failure) → fail.
- **Preflight**: `xelatex`+`ctex`/`xeCJK`+Chinese smoke (faithful PDF) and the Office route (`docx/pptx/pdf`) are **hard blockers**; missing `tesseract` Chinese language packs or `pdftotext` are runtime warnings + gaps, but **the release gate requires real Chinese OCR E2E (`chi_sim`/`chi_tra`) and real Office/pdftotext default-path smoke; gap-flow substitution is not accepted**. Current release environment: Tesseract lacks `chi_sim`, no LibreOffice/soffice, DSH Office not measured, `pdftotext` is present (TeX Live 2026) but real default-path smoke is not done, real Chinese LaTeX and three-workflow E2E not done — see [ROADMAP.md](ROADMAP.md) and spec §9.6.

## Boundaries and known limitations

- **Best-effort guard**: writes by `write`/`edit`/`apply_patch`/`str_replace_editor` to protected paths are blocked; **shell/PowerShell/Bash, PTC `run_code`, MCP tools, Office/skill internals and command handlers are outside the guard**. Submit-time hash recomputation, gates and `evidence verify` are authoritative; state files edited through a shell cannot be fully protected. Do not give shell access to untrusted executors.
- **Materials are trusted input**: hashing, guards and human approval remain as integrity mechanisms; **no defence is promised against malicious materials, prompt injection or macros**.
- **Independent verification** is role/session isolation, not process isolation; the same model may err correlatedly; `independenceNote` is reported honestly and supplemented by human final approval and small-sample quality rubric evaluation (pending).
- **Approval** requires an interactive human; `userQuestions` is a host-environment assumption, not cryptographic identity.
- **Scope**: no standalone service/port/custom Web UI/Client view; no user-level skills; zero telemetry; no `reference-review`; XLSX/CSV/audio/video are not formal inputs and XLSX is not output; no generic BPM, dual implementation/dual path, forced mutation calibration, data-defined operator registry or per-role model routing.
- **v0.1 compatibility**: `runs/` stays read-only; migration is explicit, non-destructive and idempotent; migrated results are read-only historical archives and are not re-verified; v1 `xlsx`/`txt` deliverables are archived only, not published.
- **Current release status**: 0.2.0 is not on npm; the release gate has not passed; live quality evaluation, real Chinese OCR, Office/pdftotext, real three-workflow E2E and clean-profile install smoke are not done. Green CI/unit tests do not mean release-ready; final results depend on the pre-merge `release:gate` run and release record.
- **open-book example path**: the `D:\…\_dsh` in the original prompt is an example only, not the default; default is `_dsh`, overridable with `--set workDir`.

## CLI and development checks

```text
node bin/materials.mjs runs [list] [--json] [--workspace <dir>]
node bin/materials.mjs status --run <runId> [--json] [--workspace <dir>]
node bin/materials.mjs verify --run <runId> [--gate <VG-id>] [--workspace <dir>]
node bin/materials.mjs claim --run <runId> --claim <C-id> [--workspace <dir>]
node bin/materials.mjs evidence verify --run <runId> [--deep] [--json] [--workspace <dir>]
node bin/materials.mjs migrate [--run <id>] [--dry-run] [--json] [--workspace <dir>]
node bin/materials.mjs definitions validate [--json] [--workspace <dir>]
```

- Exit codes: `runs`/`status`/`migrate` 0 ok, 2 usage/unreadable/conflict; `verify` 0 all pass, 1 any check fails, 2 usage/unreadable, 3 drift from committed checks; `claim` 0 pass, 1 anchor/quote/source/mode failure, 2 usage/missing; `evidence verify` 0 pass, 3 mismatch/tamper, 2 unreadable/usage; `definitions validate` 0 valid, 1 errors, 2 usage. The CLI has no `run cancel`/`run reopen`/`evidence build --force`.
- Development commands (package directory): `npm test`, `npm run definitions:validate`, `npm run formal`, `npm run harness:nl`, `npm run harness:quality`, `npm run harness:tests`, `npm run harness:freeze`, `npm run release:gate`. Real-tool E2E needs `MATERIALS_REAL_TOOLS=1` and the tools present; skipped real-tool tests do not count as passing.
- Tests use only Node built-ins and temporary workspaces with fake tool shims; `npm test` makes no network calls and invokes no real TeX/Tesseract/Office/Java. TLA+ models live in `formal/`; `npm run formal` runs TLC through WSL/JDK.
- Current verification status: core implementation complete, verification pending; the recorded `release-gate` snapshot did not pass and the worktree has changed since; **final results depend on a fresh pre-merge `release:gate` run and pre-merge progress/CI**. Do not read gate descriptions in this document as passed.

See [TRACEABILITY.md](TRACEABILITY.md) and [ROADMAP.md](ROADMAP.md) for requirement traceability, implementation evidence and release gates; specs and ADRs live under `docs/specs/` and `docs/adr/` in the repository (not shipped in the npm package).
