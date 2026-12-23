# Changelog

## Unreleased

## 0.7.1 — 2026-12-23

- Fix (Fly): the server read an empty folder after the volume mount moved from `/data` to `/state`, hiding existing accounts, grants and files. It now uses `/state/state`, and logs the state directory with account and grant counts at startup.
- Fix (Fly): the image shipped with shell and network off. The earlier open policy is back.
- Fix (Fly): sign-in limits count per visitor, not for everyone behind the proxy.
- Fix: a restart during sign-in no longer fails with `invalid_grant`; admin and account sessions also survive it.
- Fix: a guard lock no longer spreads to other conversations of the same account.
- Fix: `mizan_new_environment` with `carry_files:true` copied the workspace into itself.
- Add `mizan_workspace` actions `environments` and `switch`. `mizan_stop` now keeps the current environment unless `reset_environment:true` is passed (behaviour change).
- Fix: array fields with choices could not be submitted in forms.
- Fix: image search retries when Wikimedia Commons is briefly overloaded.
- Fix: SIGTERM no longer hangs while a client is connected; expired tokens get a `WWW-Authenticate` challenge.
- Add `mizan config edit`: opens the policy with `code --wait` (override with `MIZAN_EDITOR`) and saves only if it validates.
- `guard.mode` locks state-changing and data-leaking tools after untrusted content enters a session. Off by default.

## 0.7.0 — 2026-12-23

- AI-written (Claude): custom domains for workspace apps (`mizan_add/list/get/edit/remove_domain`), off unless `domains.enabled` is true. Needs Linux, `shell.enabled` to run an app, and a certificate added by the operator. No WebSocket proxying.

## 0.6.0 — 2026-12-23

- Add `shell.container.https`: allowlisted HTTPS egress for the container shell.

## 0.5.0 — 2026-12-23

- Add the OAuth device flow (`/device`) and a Fly.io deployment example.
- Add optional Docker isolation for `mizan_shell` (`shell.container`).
- Admin console previews policy changes and asks before saving a weaker one; add `mizan policy diff`.
- Fix: overwrites keep file permissions.
- Fix: removed or reset accounts stop their running sessions, jobs and schedules.
- Fix: parallel guesses could bypass the password lockout.
- Fix: `**/` globs missed root files; `*` crossed directories (behaviour change).
- Fix: MCP notifications no longer receive responses.
- Add `MIZAN_CLIENT_IP_HEADER` for per-user sign-in limits behind a proxy.


## 0.4.0 — 2026-12-22

- Fix connections dropping after about an hour (refresh lifetime was never extended past 120 s).
- Fix Claude Code sign-in (port-less loopback redirect URIs) and ChatGPT client metadata documents.
- Fix admin console sign-out failing with `origin_mismatch`.
- Add `/lc/<key>` personal MCP URLs, `mizan account url|rotate-url` and account management in the admin console.
- Add the `/account` self-service portal and `/invite/<code>` links.
- Add `oauth.signup` (`invite` default, `first`, `open`, `off`) and `oauth.operators` with the `mizan_operator` tool.
- Add admin password reset and unlock; removed usernames can no longer be reused.
- Add a Claude Code plugin manifest.

## 0.3.0 — 2026-12-22

- Fix `mizan_shell` not finding Node under nvm.
- Fix `mizan_fetch`, `mizan_fetch_html` and `mizan_image_search` failing with `Invalid IP address: undefined` on Node 20+.
- Add local accounts with one-time invites (`oauth.localAccounts`, `mizan account`).
- Persist the undo journal across restarts (`fs.persistUndo`) and re-check policy before undoing.
- Add `shell.denyCommands`, `shell.denyArgs` and `*`/`?` wildcards in shell rules.
- Add a Dockerfile.
- Add background shell jobs (`mizan_shell` `background:true`, `mizan_jobs`), `tools.perMinute`, `admin.lockPolicy` and `mizan policy set`.
- Rotate full audit logs (`audit.rotate`, default on) instead of refusing every tool call.
- Bound the undo journal (50 entries, 8 MiB).
- Cancel scheduled calls and background jobs when a session is revoked, expired, rotated or stopped.
- Drop stored OAuth grants at startup for logins no longer in `allowedLogins`.
- Security: `denyRead`, `denyWrite` and `sensitiveGlobs` now cover whole subtrees (previously search, glob, write, edit and share ignored directory rules), and `**/` also matches at the root.
- Security: moving or trashing a directory is refused when it contains denied paths.
- Security: tools can no longer address `.mizan-trash` directly, which allowed the trash index to be corrupted.
- Add `tools.limits` per-session call budgets, MCP tool annotations and `mizan policy explain`.
- Report the package version in MCP `serverInfo` (was hard-coded to 0.1.0).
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
