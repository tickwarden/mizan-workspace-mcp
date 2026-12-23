# Fly.io production configuration

The active production deployment uses the repository-root `fly.toml`, `Dockerfile`, and `.github/workflows/deploy-fly.yml`. Deploy from the repository root with:

```bash
fly deploy --remote-only --config fly.toml
```

The production image includes this folder's `config.json` at `/config/config.json`. A `MIZAN_CONFIG_JSON` Fly secret is optional and overrides that built-in policy; it is not required for startup.

## Included policy

- Open profile: file writes, all shell commands and all public HTTPS hosts are allowed.
- Shell commands run as the server user and can read the whole volume, including other accounts' files. Invite only people you trust.
- Local accounts are enabled, with invite-only registration.
- Workspaces are isolated by account.
- Audit logging fails closed.
- The admin UI binds to the Fly service interface and requires the existing `MIZAN_ADMIN_PASSWORD` secret.
- Policy edits in the admin UI last until the next restart, because the file is part of the image. Change `config.json` and redeploy to keep them.
- The injection guard is off. `guard.mode: external` locks writes for the rest of a conversation once it fetches a page.

The root `fly.toml` supplies `MIZAN_PUBLIC_URL` and mounts the persistent `mizan_data` volume at `/state`. The server keeps its data in `/state/state`; changing `MIZAN_STATE_DIR` hides existing accounts and files. The startup log prints the directory with its account and grant counts. Keep `MIZAN_ADMIN_PASSWORD` in Fly secrets; never commit it or paste it into chat.

## Free trial limit

Without a payment card on the Fly organization, Fly stops every machine after five minutes, whatever `fly.toml` says. The next request starts it again in a few seconds. Accounts, tokens, files and sign-ins in progress survive; background jobs, schedules, session variables and open forms do not.

## First account

After the service is healthy, open `https://YOUR-APP.fly.dev/admin`, sign in with the Fly `MIZAN_ADMIN_PASSWORD`, and create an invite for the first local account. Then use the local sign-in flow to connect an MCP client. Registration stays invite-only.

## Legacy files

`deploy/fly/Dockerfile`, `deploy/fly/entrypoint.sh`, and `deploy/fly/fly.toml` are retained as historical examples. They are not used by the active production workflow.
