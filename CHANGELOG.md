# Changelog

## Unreleased

- Harden the manual npm release workflow with pinned Actions, Node 22/24/26 verification, release-version guards, npm provenance, clean-install smoke checks and registry signature verification.
- Make `mizan_glob` respect nested `.gitignore` rules by default, with an explicit opt-out.
- Persist bounded HTTP share snapshots across server restarts in the private state directory; retain volatile stdio shares and disclose that HTTP snapshots are unencrypted at rest.

## 0.2.0 — 2026-12-21

- Add central MCP tool preflight: closed-schema argument validation, payload limits, policy/tool availability checks, and shell command/cwd/resource validation before spawn.
- Add CLI command and flag grammar checks before handlers can run, plus bounded no-follow policy file loading and workspace-root directory validation.
- Add `mizan_workspace_backup` and `mizan_workspace_restore` for owner-scoped, bounded local snapshots with HMAC-authenticated manifests, SHA-256 content verification, preview-first restores, and no-overwrite writes.
- Expand tool contract checks and Node.js CI coverage; package tarballs are verified with `npm pack --dry-run`.
- Clarify backup confidentiality limits: data is unencrypted, and path exclusions do not provide content-level DLP.
- Keep the dependency-free runtime and existing least-privilege defaults.

## 0.1.0 — initial public release

- Initial npm release with stdio/HTTP MCP, policy controls, file tools, GitHub OAuth, session isolation and operator console. See the repository's release record for historical details.
