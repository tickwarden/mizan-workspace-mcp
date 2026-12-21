# `tickwarden/hardtools` static review record

This document records what was inspected to scope Mizan. It is not a line-by-line security audit and it does not claim every edge case has been read or independently validated.

## Handling / commands

- Repository: `/home/user/source-review`, upstream URL `https://github.com/tickwarden/hardtools.git`; inspected HEAD reported as `365914c` on 2026-12-21 (282 commits in the local history at that time).
- The original repository was **not executed**: no `npm test`, build, CLI, server, or project script was run.
- Read-only inspection included `sed` sections of source modules; README/security docs; package and plugin metadata; GitHub Actions and Fly/Docker deployment configuration; and excerpts of OAuth, workspace, user-input, shell, settings, policy, filesystem, audit, and connector tests.
- A full-tree read was requested and executed in `/home/user/source-review`: `find . -type f -exec head -n 1000 {} +`. It exited 0, but the tool truncated stdout. This included `.git` and `node_modules`; it is not evidence the entire output was manually reviewed.
- The user then requested `grep -rn "" /home/user/source-review`, which was run before creating this project's files. It exited 0; stdout was truncated by the interface and binary matches were reported for Git object/index files, esbuild, and Playwright assets. This demonstrates a broad scan occurred but does not make the output fully reviewable.
- No credentials were intentionally added to a query or command. The read-only scans may have surfaced repository-local values in the truncated tool output; no source code was executed.

## Project shape and capabilities observed

`package.json` described `hardtools` v1.5.45, ESM TypeScript, Node >=20, with MCP SDK server/client, Zod, TypeScript, esbuild and test/build/bundle scripts. The repo exposes a substantial MCP workspace suite: guarded file read/write/edit/glob/mkdir/move/trash/empty-trash/undo, bounded search, shell, variables, network fetch/fetch-html, image search, file shares and transfer, user forms/ask, scheduling, account memory, workspaces/session environments, tool policy/status, local accounts, OAuth and an operator UI.

Static code review included portions of `src/index.ts`, `src/server.ts`, `src/settings.ts`, `src/oauth.ts`, `src/localauth.ts`, `src/local-cli.ts`, `src/workspaces.ts`, `src/config.ts`, `src/guard.ts`, `src/fs-tools.ts`, `src/fs-extra.ts`, `src/trash-index.ts`, `src/net.ts`, `src/fetch-html.ts`, `src/search.ts`, `src/shell.ts`, `src/workspace-shell.ts`, `src/workspace-egress.ts`, `src/audit.ts`, `src/persist.ts`, `src/policy-store.ts`, `src/panel-policy.ts`, `src/operator-tool.ts`, `src/user-input.ts`, `src/memory.ts`, `src/schedule.ts`, `src/variables.ts`, `src/share.ts`, `src/transfer.ts`, `src/image-search.ts` and docs/tests that reference them. Several source reads were partial because combined outputs were truncated.

## Findings relevant to alternative design

### Workspaces, accounts and session identity

- The inspected `src/index.ts` says account-shared workspaces are the default. `HARDTOOLS_PER_SESSION_WORKSPACE=1` opts into per-session roots. A legacy session map is persisted when state storage is configured.
- `test/session-workspace.test.mjs` has cases for account sharing, strict per-session isolation and `/lc` local-account workspace routing.
- `src/settings.ts` contains per-user tool/network/allowlist preferences and browser settings. Its local session cookie path checks sign-out time, local account state and password-version time; logout revokes grants and records sign-out. Full cross-module sequencing and race behavior remain unassessed.
- `src/localauth.ts` excerpts show scrypt password verification, failed-login throttling, one-use invite hashes, operator password reset and atomic file replacement. Full creation/login flows and multiprocess behavior were not traced end to end.
- `src/workspaces.ts` excerpt filters workspace listing/adoption by owner/user, skips symlinks when measuring, and excludes scratch/trash/owner markers during adoption. Filesystem race and concurrency behavior were not fully assessed.

### OAuth, `/lc`, hosted clients and scopes

