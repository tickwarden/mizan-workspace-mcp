# Mizan Workspace MCP

Mizan gives Claude, ChatGPT and other MCP clients a folder on your computer or server: read and edit files, run commands, fetch web pages, save backups. It is one Node.js program without dependencies.

## Start

You need Node.js 22 or newer. Open a terminal in the folder you want to share:

```sh
npx mizan-workspace-mcp serve --http --tunnel
```

The first start creates everything and prints what to use:

```text
  Address   https://four-random-words-here.trycloudflare.com/mcp
  Username  owner
  Password  xxxxx-xxxxx-xxxxx-xxxxx
  Or        https://four-random-words-here.trycloudflare.com/lc/…   (signs in without a password)
  Folder    /home/you/project
  Access    read, write, shell, internet
```

- **Claude:** Settings → Connectors → Add custom connector → paste the address → sign in.
- **ChatGPT:** turn on Developer mode, create a connector with the address, choose OAuth, sign in.

The second address signs in by itself; see [The personal address](#the-personal-address).

Cloudflare needs a moment to publish a new address, usually less than a minute. Mizan prints it once it works. If it then does not load in your browser, the DNS server of your network blocks `trycloudflare.com`; set the DNS server to `1.1.1.1`, or use [a permanent address](#a-permanent-address).

What the first start does:

- It writes the policy `~/.mizan/config.json` for the current folder. In your home folder it creates and uses `~/mizan` instead.
- It creates the account `owner`. Only a hash of the password is saved. For a new one: `mizan account reset owner`.
- Because of `--tunnel` it opens a free Cloudflare quick tunnel. `cloudflared` is used if installed, else downloaded once and checked against a fixed checksum. No Cloudflare account is needed.

**Whoever has the password or the second address can run commands on this computer as you.** To allow less, see [Settings](#settings). Without `--tunnel`, only programs on this computer can reach the server.

To get the `mizan` command itself, run `npm install --global mizan-workspace-mcp`.

### A permanent address

The free address changes when Mizan restarts, and the connector then has to be added again. Cloudflare gives no uptime promise for it. For a fixed address:

- **Your own domain.** Point any HTTPS reverse proxy, or a [named Cloudflare tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/), at `http://127.0.0.1:8787` and pass the `Host` header through. Then start with:

  ```sh
  MIZAN_PUBLIC_URL=https://mcp.example.com mizan serve --http
  ```
- **GitHub Actions behind a relay.** [deploy/actions/README.md](deploy/actions/README.md) keeps one address while the runner changes. A run ends after a few hours.

### The personal address

Every account has an address of its own that ends in `/lc/` and a random key. Add it to Claude or ChatGPT instead of `/mcp`, and connecting needs no username and password.

- **Whoever has this address is signed in.** Treat it like a password: do not post it, and do not leave it in screenshots.
- You find it on `/account`, in `/admin`, or with `mizan account url NAME`.
- "Replace URL" on `/account`, or `mizan account rotate-url NAME`, makes a new one and ends every sign-in made with the old one. A new password does the same.
- To ask for the password again, set `oauth.connectorSignIn` to `false`.

### Without a network: stdio

Claude Desktop, Claude Code and similar clients can start Mizan themselves:

```json
{
  "mcpServers": {
    "mizan": {
      "command": "npx",
      "args": ["-y", "mizan-workspace-mcp", "serve"],
      "env": { "MIZAN_ROOTS": "/path/to/project" }
    }
  }
}
```

With only `MIZAN_ROOTS`, Mizan is read-only. Set `MIZAN_CONFIG` to a policy file to allow more.

## Tools

| Tools | What they do |
|---|---|
| `mizan_list` `mizan_read` `mizan_glob` `mizan_search` | Look at files. Search respects `.gitignore` unless told otherwise. |
| `mizan_write` `mizan_edit` `mizan_mkdir` `mizan_move` | Change files. Replacing a file needs the hash of the version that was read. |
| `mizan_transfer_file` | Copy a file into the workspace from a folder outside it. Offered once `transfer.sources` names such a folder. |
| `mizan_undo` `mizan_trash` `mizan_trash_list` `mizan_restore` `mizan_empty_trash` | Take changes back. Undo survives a restart. |
| `mizan_workspace_backup` `mizan_workspace_restore` | Save the whole workspace and bring it back. |
| `mizan_shell` `mizan_jobs` | Run programs, also in the background. |
| `mizan_fetch` `mizan_fetch_html` `mizan_image_search` | Read public HTTPS pages; find images on Wikimedia Commons. |
| `mizan_share` | A download link for one file, for 1 to 60 minutes. |
| `mizan_ask` `mizan_user_input` | Ask the user in a one-time form, shown in the chat by clients with MCP Apps and in the browser otherwise. Secret answers never reach the model. |
| `mizan_add_var` `mizan_list_vars` `mizan_delete_var` | Variables for commands of this session. |
| `mizan_memory` `mizan_schedule` | Notes that last; a delayed read-only call. |
| `mizan_workspace` `mizan_new_environment` | Older workspaces and separate environments of an account: list, switch, delete. |
| `mizan_stop` | End the work: stops background commands and schedules, forgets variables and form answers, and asks the client to end the conversation. Files stay. |
| `mizan_status` `mizan_audit_export` | What is allowed; the signed-in account's own log. |

[TOOLS.md](TOOLS.md) has the options of every tool. Tools that the policy does not allow are not offered. On `/account`, each user can switch off more of them; that also saves tokens, because the client reads the list of tools in every conversation.

### Backups

`mizan_workspace_backup` with `action: create` saves file contents, modes, empty folders, symlinks and hidden files such as `.git` and `.env`. Unchanged contents are stored once.

- Skipped, and named in the result: dependency folders such as `node_modules` (add `include_dependencies: true`), files the policy blocks, and sockets or devices. The trash is never included.
- The newest 16 backups are kept, and pinned ones. One backup holds up to 512 MB and 50,000 entries.
- `mizan_workspace_restore` first shows what would change. With `confirm: true` it verifies every file, saves the versions it is about to replace in a new backup, then restores. Files that are not in the backup stay, unless `trash_extra` is set. `only_missing: true` replaces nothing.
- Backups are not automatic, not encrypted, and live in `~/.mizan/backups` on the same disk. Copy that folder elsewhere to survive a disk failure.

## Settings

The policy is `~/.mizan/config.json`. Change it with `mizan config edit` or, for one value, `mizan policy set shell.enabled false`; then restart. `mizan check` validates it and `mizan config show` prints every setting with its default.

| Setting | Meaning |
|---|---|
| `roots` | The folders that are shared. |
| `fs.allowWrite` | Allow changes. `fs.denyRead` and `fs.denyWrite` block paths and everything below them. |
| `shell.enabled`, `shell.allowCommands` | `["*"]` allows every command, `["git status"]` only commands that start like this. `shell.denyCommands` wins. |
| `shell.sandbox` | `auto` uses bubblewrap where it works, `require` turns the shell off without it, `off` never uses it. |
| `shell.container.enabled` | Run commands in Docker instead: only the workspace is visible, without network unless `shell.container.https` is on. |
| `transfer.sources` | Folders outside `roots` from which `mizan_transfer_file` may copy, as full paths: `mizan policy set transfer.sources '["/home/you/Downloads"]'`. They are never changed. |
| `network.enabled`, `network.allowDomains` | `["*"]` allows every public HTTPS host. |
| `oauth.localAccounts`, `oauth.signup` | Accounts with a password. Sign-up is by `invite`, for the `first` visitor, `open` or `off`. |
| `oauth.connectorSignIn` | `true` unless set: the [personal address](#the-personal-address) signs in without a password. |
| `session.isolateWorkspaces` | `true` gives every account its own empty workspace, `false` lets all accounts work in `roots`. |
| `admin.host`, `admin.port` | Where the server listens. `mizan serve --local` keeps it on this computer whatever is set here. |
| `guard.mode` | `external` locks changes for the rest of a conversation once it has read a web page. |
| `tools.disabled`, `tools.perMinute` | Switch tools off or limit them. |
| `tools.maxResultChars` | The most characters one result may have, 20,000 unless set. Longer ones are cut and say how to go on. |

`mizan init` writes a strict, read-only policy instead of the one from the first start.

### More users

```sh
mizan policy set session.isolateWorkspaces true
mizan account add alice        # asks for a password
mizan account invite           # or: a one-time code to register with
```

With `MIZAN_ADMIN_PASSWORD` set, `/admin` offers accounts, invites, the policy and the log in the browser. `mizan hash-password` turns a password into a hash that can be used there instead of the plain text.

### GitHub sign-in

Create a GitHub OAuth app with the callback `https://YOUR-HOST/oauth/github/callback`. Set `oauth.githubClientId` and `oauth.allowedLogins` in the policy, and `MIZAN_GITHUB_CLIENT_SECRET` and `MIZAN_PUBLIC_URL` in the environment. An empty allow list lets nobody in.

## Clients

- Sign-in is OAuth with PKCE, with dynamic client registration and client metadata documents. Allowed callbacks are those of Claude and ChatGPT, loopback addresses, and entries in `oauth.redirectUris`. Terminal programs can use the device flow at `/device`.
- MCP versions `2024-11-05`, `2025-03-26`, `2025-06-18` and `2025-11-25`, over stdio and streamable HTTP. The HTTP event stream only keeps the connection alive; the server sends no notifications on its own. Through a quick tunnel there is none, because Cloudflare holds such streams back. MCP tasks, sampling and elicitation are missing.

## Before you share a folder

Mizan has had no independent security review. The policy decides which tools are offered, but it is not a sandbox: a shell command can do whatever its operating-system user can, unless bubblewrap or the container mode limits it. Start narrow (`mizan init` writes a read-only policy), allow single commands rather than whole interpreters, and read [SECURITY.md](SECURITY.md).

## Data and privacy

- State lives in `~/.mizan` (or `MIZAN_STATE_DIR`). It holds accounts, grants, backups, undo data, shares and logs, mostly unencrypted. Protect it like a password store.
- Passwords are kept as scrypt hashes and access tokens as SHA-256 hashes. Keys of personal addresses are kept as they are.
- The audit log is a local hash chain. `mizan audit verify FILE --expect-head HASH` detects changes, but whoever controls the server can rewrite the whole chain.

## Running from source

Clone the repository and use `node src/cli.js` wherever this page says `mizan`. There are no dependencies to install. `npm run verify` runs the syntax and tool checks, the tests and a package check.

Run `mizan help` for all commands. See also [SECURITY.md](SECURITY.md) and [CHANGELOG.md](CHANGELOG.md).
