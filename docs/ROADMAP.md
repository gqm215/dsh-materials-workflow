# Roadmap

## v0.2.0 — implemented + real-tool E2E / release verification pending (not released)

Scope is frozen in [REQUIREMENTS-v0.2.md](REQUIREMENTS-v0.2.md) and specified in [docs/specs/v0.2.md](specs/v0.2.md) (rev4, independent review passed). The release is delivered as one milestone, internally executed as **spec → implementation → verification → independent review → release gates**, and published to npm only after all release gates pass.

**Current status (2026-12-30): core implementation is complete; real-tool E2E passed on the release machine; independent delta review returned CONDITIONAL with no remaining blocking defect; the release gate still has NOT passed (G5 quality evaluation and G9 real Desktop install smoke remain outstanding); 0.2.0 is NOT published to npm.** The authoritative point-in-time result is `harness/results/v0.2.0/release-gate.json` from the latest `npm run release:gate` run. `implemented` here never means `verified` or `released`.

### What landed (implemented)

- Data-driven workflow and preset loading (YAML primary, JSON accepted; workspace > user > bundle), built-in + workspace command validators, three workflows (`general-refine`, `faithful-reconstruct`, `review-guide`) and seven presets (`digest-card`, `research-report`, `expand-brief`, `custom-template`, `ppt2book`, `review-handbook`, `open-book`); fixed seven operators; `rubrics/base-v1.yaml` + preset overrides.
- `/流程名 [--flags] 自然语言…` commands and the generic `/materials` fallback; rule-based natural-language requirement intake with authoritative-utterance grounding and reconfirmation; requirement materialization to `requirements/<req-id>.json`.
- Engine primitives: automatic built-in extraction + unit enumeration + template snapshot + real toolchain preflight at start; coverage ledger, requirement traceability matrix, claim–source mapping with anchors/quotes, authority/conflict ledger, persistent workspace task board (DAG), enforced directory contract (`_dsh/`, `deliverables/`, `evidence/`), file lock/atomic state/journal/recovery, single publish transaction.
- Nine tools: `materials_start/status/submit/approve/revise/resume/task/ledger/verify`; human approval via `userQuestions`; final approval of the rendered candidate with hash-bound subjects.
- Extraction/rendering split: deterministic md/txt/docx/pptx extraction; PDF/HTML/OCR via existing skills with contract registration at extract submit; engine Render Phase 0 for md/html, **LaTeX PDF (real `xelatex` + `pdftotext`)** and **Office DOCX (validates agent candidate/render-notes/final-map, built-in DOCX sidecar)**; single-file HTML; template override; clean scanning of rendered artifacts.
- Verification three legs: deterministic gates, independent verifier role (on-demand subagent sessions with role/session isolation, not process isolation), TLA+ / TLC model checking (`formal/`, 2 positive specs + 3 negative controls), concurrency/idempotency/crash recovery.
- Proof pack in independent `evidence/<req-id>/`: machine JSON + deterministic human-readable report; final deliverables stay clean of internal markers; completion disclosure. `harness/proof/` provides a real crash-recovery proof sample collector and boundary static audit.
- Harness: deterministic tests, NL replay corpus/metrics/negative controls, quality rubric evaluation harness; release gate (`npm run release:gate`, G1–G13) and versioned results/baselines.
- Migration/compatibility for 0.1.0 data: read-only v1 `runs/`, non-destructive/idempotent `migrate`; migrated legacy archives are strictly read-only (write/ledger/task/verify actions reject `LEGACY_RUN_READ_ONLY` before lock/recovery; status never reconciles them; evidence verify stays green); npm package identity `dsh-materials-workflow@0.2.0`, DSH `0.4.x` (baseline 0.4.0-rc.1).
- Security hardening from the release-candidate review: snapshot hash binding (`SNAPSHOT_TAMPERED` for `.workflow/{definition,preset,rubric,requirement,request}.json`), report-fixable verify failures reopen VTs (no verify dead-end), Render Phase 0 abort on stale revision/stage before writing outputs, raw-HTML unquoted `href` external URL detection, G10 package whitelist includes `cordis.patch.yml` (DSH bundle configuration).
- Docs: README, DETAIL(.zh), MIGRATION-0.1-to-0.2, SECURITY, CHANGELOG, locale, templates/requirements README, this roadmap, TRACEABILITY implementation-evidence layer; ADR-0005…0010.

