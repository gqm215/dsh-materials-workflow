# Security Policy

## Supported versions

| Version | Security fixes |
|---|---|
| 0.1.x | Best effort |
| < 0.1.0 | Not supported |

Security hardening is not the primary focus of v0.2, but integrity mechanisms (source hashing, file guards, human approval) remain part of the product contract.

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Use GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Include:

- affected version/commit and DSH version;
- a minimal reproduction and affected files;
- impact (what an attacker could read, change, or bypass);
- any suggested mitigation.

Never include real credentials, tokens, or private material content in a report. The maintainer will acknowledge, investigate, and coordinate disclosure through the advisory.

## Scope notes

- The plugin registers Host tools and a file-tool guard. Shell tools are outside that guard; integrity of sources is hash-checked, but do not run untrusted shell commands in a workflow workspace.
- Materials are treated as trusted input in v0.2; prompt injection from materials is not a guaranteed security boundary.
- The bundle does not collect telemetry and does not open network listeners.
