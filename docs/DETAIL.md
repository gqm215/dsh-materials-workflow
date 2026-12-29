# Materials Workflow

Materials Workflow turns collected raw source material into verified, requirement-specific deliverables. The workflow is enforced by a DSH Host plugin, not by prompt text alone: a run engine owns the stage state machine, artifact hashes, gate checks, an evidence ledger, and a direct human-approval channel.

## What the bundle provides

- Four model tools: `materials_start`, `materials_status`, `materials_submit`, `materials_approve`.
- A built-in workflow definition `materials-refine@1.0.0` with stages: intake, understand, organize, plan, draft, review, approval, finalize.
- A dedicated agent preset shown as **Materials Workflow** (id `materials`).
- Example requirement documents under `templates/requirements/`.

## Quick start

1. Put source files under `sources/` in your workspace.
2. Create a requirement JSON, for example `requirements/REQ-001.json` (copy and adapt `templates/requirements/minimal.json`).
3. In a session using the Materials Workflow preset, ask: "Use the materials workflow on `sources/` with `requirements/REQ-001.json`." The model starts with `materials_start`, then produces the files named by each stage briefing and submits them with `materials_submit`. The four tools are also available in other presets.

## Stage gates

| Stage | Artifacts (relative to `runs/<runId>/`) | Enforced checks |
|---|---|---|
| intake (automatic) | `00_intake/manifest.jsonl` | Every source file registered with SHA-256 and byte size |
| understand | `10_brief/brief.md` | At least 180 non-whitespace characters |
| organize | `20_corpus/claims.jsonl`, `20_corpus/taxonomy.md` | Claims valid JSONL with unique ids and allowed provenance labels; source facts and cross-source inductions need registered source ids plus anchors; external additions need a URL (expand mode only); taxonomy at least 150 characters |
| plan | `25_plan/plan.md` | At least 150 characters |
| draft | `30_draft/draft.md` | Requirement `minChars`; every name in `deliverable.structure` appears; at least one `[S001 …]` citation and all cited ids exist in the manifest; no forbidden leak patterns |
| review | `40_review/report.json` | `verdict` is `pass`, `reviewer` is non-empty, `blockingDefects` is empty |
| approval | — | `materials_approve` asks the human through the host question channel and records the answer |
| finalize | Requirement deliverable file, `50_final/VERIFY.md` | Final file at least `minBytes`, VERIFY note at least 80 characters, no forbidden patterns; on success the engine writes `50_final/VERIFICATION.json` |

Every submission also re-verifies the source manifest: adding, removing, or modifying a source under `sourcesDir` after start makes the submission fail.

## Requirement fields

`id`, `title` (required); `audience`, `language`; `mode` = `faithful` (default) | `synthesize` | `expand`; `operations` subset of `understand`, `organize`, `induce`, `refine`, `expand`, `digest`, `explain` (`expand` requires expand mode); `sourcesDir` (default `sources`); `deliverable.format` (`md` | `docx` | `pptx` | `xlsx` | `pdf` | `txt`); `deliverable.file` (default `50_final/deliverable.<ext>`, must stay under `50_final/`); `deliverable.structure` (optional string list); `deliverable.minChars` (default 600); `deliverable.minBytes` (default 64); `rules.forbiddenPatterns`.

## Evidence and limits

Each run snapshots its requirement and workflow definition under `.workflow/`. `state.json` holds stage status, attempts, artifact hashes and check results; `events.jsonl` is the append-only audit trail. A Host-level tool guard forbids the `write` and `edit` tools from modifying any path containing `.workflow`, and, once a workspace has a run, from modifying `sources/`. Shell tools are not covered by the guard; source tampering is still detected through hashes and recorded, but state files edited through a shell cannot be fully prevented.

Independent review relies on the stage instructions to use a fresh subagent; the engine validates the report fields but cannot prove reviewer independence. Approval requires an interactive human who can answer the host question. Rendering docx/pptx/xlsx/pdf is done by the agent using DSH Office tools, skills, or scripts; this bundle does not include a converter. Version 0.1.0 ships one workflow definition and JSON configuration only, with no dedicated Web page.

## Development

Run `node --test tests/engine.test.mjs` in the package directory. Tests use only Node built-ins and exercise the engine against temporary workspaces.