### Release gates (G1–G13) — latest evidence

The authoritative list and commands are in spec §11.6. Evidence lives under `harness/results/v0.2.0/` and `harness/results/v0.2.0/records/`; `release-gate.json` is always the point-in-time result of `npm run release:gate`.

| Gate | Content | Latest state | Evidence / remaining work |
|---|---|---|---|
| G1 定义 | 3 workflows / 7 presets / rubrics / templates / commands; open-book prompt + hash | **pass** | `npm run definitions:validate` (3/7/7/9 commands/19 templates), `harness/results/v0.2.0/definitions.json` |
| G2 确定性测试 | `npm test` green, skipped list, real-tool zero skips | **pass** (release-machine, `MATERIALS_REAL_TOOLS=1`) | `tests.json`; CI `test (linux)` + `test (windows)` also run `npm run test:e2e` |
| G3 形式化 | 2 positive specs + 3 negative controls; parse `formal/out/summary.json` | **pass** | `npm run formal`; CI `formal` job green |
| G4 NL 评测 | replay metrics, three negative controls, relative baseline; B-01 adversarial cases | **pass** (synthetic replay only) | `nl.json`; this is **not** live-model quality evidence; live NL evaluation not run |
| G5 质量 rubric | per-case dimensions, weighted thresholds, blocking findings, pass rate, human sample ≥30%, negative controls, baseline | **fail (model review done; human blind review/sign-off pending)** | `harness/quality/artifacts/v0.2.0/` now has 10/10 real pipeline artifacts + proof summaries (`GAPS.md`, `index.json`); independent model judge `deepseek-v4-flash` completed `judge-result.v0.2.0.json` (q-09 first-pass blocking found and fixed/re-reviewed; neg-boilerplate 2.15 fails as required); human blind review kit (`human-review-kit/`, 3 cases q-01/q-06/q-09, blank scores) is ready. `quality.json`/baseline frozen only after real human scores + signoff; not fabricated. |
| G6 三流程 E2E + real tools | general/presets, faithful LaTeX PDF + pdftotext, review/open-book html, real Office DOCX, real Chinese OCR `chi_sim`; gaps/reject/re-verify | **pass** (`records/g6.json`, lead-signed; independent reviewer may re-sign) | `records/e2e-release.txt`: `tests/e2e` **10 pass / 0 fail / 0 skipped** on release machine (real xelatex+ctex PDF, pdftotext, LibreOffice DOCX, tesseract chi_sim 5.4.0). E2E approvals are test-doubles (`humanApproval:none`); real human approval is covered by G9/real use. |
| G7 迁移 | v1 read-only/migrate/idempotency/interruption; old evidence alongside; xlsx/txt not published | **pass** (`records/g7.json`, lead-signed) | `records/mig-01.txt` (7 MIG tests), `migration-sample.json` + sample workspace; read-only archive hardened in 8dfebfd |
| G8 证明包 | sample `evidence verify` (shallow + `--deep`) pass, tamper detection, reproductions, machine reports, deliverables clean, publish recovery | **pass** | `proof-samples.json` + `proof-workspaces/general-refine-digest-card` collected by `harness/proof/collect.mjs` (real E2E, crash at `after-publish-rename`, roll-forward; test-double final approval → `humanApproval:none`) |
| G9 安装冒烟 | clean DSH 0.4.0-rc.1 profile: install, tools/commands/preset visible, command + NL + approval/reject/publish flow, A1/A2/A3/A5/A8/A9 probes, Office surface, no new port/telemetry | **pending** | `records/g9.json` not signed. `scripts/probe-dsh.mjs` with Electron asar: **confirmed-static=8, passed-local=2, failed=0** (`harness/results/v0.2.0/probe-dsh.txt`), but real Desktop install/click-through, live followup wake, interactive `userQuestions` and real A8 session-log authority remain unexecuted. |
| G10 打包 | `npm pack --dry-run` matches the whitelist; engines/dependencies | **pass** | whitelist now includes required `cordis.patch.yml`; package `files` corrected; see G10 details in `release-gate.json` |
| G11 文档/治理 | README/DETAIL/SECURITY/CHANGELOG 0.2.0/MIGRATION/ADR/TRACEABILITY/ROADMAP/locale/templates | **pass** (`records/g11.json`, lead-signed; reviewer to verify) | Docs reconciled to the real-tool E2E and current gate state; Q-09 drift fixed; ADR-0005…0010 Accepted |
| G12 独立审查 | spec (rev4), critical PRs, pre-release review records; residual risks explicitly accepted | **pass (CONDITIONAL)** (`records/g12.json`, reviewer-signed) | Original review of 095a45c was FAIL (RC-B1…RC-B6); delta review of 3ffb02c closed RC-B1/B4/B5 and core B6, accepted remaining majors RC-M1…RC-M12 explicitly. `docs/reviews/2026-12-30-release-candidate-delta-review.md`. Conditional acceptance does not mean release-ready. |
| G13 边界 | no standalone service/port/UI/user skill; no telemetry; `--yes` does not skip gates; reserved ids; human-approval assumption; cut items not restored | **pass** (`records/g13.json`, reviewer-signed) | `harness/proof/static-audit.mjs` → `records/g13-audit.json` (`allPass: true`); reviewer reviewed and signed; this is a static boundary audit, not Desktop E2E |

