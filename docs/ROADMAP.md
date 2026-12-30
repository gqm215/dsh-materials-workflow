# Roadmap

## v0.2.0 — implemented / verification pending (not released)

Scope is frozen in [REQUIREMENTS-v0.2.md](REQUIREMENTS-v0.2.md) and specified in [docs/specs/v0.2.md](specs/v0.2.md) (rev4, Review candidate). The release is delivered as one milestone, internally executed as **spec → implementation → verification**, and published to npm only after all release gates pass.

**Current status (2026-12-30): core implementation is complete; verification is pending; the release gate has NOT passed; 0.2.0 is NOT published to npm.** The status recorded in `harness/results/v0.2.0/release-gate.json` did not pass, and the worktree has changed since that snapshot (including the `package.json` `files` whitelist and removal of the v1 engine/workflow). **Final verification results are subject to pre-merge progress/CI and a fresh `npm run release:gate` run**; do not mark this release as verified or released until those pass. `implemented` here never means `verified` or `released`.

### What landed (implemented)

- Data-driven workflow and preset loading (YAML primary, JSON accepted; workspace > user > bundle), built-in + workspace command validators, three workflows (`general-refine`, `faithful-reconstruct`, `review-guide`) and seven presets (`digest-card`, `research-report`, `expand-brief`, `custom-template`, `ppt2book`, `review-handbook`, `open-book`); fixed seven operators; `rubrics/base-v1.yaml` + preset overrides.
- `/流程名 [--flags] 自然语言…` commands and the generic `/materials` fallback; rule-based natural-language requirement intake with authoritative-utterance grounding and reconfirmation; requirement materialization to `requirements/<req-id>.json`.
- Engine primitives: source-unit coverage ledger, requirement traceability matrix, claim–source mapping with anchors/quotes, authority/conflict ledger, persistent workspace task board (DAG), enforced directory contract (`_dsh/`, `deliverables/`, `evidence/`), file lock/atomic state/journal/recovery, single publish transaction.
- Nine tools: `materials_start/status/submit/approve/revise/resume/task/ledger/verify`; human approval via `userQuestions`; final approval of the rendered candidate with hash-bound subjects.
- Extraction/rendering split: deterministic md/txt/docx/pptx extraction; PDF/HTML/OCR via existing skills; md/html deterministic rendering; docx/pptx/pdf via DSH Office tools/skills; single-file HTML; template override; LaTeX/Tesseract preflight; clean scanning of rendered artifacts.
- Verification three legs: deterministic gates, independent verifier role (on-demand subagent), TLA+ / TLC model checking (`formal/`, 2 positive specs + 3 negative controls), concurrency/idempotency/crash recovery.
- Proof pack in independent `evidence/<req-id>/`: machine JSON + deterministic human-readable report; final deliverables stay clean of internal markers; completion disclosure.
- Harness: deterministic tests, NL replay corpus/metrics/negative controls, quality rubric evaluation harness; release gate (`npm run release:gate`, G1–G13) and versioned results/baselines.
- Migration/compatibility for 0.1.0 data: read-only v1 `runs/`, non-destructive/idempotent `migrate`; npm package identity `dsh-materials-workflow@0.2.0`, DSH `0.4.x` (baseline 0.4.0-rc.1).
- Docs: README, DETAIL(.zh), MIGRATION-0.1-to-0.2, SECURITY, CHANGELOG, locale, templates/requirements README, this roadmap, TRACEABILITY implementation-evidence layer; ADR-0005…0010.

### Release gates (G1–G13) — status

The authoritative list and commands are in spec §11.6. The **recorded snapshot** in `harness/results/v0.2.0/release-gate.json` (generated 2026-12-30 at commit `63c7e40`) has:

