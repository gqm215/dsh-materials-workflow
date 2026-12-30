# Security Policy

## Supported versions

| Version | Status | Security fixes |
|---|---|---|
| 0.2.x (current line; `0.2.0` implemented / verification pending, npm release not yet done) | Supported | Best effort |
| 0.1.x | Legacy; `runs/` remains readable/read-only, migrate with `materials migrate` | Best effort |
| < 0.1.0 | Not supported | — |

Security hardening is not the primary focus of v0.2, but integrity mechanisms — source hashing, the file-write guard, human approval, hash-sealed evidence and submission-time re-checks — remain part of the product contract. 0.2.0 has not yet passed its release gate; this policy describes the intended security posture of the implemented code, not a released or audited guarantee.

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Include:

- affected version/commit and DSH version;
- a minimal reproduction and affected files;
- impact (what an attacker could read, change, or bypass);
- any suggested mitigation.

**Never include real credentials, tokens, private material content, or customer data in a report.** Use synthetic samples or redacted excerpts. The maintainer will acknowledge, investigate, and coordinate disclosure through the advisory.

## Integrity model (what is enforced, and where)

- **Authoritative at submit time.** The write guard is best-effort. The authoritative integrity checks are recomputed by the engine: at every `materials_submit`/`materials_approve`, the source manifest and hashes are rechecked, artifact hashes are verified, and gates are re-evaluated. Source edits/additions/deletions after start are detected by `manifest-integrity`; render records, final-map, clean, traceability and task-board/coverage completeness are gate-checked. `evidence/<req-id>/manifest.json` hashes all other evidence files, and `materials evidence verify --run <id>` (or `evidence verify --deep`) re-checks the proof pack; `--deep` re-runs claim/gate/validator checks and is required by the release gate.
- **Approval.** `materials_approve` records a human decision obtained through the host `userQuestions` channel using exact fixed-option id/label mapping; free text is recorded as a note and does not approve. Approval records (`APR-*`) are append-only and bind `subjects`/`subjectHash`; a final approval binds the rendered candidate, sidecar, final traceability, final-map and verification report hashes. The approve tool schema has no `decision`/`answer` fields, so the model can only initiate the question.
- **Roles.** Owner / producer / verifier are derived from host-injected session identity, never from tool arguments. A verifier is refused every production write on the same run; the owner cannot claim verification tasks; verification tasks are bound to the candidate subject hash and reopen when artifacts change.
- **Single publish transaction.** Publication moves the render-derived candidate into `deliverables/<req-id>/` only after final approval; publication verifies the candidate hash matches the approved subject, performs cleanup checks, and seals evidence at the final revision. A failed publish does not mark the run completed.
- **State validation.** Control-plane state carries a revision/CAS and is written atomically with a journal and recovery. A tampered or corrupted state/journal is reported (`RUN_UNREADABLE`, `JOURNAL_*`), not silently trusted.

## Scope notes and known limitations

- **File guard is best-effort, not a security boundary.** `ctx.tools.guard` intercepts `write`, `edit`, `apply_patch` and `str_replace_editor` writes to protected paths (`.workflow/**`, `00_intake`/`units`/`board`/`ledger` protected files, `evidence/**`, `requirements/**`, `deliverables/**`, active `sources/`, engine-owned `50_final` files, etc.; `render`-stage candidate/build/final-map writes are allowed per adapter). **Shell/PowerShell/Bash tools, PTC `run_code`, MCP tools, Office/skill internals and command handlers are not covered by the guard.** They can bypass it. Source changes are discoverable through hashes, but state files edited via a shell cannot be fully protected; do not give shell access to untrusted models/users. Guard diagnostics are in-memory and bounded, not a durable audit log.
- **Materials are treated as trusted input.** v0.2 retains hashing, the guard and human approval, but does **not** promise defence against malicious source materials, prompt injection carried in materials, or Office macros. Templates and user-provided definitions are also trusted input. Only run workflows on materials and definitions you are willing to trust.
- **Independent verification is role/session isolation, not process or code isolation.** Verifiers run as fresh subagent sessions of the same model (not owner/producer), and reports are subject/hash-bound and gate-checked; the engine can validate fields, coverage and hashes but cannot prove semantic correctness or a truly independent process. Reports disclose this in `independenceNote`; the human final approval and rubric evaluation supplement it. Do not present `model-attested` findings as `engine-verified`.
- **Approval requires a real human in an interactive session.** With no `userQuestions` service, no owning agent, or a cancelled/timed-out prompt, no approval is recorded and state is unchanged (`APPROVAL_CHANNEL_UNAVAILABLE` / `HUMAN_ANSWER_EMPTY`). This is a host-environment assumption, not cryptographic proof of a human identity; unattended runs stop at approval gates.
- **Migrated v1 archives are not re-verified.** `materials migrate` copies v1 runs into read-only v2 archives; legacy proof packs (`manifest.status: 'legacy'`) carry a mandatory "v0.1 迁移归档：未经 v0.2 独立验证…" warning and are verified by hash only. `evidence verify --deep` skips claim/gate re-runs for legacy archives. v1 `xlsx`/`txt` deliverables are archived, not published. `runs/` is never modified or deleted by v0.2.
- **No telemetry, no network listeners, no standalone service.** The plugin collects and reports no usage data; it opens no listening port and adds no standalone service/UI. It makes no network requests of its own. Network access happens only when the user/agent or a skill/tool explicitly invokes web/MCP/CLI capabilities, and such access is recorded in evidence. Zero telemetry is an implementation property, not a claim about DSH or third-party tools.
- **No bundled TeX/Tesseract/Office runtime.** External binaries and Office tools are invoked from the environment; their own security posture is outside this bundle. Toolchain presence and versions are recorded in preflight/evidence.
- **CLI is read-only unless migrating.** `runs`, `status`, `verify`, `claim`, `evidence verify`, `definitions validate` do not modify runs; `migrate` writes only new v2 archive/deliverable/evidence/requirement artifacts and reports, never `runs/`.
- **Current verification state (2026-12-30).** Core implementation and real-tool E2E are complete on the release machine (Chinese OCR `chi_sim` via tesseract, LibreOffice DOCX Office route, `pdftotext`, real `xelatex` PDF; 10/10 E2E, 0 skipped), but the release gate has **not** passed and 0.2.0 is not published to npm: G5 quality (real model judging + human blind sign-off) and G9 clean-profile Desktop install/probes are outstanding. Accepted residual risks from the independent delta review include: TeX is invoked with the spec-pinned argv (no `-no-shell-escape`/sandbox flags), extraction index is not hash-anchored in state, conflict `humanConfirmed` is self-attested, the file guard/board are best-effort rather than a security boundary, DSH tool wrappers bypass the api legacy layer for un-migrated v1 runs, and several gate fail-open edges remain (RC-M1…RC-M12 in the delta review). No security audit or penetration test has been performed; do not represent this policy as a certification.
