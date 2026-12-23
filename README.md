# Mizan Workspace MCP

**Mizan** is a separate, dependency-free Node.js MCP workspace server. It has a strict-by-default policy engine, filesystem tools, opt-in literal-argv shell, SSRF-aware HTTPS fetch, per-session MCP identities, a GitHub OAuth gateway, operator console, and CLI. It is not a fork or drop-in rebrand of `hardtools`.

> **Source and release status:** The repository source currently declares `mizan-workspace-mcp@0.7.0` in `package.json`. This does not mean `0.7.0` is published: npm publication is a separate, manually verified workflow, and the latest GitHub early-access release currently listed is [v0.2.0](https://github.com/tickwarden/mizan-workspace-mcp/releases/tag/v0.2.0). Check the registry before installing a published version with `npm view mizan-workspace-mcp version`; do not assume the repository version is available on npm. Mizan is not independently security-certified, and optional shell execution is not an OS sandbox; review the deployment and threat model before production use.

## What is implemented

### MCP tools

| Tool | Capability / default boundary |
|---|---|
| `mizan_status` | Effective profile, scoped roots, enabled tools and audit checkpoint; excludes variable values and bearer tokens. |
| `mizan_audit_export` | Owner-scoped immutable JSONL snapshots, delivered in base64 byte chunks (up to 8 MiB; four snapshots, 15-minute TTL) with a pinned head for offline verification. |
| `mizan_workspace` | HTTP-only owner-scoped workspace listing and no-clobber adoption between prior sessions for the same GitHub account. Never lists or adopts another account's workspace. |
| `mizan_workspace_backup` | Owner-scoped persistent snapshot create/list/verify, HMAC-authenticated manifest and per-file SHA-256. Skips sensitive/denied paths, links, hard links and Mizan trash; capped at 5,000 entries, 8 MiB/file, 64 MiB/snapshot and 16 snapshots. Backups are stored locally, unencrypted, in the private state directory; path filtering is not content-level DLP. |
| `mizan_workspace_restore` | Verifies the entire backup before planning, previews conflicts by default, and restores only missing files after `confirm:true`. Never overwrites an existing path and enforces the current workspace and write policy. |
| `mizan_new_environment`, `mizan_stop` | HTTP-only fresh isolated environment with prior files preserved, optional bounded carry-forward, variable/form cleanup, and client-facing end-conversation directive. The tool cannot close the client's chat. |
| `mizan_list_all_tools`, `mizan_manage_tool` | List enabled/disabled/unavailable tools and save per-account tool preferences. Operator-disabled tools cannot be re-enabled; status and management tools stay on. |
| `mizan_list`, `mizan_read` | Root-confined listing/read, bounded UTF-8 reads, hidden sensitive paths, symlink/hard-link refusal, SHA-256. |
| `mizan_write`, `mizan_edit` | Strict opt-in writes, no-clobber create, hash-guarded overwrite, exact-match edit, dry-run, pre-commit concurrent-change check and rollback attempt. A likely-secret pattern scan blocks a few known token/key formats; it is heuristic only. |
| `mizan_mkdir`, `mizan_move` | Root-confined directory creation and no-overwrite move. |
| `mizan_trash`, `mizan_trash_list`, `mizan_restore`, `mizan_undo` | Reversible same-filesystem trash and a live-session in-memory undo journal. Undo is not durable across process restart. |
| `mizan_glob`, `mizan_search` | Bounded path walk, symlink skipping, and nested `.gitignore` rules by default for both tools; set `respect_gitignore:false` to include ignored paths. Search is literal by default; optional regex runs in a terminable worker with per-file and whole-search budgets. |
| `mizan_add_var`, `mizan_list_vars`, `mizan_delete_var` | Session-local variables; values are not listed or audited. They are not a secrets vault and a child command may print a value. |
| `mizan_shell` | **Off by default.** `argv` only, never `shell:true`; the executable and argument prefix must match `shell.allowCommands`. Timeout/output limits, scrubbed environment, and optional named variables. It still runs as the OS user and is not an OS sandbox. |
| `mizan_transfer_file` | Optional explicit `transfer.sources` directories; copies only regular, non-symlink, single-link files into a workspace with size limits and hash-guarded replacement. Hidden unless at least one external source directory is configured and filesystem writes are enabled. |
| `mizan_fetch` | **Off by default.** HTTPS only, exact/suffix allowlist, no credentials, DNS validation and address pinning, redirects revalidated, private/reserved IPv4 blocked, response size/type/timeout bounded. IPv6 destinations are deliberately refused. Response is marked untrusted. |
| `mizan_fetch_html` | **Off by default.** Reuses the same SSRF/DNS/redirect controls; bounded HTML pagination, optional CSS handling and script stripping. `sanitize:true` is best-effort only—not a safe-to-execute guarantee. Mizan returns the page as untrusted text and never runs it. |
| `mizan_image_search` | **Off by default.** Searches Wikimedia Commons metadata and uses the official FabricMC raster for Minecraft Fabric-logo intent; optionally attaches small header-checked previews. Allowlist Commons/upload hosts plus `fabricmc.net` for Fabric assets. Metadata and licensing are untrusted; no brand reuse license is assumed. |
| `mizan_empty_trash` | Permanent deletion is unavailable by default; preview first, then `confirm:true` is required. It is exposed only when filesystem writes are enabled and never follows symlinks. |
| `mizan_share` | Creates a bounded snapshot of one file, expires in 1–60 minutes, can be listed/revoked, and is isolated by MCP identity. HTTP mode persists snapshots in the private state directory and returns a random capability URL; stdio returns an in-memory MCP resource attachment. Share links grant file access to anyone holding the URL. |
| `mizan_ask` | HTTP-only one-time question form with 2–12 choices, multi-select, optional custom answer, poll/wait/cancel. The answer is returned only to the requesting MCP identity. |
| `mizan_user_input` | HTTP-only one-time typed form (up to 8 fields). Secret values never appear in MCP results or audit and can enter a shell only with `inherit_user_input:true`; shell output masks them. Forms and answers are memory-only and vanish on restart. |
| `mizan_memory` | Account-scoped notes persisted separately from the workspace. Search is literal; entries are untrusted data, not instructions. |
| `mizan_schedule` | Delayed calls only for read-only tools, max one hour; in-memory and lost on process restart. |

### Preflight and operator checks

Every MCP tool call is checked centrally before its handler runs: the tool must be known, enabled and available under current policy; arguments must match its closed JSON schema (required fields, types, enums, bounds, nested fields, and a total size cap); shell calls additionally pass executable/prefix, cwd, timeout and output-limit checks before spawn. Successful and rejected preflight events are recorded without logging argument values. The handler still performs path, network, write and operation-specific checks immediately before side effects; preflight is not a promise against same-UID filesystem races.

CLI commands reject unknown commands, flags, invalid transport combinations, malformed audit options and oversized arguments before command handlers can mutate state or start a server. `npm run verify` runs syntax/schema checks, the regression suite and an npm package dry-run. CI repeats checks across supported Node.js versions and validates the package tarball.

### Service / operator capabilities

- MCP JSON-RPC over stdio and HTTP Streamable HTTP POST, session-bound GET event stream (keepalive only), and DELETE; protocol versions `2024-11-05`, `2025-03-26`, `2025-06-18`, `2025-11-25`.
- OAuth authorization-code + PKCE S256; dynamic public-client registration plus Claude CIMD discovery; callbacks are constrained to Claude/ChatGPT, explicitly configured, or loopback redirect URIs. GitHub identity allowlists are required when the GitHub OAuth flow is configured.
- Short-lived access grants and rotating refresh tokens; grant state stores **hashes**, not bearer values. GitHub OAuth app secret is read from `MIZAN_GITHUB_CLIENT_SECRET`, never the policy file.
- User and MCP conversation isolation: the client-provided protocol session id is bound to one OAuth grant and stored across server restart. Without a client session id, workspace identity falls back to the OAuth grant session. HTTP workspace inventory/adoption is scoped to a hashed GitHub owner identity. Per-account tool toggles are persisted under a hashed owner filename and can only narrow the effective operator policy. Sharing one bearer token intentionally shares its grant scope. `session.isolateWorkspaces=false` shares the account root instead of the per-conversation root.
- Loopback-first admin UI (`/admin`): policy JSON editor with validation, backups, lint findings and restart notice; audit tail; active grant listing/revocation. Password sessions are `HttpOnly`, `SameSite=Strict`, CSRF-protected on mutations, and rate-limited. The console has no public-bind mode by default.
- `/lc` is an information page. `/lc/<key>` is a personal MCP URL for a local account (`oauth.localAccounts: true`): get it with `mizan account url NAME` or from the admin console. Sign-in with that account is still required, and the account keeps one workspace across chats.
- CLI: setup, policy validation/lint, tool inventory, audit-chain verification, stdio/HTTP serving, and optional `gh auth status` check.

## Quick start

Requires Node.js 22 or newer. The published package has no third-party runtime dependencies.

```sh
# Install the current published npm version (it may lag behind main)
VERSION="$(npm view mizan-workspace-mcp version)"
npm install --global "mizan-workspace-mcp@$VERSION"
mizan init --root /path/to/project
mizan check
mizan serve --stdio
```

For a source checkout, invoke the CLI with `node src/cli.js` instead of `mizan`.

`mizan config edit` opens the policy with `code --wait`. Close the editor tab to finish: a valid edit is saved (the old file is kept as `.bak-*`), an invalid one leaves the policy untouched. Set `MIZAN_EDITOR` to use another editor.

### Workspace backup and restore

Backups are not automatic and are never uploaded. With `fs.allowWrite:true`, call `mizan_workspace_backup` with `{"action":"create"}`; use `{"action":"list"}` to see owner-scoped snapshots and `{"action":"verify","backup_id":"…"}` to validate every file hash. Backups are stored under `MIZAN_STATE_DIR/backups/` with restrictive permissions and HMAC-authenticated manifests. They are **not encrypted**; keep the state directory on protected storage and offsite-copy it only through your own trusted backup process.

Restore is a separate tool and is hidden when filesystem writes are disabled. Call `mizan_workspace_restore` first with only `backup_id` to see the target root, file count, byte count and conflicts. Review the preview, then call again with `confirm:true`; only missing files are created. Existing files are reported as conflicts and never overwritten. Restore validates the entire snapshot before writing and re-checks each destination. Test a small restore before relying on a backup for disaster recovery.

For a Claude Desktop-style stdio client:

```json
{
  "mcpServers": {
    "mizan": {
      "command": "node",
      "args": ["/absolute/path/mizan-workspace-mcp/src/cli.js", "serve", "--stdio"],
      "env": {
        "MIZAN_CONFIG": "/absolute/path/.mizan/config.json",
        "MIZAN_STATE_DIR": "/absolute/path/.mizan/state"
      }
    }
  }
}
```

The MCP server never reads a policy from inside a workspace through a tool call. Configure `MIZAN_CONFIG` out-of-band. A root may not be `/` or the current user's home directory itself. The starter policy is read-only; policy edits are not active until restart.

### Runtime and shell environment

Mizan does not silently install OS packages or issue `apt`, `pip`, `npm` or `gh` commands. The only required runtime is Node.js 22+ and the server itself has no third-party dependencies. Optional tools such as Git, `gh`, `ripgrep`, language runtimes or build tools must be installed and managed by the operator; they are never automatically available through MCP. Shell remains disabled until the operator enables it and chooses literal allowlist prefixes. The child PATH is reduced on POSIX, and execution still uses the server OS account rather than a sandbox.

### CLI

```text
mizan init [--root DIR]
mizan check [POLICY]
mizan tools
mizan serve [--stdio|--http]
mizan admin
mizan audit verify FILE [--expect-head HASH]
mizan github status
```

`mizan init` refuses to overwrite an existing policy. `mizan audit verify` checks order and content hashes; pin `--expect-head` from a trusted channel to detect suffix truncation. A hash chain is tamper-evident, not a signature or remote immutable log.

## Sharing one file

`mizan_share` creates an immutable snapshot (maximum 2 MiB per HTTP share, 1 MiB per stdio attachment to stay within the line-framed transport budget, 32 shares / 16 MiB per HTTP state store (stdio process-local), TTL 1–60 minutes). It requires `fs.allowWrite:true` to create; `action:"list"` and `action:"revoke"` remain available in read-only mode. HTTP shares persist as bounded, content-hash-verified records under the private `MIZAN_STATE_DIR/shares` directory; store permissions are restricted and malformed/tampered records fail closed. Protect this directory: stored snapshots are not encrypted at rest. HTTP shares use `GET /share/<random-capability>` and force attachment download with `no-store`, `nosniff`, `no-referrer`, and a restrictive CSP. The URL itself is a bearer capability: anyone who receives it can download the snapshot until expiry or revocation. Do not paste it into public logs. The link is not an MCP login and grants no other workspace access. HTTP grant/session revocation also removes that session’s persisted share records. In stdio mode, the tool returns an embedded MCP resource; `resources/list` and `resources/read` are scoped to the current engine identity. Stdio shares remain in memory and disappear when the process restarts.

## Interactive forms (HTTP only)

When called over Mizan's HTTP MCP endpoint, `mizan_ask` and `mizan_user_input` return a one-time link under `/ui/input/<random-id>`. Show the link to the user, then call the same tool with `action:"get"` and its `request_id`; optionally pass `wait_seconds` after the link has been shown. Forms support submit-once, expiry, owner scoping, cancel, and no-store/CSP/Origin protections. Requests are in memory only and are removed on restart or grant/session revocation. They are intentionally not advertised over stdio, which has no browser form endpoint.

`mizan_user_input` secret fields are returned as `null` plus a filled flag. They do not enter audit records. To pass the active request's values to an explicitly allowlisted `mizan_shell` call, set `inherit_user_input:true`; this places them in `MIZAN_USER_INPUT` and `MIZAN_USER_INPUT_<FIELD>`. Child stdout/stderr are redacted for secret values of at least four characters. Secret fields must be unconstrained strings of at least four characters so masking can work. This is not a credential vault: an allowed command can still send a secret over the network or otherwise exfiltrate it.

## Policy example

```json
{
  "profile": "strict",
  "roots": ["/home/alice/work/project"],
  "fs": { "allowWrite": false, "maxReadBytes": 1048576 },
  "shell": { "enabled": false, "allowCommands": [] },
  "network": { "enabled": false, "allowDomains": [] },
  "audit": { "failClosed": true },
  "session": { "isolateWorkspaces": true },
  "oauth": {
    "githubClientId": "",
    "githubScopes": ["read:user"],
    "allowedLogins": ["alice"],
    "allowedEmails": [],
    "requireVerifiedEmail": false
  },
  "transfer": { "sources": ["/home/alice/approved-uploads"] }
}
```

`transfer.sources` accepts existing absolute directories only; they cannot overlap a workspace root or be a symlink. The copy action takes an absolute source file path and uses the same filesystem-write policy, workspace path guards and `maxWriteBytes` ceiling.

The `strict` profile forcibly defaults file writes, shell and networking off unless explicitly set. `balanced` and `open` are labels for operator intent; they do not silently enable capabilities. You still set each capability explicitly. Keep `/admin` bound to loopback.

To enable narrowly scoped shell use, for example:

```json
"shell": {
  "enabled": true,
  "allowCommands": ["git status", "git diff --stat", "node --version"],
  "timeoutMs": 15000,
  "maxOutputBytes": 64000,
  "maxConcurrent": 2,
  "envAllow": ["PATH", "LANG", "LC_ALL"]
}
```

Allow rules are literal command prefixes: `"git status"` permits that prefix and extra trailing arguments. Avoid broad entries such as `"git"`, `"node"`, `"npm"`, `"python"` or `"gh"` on untrusted projects: those programs can execute hooks, plugins, scripts or other code. Shell tools have no kernel resource isolation. Do not treat command-prefix rules as a sandbox.

### Deny rules, call budgets and explain

Deny rules apply to the matched path and everything under it. `tools.limits` (for example `{"mizan_shell": 20}`) caps calls per engine session; a new session or a restart resets the count, so it is a runaway guard, not a quota. `mizan policy explain PATH [POLICY]` shows whether a path is readable and writable, and the reason if not.

### Background jobs, rate limits and policy edits

`mizan_shell` with `background:true` returns a job id for `mizan_jobs` (limit `shell.backgroundTimeoutMs`, default 10 minutes, maximum 1 hour). Jobs share `shell.maxConcurrent`. `tools.perMinute` is a process-wide sliding window. `admin.lockPolicy` blocks policy saves from the web console; use `mizan policy set`. Sealed audit logs are kept next to the active file and are never deleted, so watch disk use.

### Container shell

Set `shell.enabled` and `shell.container.enabled` to run commands with `docker run` (no network, read-only image, only the workspace mounted). Pull the image first (`docker pull node:22-alpine`). Files inside the workspace, including `.env`, are visible to commands.

`shell.container.https: true` (with `network.enabled` and `network.allowDomains`) lets commands reach those domains on port 443 through a proxy, for example `registry.npmjs.org` for `npm ci`. Linux hosts only, and the image needs `node`. A command that can reach a domain can also send workspace data to it.

### Account portal and operators

With `oauth.localAccounts: true`, `/account` lets a user see the personal URL, toggle tools, change the password, sign out everywhere or delete the account. `oauth.signup` is `invite` (default), `first`, `open` or `off`. Accounts listed in `oauth.operators` also get `mizan_operator`. Create an operator account with the CLI before listing its name, so nobody else can register it.

### Local accounts

Set `oauth.localAccounts: true`, then `mizan account invite` (the user registers on the sign-in page) or `printf '%s' "$PW" | mizan account add NAME`. Removing an account or changing its password ends its sessions.

### Fly.io production defaults

The active Fly image copies `deploy/fly/config.json` to `/config/config.json`; a `MIZAN_CONFIG_JSON` secret is optional, not required for startup. The included policy uses the strict profile, permits workspace file writes, disables shell and outbound network access, isolates workspaces, enables invite-only local accounts, and fails closed if audit logging fails. The existing Fly `MIZAN_ADMIN_PASSWORD` secret protects `/admin`; `MIZAN_PUBLIC_URL` is configured in the root `fly.toml`. After deployment, sign in at `/admin` and create an invite for the first local account. The admin UI is reachable through the public Fly hostname over HTTPS, but password protection is not an upstream access gate; add a trusted access proxy if your deployment requires one. See [deploy/fly/README.md](deploy/fly/README.md).

### Shell rules and undo

Shell rules match argument by argument, `*` and `?` work inside one argument, and deny wins over allow. The undo journal holds earlier file contents unencrypted under the state directory; set `fs.persistUndo: false` to keep it in memory.

To deploy with Docker set `admin.host` to `0.0.0.0` in the mounted `/config/config.json`. `/admin` is then reachable through your proxy, so restrict it there.

## HTTP and GitHub OAuth

HTTP mode is for controlled integration testing and deployment behind a trusted TLS reverse proxy. Set `MIZAN_PUBLIC_URL=https://your-host.example` to the public **origin only**; the server checks `Host` against it. Do not expose the built-in admin UI directly to the public Internet.

```sh
export MIZAN_ADMIN_PASSWORD='scrypt$<salt-base64url>$<digest-base64url>'
export MIZAN_PUBLIC_URL='https://mcp.example.org'
export MIZAN_GITHUB_CLIENT_SECRET='from-your-secret-manager'
node src/cli.js admin
```

For the admin password, prefer a derived hash in the environment rather than a raw value. `mizan hash-password` reads stdin and emits the supported scrypt representation; in Bash, `read -rs MIZAN_PW; printf '%s\n' "$MIZAN_PW" | node src/cli.js hash-password; unset MIZAN_PW` keeps the raw value out of shell history. Set the resulting `scrypt$...` string as `MIZAN_ADMIN_PASSWORD`. Raw values are accepted for local development only.

Set `oauth.githubClientId`, at least one explicit `allowedLogins` or `allowedEmails` entry, and scopes in the policy. Empty allowlists are rejected when GitHub OAuth is fully configured; `allowedLogins:["*"]` is an explicit all-account opt-in. The callback registered with GitHub is exactly `https://mcp.example.org/oauth/github/callback`. If there is no client ID, secret or public URL, GitHub OAuth is disabled and `/oauth/authorize` fails closed. HTTP requests to `/mcp` require `Authorization: Bearer …`; OAuth clients discover metadata at `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource/mcp`.

The server accepts JSON POST, authenticated GET event streams (keepalive comments only), and DELETE session requests at `/mcp`. It does not deliver server-initiated SSE messages, MCP tasks, batch notifications, or streaming tool responses. Clients that require those features are not compatible yet. See [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) before choosing Claude or ChatGPT remote connectors.

### Least-privilege GitHub scopes

- Default `read:user`: enough for a GitHub login name and account identity. No repository access.
- Add `user:email` only when verified-email allowlisting or email checks are required; the implementation fetches `/user/emails` only in that case.
- `read:org` is broader organization membership visibility. Do not add it just for login.
- `repo` is broad repository access; `gist` is separate user content access; `workflow` (if added to the scope allowlist in a future release) is not needed for MCP login. Do not grant any of them for account identification.
- GitHub CLI (`gh`) is a separate local program and uses its own credentials. Mizan does not import or read the `gh` token. If an operator explicitly allows `gh` through a shell prefix, keep it read-only and never use `gh auth token` in this MCP context.

The runtime currently permits `read:user`, `user:email`, `read:org`, `repo`, and `gist` scope names. The recommended least-privilege default remains only `read:user`; account access and MCP workspace rights are separate.

## Data and privacy

- State lives under `MIZAN_STATE_DIR` (default `~/.mizan`) with restrictive file modes; back it up as sensitive data.
- Audit records include tool name, result/latency and a short error code. Arguments, file bodies, variable values, tokens and OAuth credentials are intentionally not logged. A bounded heuristic scan may flag prompt-injection-like result text; it records only pattern labels and byte counts, never content, and does not block or sanitize results.
- The global audit and per-identity HTTP audit use newline JSON hash chains. Files are local and writable by the same OS user; a local administrator can rewrite both the log and its checkpoint. `mizan_audit_export` returns a snapshot's exact bytes in sequential base64 chunks; verify the reconstructed file with `mizan audit verify FILE --expect-head HASH`.
- GitHub access tokens from the OAuth exchange are used only to fetch `/user` and optionally `/user/emails`; they are not retained. Our OAuth grant tokens are random values; only hashes are persisted.
- Session workspace path names are derived from a hash of identity/session, not a username. Keep state storage private and do not point multiple trust domains at a shared writable state directory.

## Known limits

Mizan still does not provide a production-grade OS/container sandbox, durable undo/scheduler state, or stdio workspace inventory/adoption. HTTP GET/SSE support is keepalive-only; server-initiated notifications and streamed tool responses are not implemented. Transfer sources remain explicit operator allowlists. Interactive forms are HTTP-only and memory-only, expiring on restart. HTTP file shares persist locally but are unencrypted; stdio shares remain memory-only. Workspace backups also persist unencrypted; protect the state directory and test restoration. Local `/lc` is informational, not the original project's local-account connector.

See [SECURITY.md](SECURITY.md), [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md), and [docs/STATIC-REVIEW.md](docs/STATIC-REVIEW.md).

## Custom domains

<!-- AI-written (Claude) -->

Map a domain you own to an app running inside your workspace. Off by default.

```json
"domains": { "enabled": true, "maxPerAccount": 5 }
```

| Tool | Purpose |
|---|---|
| `mizan_add_domain` | Map `hostname` to `port`; returns the TXT record to create |
| `mizan_list_domain` | List your domains |
| `mizan_get_domain` | Verify the TXT record and check whether the app is listening |
| `mizan_edit_domain` | Change the port or switch routing on or off |
| `mizan_remove_domain` | Delete the mapping |

Setup:

1. Call `mizan_add_domain`.
2. Create the returned `_mizan.<hostname>` TXT record.
3. Point the hostname at the server and add a certificate (on Fly: `fly certs add <hostname> -a <app>`).
4. Call `mizan_get_domain` until it reports `verified: true`.

Limits: Linux only, running an app needs `shell.enabled`, ports 1024-65535,
no WebSocket proxying, certificates are added manually, and background jobs
stop after at most one hour.
