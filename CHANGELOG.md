# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

Planned **0.2.0** — see [docs/ROADMAP.md](docs/ROADMAP.md) and the confirmed [v0.2 requirements baseline](docs/REQUIREMENTS-v0.2.md).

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