| Gate | Content | Recorded snapshot | Remaining work / notes |
|---|---|---|---|
| G1 定义 | 3 workflows / 7 presets / rubrics / templates / commands; open-book prompt + hash | **pass** | `npm run definitions:validate` currently passes (3/7/7/9 commands/19 templates) |
| G2 确定性测试 | `npm test` green on Linux + Windows, skipped list | **pass** (that snapshot) | Final result subject to pre-merge CI/progress; current worktree is under active hardening — do not cite the snapshot count as final |
| G3 形式化 | 2 positive specs + 3 negative controls; parse `formal/out/summary.json` | **pass** (that snapshot) | Re-run `npm run formal`; independent review of logs still part of G12 |
| G4 NL 评测 | replay metrics, three negative controls, relative baseline; B-01 adversarial cases | **pass** (replay only) | Recorded evidence is synthetic replay, **not live-model quality evidence**; live NL evaluation not run |
| G5 质量 rubric | per-case dimensions, weighted thresholds, blocking findings, pass rate, human sample ≥30%, negative controls, baseline | **fail** | `quality.json` missing: requires real-model judging + human blind scoring/sign-off; not run |
| G6 三流程 E2E | general four presets (research-report docx via real Office), faithful real LaTeX PDF + real pdftotext, review/open-book html + params; **real Chinese OCR (chi_sim/chi_tra)**; gaps/reject/re-verify | **pending** | Real tools and E2E not executed; `chi_sim` absent in current baseline, Office/pdftotext not verified; REAL_TOOLS must have zero skips |
| G7 迁移 | v1 read-only/migrate/idempotency/interruption; old evidence alongside; xlsx/txt not published | **pending** | `tests/unit/mig-*` exist; manual record `records/g7.json` not signed |
| G8 证明包 | sample `evidence verify` (shallow + `--deep`) pass, tamper detection, reproduction, machine reports, deliverables clean, publish recovery | **fail** | `proof-samples.json` missing; collect real samples and run `materials evidence verify --deep` |
| G9 安装冒烟 | clean DSH 0.4.0-rc.1 profile: install, tools/commands/preset visible, command + NL + approval/reject/publish flow, A1/A2/A3/A5/A8/A9 probes, Office surface, no new port/telemetry | **pending** | Manual record `records/g9.json` not signed; real desktop probes not completed |
| G10 打包 | `npm pack --dry-run` matches the §12.1 whitelist; engines/dependencies | **fail** (in that snapshot) | `package.json` `files` has since been corrected (no whole docs, old engine/workflow removed); re-run packaging check |
| G11 文档/治理 | README/DETAIL/SECURITY/CHANGELOG 0.2.0/MIGRATION/ADR/TRACEABILITY/ROADMAP/locale/templates | **pending** | Docs updated in this pass; manual review/sign-off record `records/g11.json` still required |
| G12 独立审查 | spec (rev4), critical PRs, pre-release review records; residual risks explicitly accepted | **pending** | Review records/sign-off outstanding |
| G13 边界 | no standalone service/port/UI/user skill; no telemetry; `--yes` does not skip gates; reserved ids; human-approval assumption; cut items not restored | **pending** | Audit/sign-off record `records/g13.json` outstanding |

**Explicitly not done / not claimed:**

- npm publish of `dsh-materials-workflow@0.2.0` (and the tag/GitHub Release) — **not performed**; do not describe the package as published.
- Real-model quality rubric evaluation with human scoring; live NL model evaluation.
- Real Chinese OCR E2E (`chi_sim`/`chi_tra`), real Office default-path docx/pptx/pdf E2E, real `pdftotext` smoke, real LaTeX Chinese E2E, three-workflow real E2E.
- Clean-profile DSH 0.4.0-rc.1 installation smoke and A1–A10 desktop probes.
- Signed release records for docs, migration, independent review and boundary audit.

The last recorded snapshot is a point-in-time artifact; the final decision rests on the pre-merge rerun of `npm run release:gate` and the release record, not on this table.

### Out of scope for 0.2

- Standalone service/port/custom UI, generic BPM platform, security hardening program, dual implementation/dual-path production, mandatory verifier mutation calibration, `reference-review` workflow, XLSX/CSV/audio/video as formal inputs, XLSX output, data-defined operator registry (fixed seven operators + extension point), hosted CI gates for TLC, remote repository setup beyond this GitHub repo.

## Later candidates

- `reference-review`: exhaustive reference enumeration, multi-source lookup, reading, coverage and synthesis for 1000+ work units; external search through DSH web/MCP/CLI.
- Hosted CI for TLC and Harness regression gates.
- Data-defined operator registry.
- Additional verification hardening (mutation fixtures, sampled audit tooling).
- Optional native DSH Client view (never a separate service or port).
- Real Chinese OCR / Office / pdftotext release evidence and live quality baselines: **v0.2.0 release blockers, not "later" items** — listed here only as follow-up regression work once the first real baseline exists.
