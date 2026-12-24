# Security

Report a problem through [GitHub issues](https://github.com/tickwarden/mizan-workspace-mcp/issues). Do not include passwords, tokens or private files.

There has been no independent security review.

## Who can do what

- **Anyone with the address** can see the sign-in page, `/healthz` and the OAuth metadata, and nothing else.
- **Anyone signed in** can use every tool the policy allows. The policy of the first `mizan serve --http` allows reading, writing, every command and every public HTTPS host. Give the password only to people and clients you would let use your terminal.
- **Anyone with a personal `/lc/` address** is signed in as that account, without a password. Before 0.11.0 the address only named the account. Replace it on `/account` if other people may have seen an old one, or set `oauth.connectorSignIn` to `false`.
- **The model itself** may follow instructions hidden in a file or web page. `guard.mode: external` limits what it can do after reading a page.
- **Anyone with a `mizan_share` link** can download that one file until it expires.

## The shell

File tools stay inside `roots`, refuse symlinks and hide common secret files such as `.env` and SSH keys. **None of this binds the shell**: a command can read whatever its operating-system user can.

With a narrow `shell.allowCommands`, session variables that can start another program, such as `GIT_EXTERNAL_DIFF` or `PAGER`, are refused. That list cannot be complete, and many programs can start others by themselves. A short allow list prevents accidents, not a determined attacker.

On Linux with [bubblewrap](https://github.com/containers/bubblewrap), commands run in a sandbox:

- They cannot see Mizan's state folder (accounts, tokens, backups, other accounts' workspaces) or the server's environment, and cannot signal its processes.
- On a server with separate workspaces, each account also gets its own home folder and `/tmp`.
- They can still see the rest of the disk, use the network, and reach services on the same computer. On a personal computer that includes your home folder.

Without bubblewrap there is no such separation; the server says so at the start, and `mizan doctor` and `mizan_status` show it. `shell.sandbox: require` turns the shell off in that case. For the strongest separation use `shell.container.enabled` (Docker). There are no CPU or memory limits outside the container mode.

## The public address

`serve --http` listens on this computer only. With `--tunnel` it is also reachable through a Cloudflare tunnel. Cloudflare ends the HTTPS connection and can therefore see the traffic. The same is true for every other proxy in front of Mizan. Requests with a different `Host` are refused; with `--tunnel` the local address works as well.

On a server that listens on `0.0.0.0`, such as the Fly.io setup, `/admin` is public and protected only by `MIZAN_ADMIN_PASSWORD`. Without that variable `/admin` does not exist.

Passwords are stored as scrypt hashes, access tokens as SHA-256 hashes. The key of a personal address is stored as it is, because `/account` shows it. It has 192 random bits. It can end up in the history of a browser, and a proxy in front of Mizan can log it. Repeated wrong passwords lock the account for a while. Removing an account or changing its password ends its sessions. Changing the password also replaces the personal address, and replacing that ends the sign-ins made with it. A refresh token or authorization code that is used again later ends the sign-in it belongs to.

## Network tools

`mizan_fetch` and related tools use HTTPS only, refuse private and reserved addresses, check every redirect again, connect only to the address they checked, and refuse IPv6. This does not cover the shell.

## Known limits

- State, backups, undo data and shares are not encrypted. Folder permissions are the only protection.
- Backups contain hidden files, `.env` included. Their signature detects damage and changes, but not by someone who can read the signing key next to them.
- The audit log is a hash chain in a local file. Whoever controls the server can rewrite it. Keep checkpoints elsewhere if that matters. The separate log of a sign-in is deleted a week after the sign-in ended; the main log is never deleted.
- The scan for secrets in written files knows only a few common formats.
- A hostile process of the same user can win a race between a path check and the file access that follows.
- Use one HTTP server per state folder.
