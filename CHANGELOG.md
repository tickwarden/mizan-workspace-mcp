# Changelog

## Unreleased

## 0.13.0 — 2027-01-02

- The URL scheme check no longer takes quadratic time on long shell input (AI-written, Claude).
- `shell.allowSchemes` limits the URL schemes in shell input; an empty list cuts the sandbox network. The sandbox now mounts the system read-only and hides `/run` and credential files; accounts get no shell without a sandbox. Passwords use a costlier scrypt and personal URL keys are encrypted at rest (AI-written, Claude).
- Folder copy includes `.git` and `.env` again; pending schedules are capped at 50 per sign-in; a read-only policy can dry-run `mizan_new_environment` (AI-written, Claude).
- The browser pages have their earlier styles again; the shared stylesheet `src/page-style.js` is removed (AI-written, Claude).

## 0.12.0 — 2027-01-01

Written by AI (Claude and an Arena.ai agent).

- Security: stricter checks for paths, hard links, restore destinations, network ports, reused refresh tokens and schedules.
- Read-only policies also refuse changes to notes, workspaces, backups and share links; stopping and revoking stay possible.
- A damaged audit log is no longer replaced under fail-closed: the server starts, and tool calls are refused until it is moved away.
- A backup belongs to its workspace root and is not restored into another configured root.
- The pages a browser shows (sign-in, accounts, device, input forms, admin console) share one stylesheet, `src/page-style.js`: light and dark themes, focus rings, button and link motion, and no motion with `prefers-reduced-motion`.
- `mizan_new_environment` with `from_backup` reports `files` and `bytes` of the backup next to `restored` and `blocked`.
- Removed `scripts/image-tools.sh` (it checked the old Docker image) and `mizan.config.example.json` (nothing referred to it; `mizan init` writes the starter policy).
- Removed the Fly.io deployment: `fly.toml`, the Docker image, its policy, workflow, smoke scripts and tests.
- `Serve` (GitHub Actions) asks the relay's `/healthz` every 24 seconds. Three failed checks in a row stop the run with exit code 1, after the state is saved. The check runs inside `deploy/actions/serve.js`; the earlier shell loop never saw a failure, because the server answers `ok:true` or nothing.
- `Serve` reads the policy from the repository variable `MIZAN_POLICY` (JSON, merged over the defaults). Sign-in, the folders, the admin console and session isolation stay fixed.

- `mizan_read` and `mizan_move` with `copy:true` reach files in `.mizan-trash`; writing there stays refused, and `mizan_empty_trash` deletes (AI-written, not tested).
- `mizan_stop` and `mizan_new_environment` take `reset_temp` (default true), which empties the private `/tmp` of the account; `false` keeps it. `mizan_stop` with `keep_jobs:true` also keeps it (AI-written, not tested).

- Over HTTP, `mizan_audit_export` `tail` and `summary` work again, and `verify` checks the log file instead of reporting it as kept in memory (AI-written fix, not tested).

Review by Claude (AI). See CREDITS.md.

### Security
- A read-only policy no longer lets `mizan_workspace_backup` delete or unpin backups.
- Moving, copying or restoring a folder cannot create files where `fs.denyWrite` forbids it.
- `mizan_workspace_restore` with `to` leaves out files that `fs.denyRead` now blocks.
- With `signup: first`, removing the last account no longer lets the next visitor register.
- Download links end with their sign-in, also after a restart.
- `tools.perMinute` counts each account on its own.
- A sign-in started with a password form cannot be finished through GitHub.
- A flood of usernames no longer lifts the lock of every account.

### Fixed
- A regex `replace_all` with more than 10,000 matches is refused instead of replacing only a part.
- `mizan_glob` sorts all matches before it cuts the list.
- The admin page, `policy set` and `config edit` refuse a policy that the server would not start with.
- An empty JSON-RPC batch is an invalid request.
- The server starts again when the `owner` account was removed.
- Deleting an account on `/account` accepts capitals and spaces around the typed name.
- Removing an account in the admin console ends its sign-ins at once and reports a failure.
- Reading a form by `request_id` alone is not locked by `guard.mode`.

### Other changes

- `mizan_shell` takes `command`: one command as text, or an array of commands that run in order until one fails. No shell is involved, so pipes, redirects and `$` expansion are refused, and every command is checked against the rules before the first one runs.
- `mizan_read` returns PNG, JPEG, GIF and WEBP files as pictures.
- Clients with MCP Apps show the forms of `mizan_ask` and `mizan_user_input` inside the chat. Answers go from the form straight to the server through `/ui/app/<id>`; the browser link still works.