- `src/oauth.ts` excerpts include GitHub identity authorization with login/email allowlists, local-account and `/lc` connector paths, and a direct bearer-token form fallback.
- It requests GitHub scopes `read:user user:email`. `read:user` is sufficient for login identity; `user:email` is only justified when verified/private-email checks are used. Mizan's default is narrowed to `read:user` and only fetches email when configured.
- `.github/workflows/hardtools-mcp.yml` accepts GitHub login/email allowlist inputs. The inspected dispatch validation permits both lists empty when a GitHub client ID exists, warns, and sets `HARDTOOLS_OAUTH_ALLOW_ANY=1`. That is an explicit open-account posture rather than fail-closed allowlisting.
- README/client templates state that Claude web OAuth uses `claude.ai` / `claude.com` callback routes; ChatGPT may use `connector_platform_oauth_redirect` or `connector/oauth/{callback_id}`. The inspected docs explicitly state that live hosted-client flows were not verified. Mizan accepts these callback families but is likewise not live-verified.
- The original docs distinguish Claude Code/Desktop static bearer headers from hosted web clients which need OAuth because the hosted connector UI cannot set arbitrary authorization headers. They describe OAuth discovery, dynamic registration, PKCE S256, and no token in the MCP URL.
- The precise `/lc` contract is application-specific, not a protocol standard. In the inspected original code/tests it connects local-account authorization to workspace routing. Mizan's current `/lc` is only a handoff page and does not claim local-account parity.

### Filesystem, shell and network

- `src/net.ts` excerpt has private/special-address checks and DNS validation; redirect and connection-time controls exist in code paths. The complete module and all network callers were not traced end-to-end, so no comprehensive SSRF conclusion is made.
- `src/shell.ts` and docs describe different local vs remote behavior. The security docs explicitly say local host shell runs as the OS user; command deny lists are empty by default and are not a boundary. Remote shell can use an isolated workspace launcher with explicit constraints, but it is not a VM. The exact worker/container behavior needs independent review.
- The original `SECURITY.md` lists outstanding risks such as shell path-argument heuristics, lack of CPU/memory limits, TOCTOU, content-injection heuristics and audit truncation unless a trusted checkpoint is held elsewhere.
- Original transfer, trash, no-clobber move, undo and share components are distinct modules; their combined crash/race failure modes were not fully examined. Their tests are extensive, but tests were read only and not run.

### Persistence, policy and operator UI

- `src/persist.ts` describes AES-256-GCM state files with atomic temp/rename writes. Settings and user-input stores are separate persistence paths; end-to-end key rotation, corruption, process concurrency and recovery were not completed.
- Custom policy code includes tool enable/disable and call limits, operator/user command/domain list narrowing, lint findings and policy diffs. `policy-store.ts` includes schema validation, version preconditions, backups and atomic replacement; `panel-policy.ts` documents authenticated edits and confirmation before loosening.
- The original `SECURITY.md` notes that built-in user settings can replace, not intersect, operator shell/network allowlists; custom policy intersects to narrow. It recommends custom policy for multi-user deployments.
- The admin, operator-tool, local account, settings and OAuth surfaces are separate components. This review did not verify every route's Host/Origin/cookie/auth behavior or every UI/API authorization boundary.

### Packaging and client metadata

- `.claude-plugin/plugin.json` and `marketplace.json` were version 1.5.45. ChatGPT plugin templates/readme say listing metadata is host-supplied and mention a missing OpenAI challenge route.
- CI runs Node tests/build and package metadata scripts; deployment uses GitHub Actions/Fly/Docker templates. These are static file observations, not evidence the deployment succeeds.
- The repo describes itself as AI-generated and says independent human security review has not taken place. That statement was retained as an appropriate caution, not treated as a security defect by itself.

## Remaining review work

The user's request covers all source, tests and operational behavior. The broad grep/head pass is not a substitute for reading every source/test/deploy file in manageable sections. In particular, the original `oauth.ts`, `settings.ts`, `server.ts`, `user-input.ts`, `net.ts`, persistence stores and workspace-shell paths deserve focused follow-up before anyone describes this as a complete audit. Mizan is a separate implementation; it has not been tested against live Claude/ChatGPT clients and does not yet implement every feature listed in the original README.