**Explicitly not done / not claimed:**

- npm publish of `dsh-materials-workflow@0.2.0` (and the tag/GitHub Release) — **not performed**; do not describe the package as published.
- Real-model quality rubric evaluation with human blind scoring and sign-off (G5); live NL model evaluation.
- Clean-profile DSH 0.4.0-rc.1 installation smoke and real A1–A10 desktop probes (G9).
- The reviewer accepted residual majors RC-M1…RC-M12 (see the delta review) instead of fixing them in 0.2.0; they include rubric selection/display edge cases, no-approval deep verify publish mismatch, publish-recovery re-verification window, evidence deep metadata gaps, DSH tools bypassing `api.js` legacy handling for un-migrated v1 runs (`RUN_UNREADABLE`), extraction index not anchored in `state.hashes`, conflict human attestation, board tamper trust boundary, and test/evidence-state hygiene. Acceptance is conditional on honest disclosure and on G5/G9 passing before release.
- Real `chi_tra` OCR (only `chi_sim` + `eng` were exercised), real Office `pptx`/`pdf` rendering routes (explicit `docx` Office route was exercised via LibreOffice), and a real human approval click-through in Desktop.
- Residual security notes from the independent review not fully closed: TeX is invoked with the spec-pinned argv (no `-no-shell-escape` / TeX sandbox flags), conflict `humanConfirmed` remains owner/verifier-attested, extraction index is not anchored in `state.hashes`, the file guard remains best-effort (documented in SECURITY), and gates still have several accepted fail-open edges (traceability/coverage/authority/multi-rubric/outline/conflicts, tracked as RC-M12 in the delta review).

The last recorded snapshot is a point-in-time artifact; the final decision rests on the release gate rerun and signed release records, not on this table.

### Out of scope for 0.2

- Standalone service/port/custom UI, generic BPM platform, security hardening program, dual implementation/dual-path production, mandatory verifier mutation calibration, `reference-review` workflow, XLSX/CSV/audio/video as formal inputs, XLSX output, data-defined operator registry (fixed seven operators + extension point), hosted CI gates for TLC, remote repository setup beyond this GitHub repo.

## Later candidates

- `reference-review`: exhaustive reference enumeration, multi-source lookup, reading, coverage and synthesis for 1000+ work units; external search through DSH web/MCP/CLI.
- Hosted CI for TLC and Harness regression gates.
- Data-defined operator registry.
- Additional verification hardening (mutation fixtures, sampled audit tooling).
- Optional native DSH Client view (never a separate service or port).
- Live quality baselines and real Desktop E2E regression automation: **v0.2.0 release blockers, not "later" items** — listed here only as follow-up regression work once the first real baseline exists.