## 0.11.0 — 2026-12-24

Personal addresses sign in by themselves:

- An address `/lc/<key>` no longer asks for username and password. **It is now as secret as a password; before, it only named the account.** If other people may have seen yours, replace it on `/account` or with `mizan account rotate-url NAME`.
- Replacing the address ends every sign-in made with it. A new password also replaces the address.
- `oauth.connectorSignIn: false` brings the password form back.

`--tunnel`:

- The printed address often did not work: Mizan showed it before Cloudflare had published the name, and an early visit made resolvers remember it as missing. Now the name servers of Cloudflare are asked, and the address is printed once a request through it has arrived.
- An address that does not answer within 90 seconds is replaced by a new one, over HTTP/2 if the network blocks QUIC.
- Mizan says so when the address works but the DNS server of this computer does not find it.
- `http://127.0.0.1:8787` works next to the public address. A browser that opens an MCP address gets an explanation instead of an error in JSON. Clients no longer wait for an event stream, which quick tunnels hold back.

Six more options for each of the 34 tools, listed in [TOOLS.md](TOOLS.md). Among them: `mizan_read` reads several files, the end of a file or only the places with a text; `mizan_edit` takes regular expressions and line numbers; `mizan_move` copies; `mizan_shell` takes standard input; `mizan_jobs` waits for a text; `mizan_undo` can redo; `mizan_fetch` returns one section or one JSON value; `mizan_workspace_backup` shows files and differences. The list of tools that a client reads grew from about 3,400 to 6,400 tokens. Tools you do not need can be switched off on `/account`.

Security:

- `mizan_move` could rename a file that `fs.denyRead` blocks and so make it readable, and the preview of `mizan_edit` showed its text.
- An authorization code that is used again later ends the sign-in it gave.

Fixes:

- Several edits of one file in one `mizan_edit` call: only the last one was kept.
- `mizan_undo` now also takes back `mizan_mkdir` and `mizan_restore`.
- An account lost sight of its older workspaces once the server had more than 1,000.
- With `guard.mode: external`, listing notes and backups was blocked although it changes nothing.
- A question of more than 200 characters in `mizan_ask` was refused with a misleading error.

## 0.10.1 — 2026-12-23

- `mizan serve --http` opened a public address without being asked. Only `--tunnel` does that now. The setting `admin.tunnel`, which the first start wrote by itself, is ignored; to keep a public address, start with `mizan serve --http --tunnel`.
- `mizan serve --local` and `mizan serve --tunnel` work without `--http`; before, they were refused.
- `--local` had no effect on `MIZAN_PUBLIC_URL` and on an `admin.host` that other computers can reach. Now it wins.
- `npm exec` and `npm start` keep options for themselves, so Mizan started as plain `mizan serve` and waited in silence. It now says so.

## 0.10.0 — 2026-12-23

A few calls could use up the plan of a Claude or ChatGPT user: one web page cost up to 73,000 tokens, and the model reads every result again on each later turn. Results are now short unless more is asked for:

- `mizan_fetch` returns the text of a page instead of its HTML. `links:true` adds menus and link addresses, `raw:true` returns the source, `start_index` continues a long page.
- `mizan_read` returns at most 20,000 characters and says where to go on.
- `mizan_shell` returns up to 8,000 characters and keeps the beginning and the end; before, the end was lost. `max_output_bytes` shows more.
- `mizan_list`, `mizan_trash_list`, `mizan_memory` and `mizan_workspace` come in parts with `next_offset`. `mizan_list` and `mizan_trash_list` now return `{"entries":[…]}` and `mizan_memory` `{"notes":[…]}` instead of a plain list. `mizan_list` gives only names, with `/` behind folders; notes and trash come newest first.
- `mizan_search` returns 50 matches unless `max_results` says otherwise, and shows the text around a match in a long line.
- `mizan_fetch_html` returns at most 20,000 characters at a time and `mizan_audit_export` 4,096 bytes unless `chunk_bytes` says otherwise. `mizan_schedule` shows the result of a call only with `action:get`.
- JSON comes without indentation, and the tool list is shorter.
- New setting `tools.maxResultChars`: the most characters one result may have.

Server image:

- Ubuntu 26.04 instead of Alpine, with common command-line programs, compilers and Python packages.

## 0.9.0 — 2026-12-23

Back after their removal in 0.8.0:

- `mizan_transfer_file` copies files from the folders in `transfer.sources`. It now also takes paths relative to such a folder, and its copies can be undone. On a server that sets it, the folder is named in the policy.
- `mizan_stop` now also works on servers without accounts.

Security:

- With a narrow `shell.allowCommands`, session variables such as `GIT_EXTERNAL_DIFF` could start any program. They are refused.
- A folder above the home folder, or one that contains Mizan's own state folder, was accepted as a workspace. The file tools could then read password hashes. Such a policy no longer loads.
- Some search patterns, `.gitignore` lines and web pages could freeze the server for minutes.
- A web server's broken redirect could crash Mizan.
- One account could use up the open forms and shares of all accounts.
- A copied refresh token that is used again ends the sign-in.

Fixes:

- Shell: a command with a very long argument, or a variable with a NUL character, blocked the shell until the restart. `HOME` in `shell.envAllow` had no effect. A program that left its process group could outlast the time limit.
- Undo: a failed `mizan_edit` left entries behind, and two conversations of one account erased each other's.
- Trash: one half-written line made every entry unreachable.
- Environments: after 64 there was no way to make room. `mizan_workspace` can now delete one. `carry_files` keeps file modes and hidden files. Switching clears the variables, forms and background commands of the environment that was left.
- Search: `.git` no longer counts towards `fs.maxEntries`, `!folder/` no longer brings back files that another rule ignores, and one bad `.gitignore` line no longer disables the others.
- Schedules: a finished one can no longer be "cancelled", and old ones make room for new ones.
- `mizan_ask` works without options. A password reset ends the lock after wrong passwords.
- `mizan policy set` reaches nested settings such as `shell.container.memoryMb`. `mizan check` no longer calls an empty `allowCommands` "every command is allowed"; it allows none.
- Checking a 60 MB audit log needs far less memory. Logs of ended sign-ins are deleted after a week; the main log keeps their entries.

## 0.8.0 — 2026-12-23

One command to publish:

- `mizan serve --http` (also `-http`) is enough on a new computer. It writes the policy, creates an account, opens a public HTTPS address and prints what to paste. `--local` skips the public address.
- `serve`, `check`, `doctor`, `config show` and `account` now use `~/.mizan/config.json`, like `init` and `policy set` already did.
- Add `mizan account reset NAME`. `account add`, `passwd` and `hash-password` ask for the password in a terminal without showing it.

Backups, rewritten:

- Restore repairs changed files; before, it reported success and left them damaged. The replaced versions go into a new backup first. `only_missing: true` keeps the old behaviour.
- File modes, empty folders, symlinks and hidden files are saved. Everything skipped is listed.
- One large file or a big `node_modules` no longer makes the backup fail. The limit is 512 MB, and unchanged files take no extra space.
- The oldest backup makes room for the 17th, and `action: delete` exists. Backups of older versions can still be restored.

Security:

- Shell commands could read the admin password, the accounts and other accounts' files, and could stop the server. On Linux with bubblewrap they no longer can (`shell.sandbox`).
- Cancelling a background command whose program does not exist could kill the server.

Fixes:

- Broken, oversized or empty requests get 400 or 413 instead of 500.
- A wrong password shows the sign-in form again.
- Undo no longer gets stuck when a file or trash entry is gone. `skip: true` passes over an entry.
- Regex search checked only part of a large workspace.
- A half-written log line or damaged share no longer prevents the start.
- New clients can always register; before, 1,000 old registrations blocked them for good.

Removed, because unused:

- `mizan_add_domain`, `mizan_list_domain`, `mizan_get_domain`, `mizan_edit_domain`, `mizan_remove_domain`, `mizan_transfer_file`, `mizan_operator`, `mizan_stop`, `mizan_list_all_tools`, `mizan_manage_tool` and `mizan github status`. Policies that still name them load; `mizan check` lists what is ignored. `mizan_status` lists the tools, `/account` switches them, `/admin` and `mizan account` manage accounts.
- Tests and scripts are no longer part of the npm package.

## 0.7.1 — 2026-12-23

- Fix: the server read an empty state folder after the volume mount moved, hiding existing accounts, grants and files. It now logs the state directory with account and grant counts at startup.
- Fix: the production image shipped with shell and network off. The earlier open policy is back.
- Fix: sign-in limits count per visitor, not for everyone behind the proxy.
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

- Add the OAuth device flow (`/device`).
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
