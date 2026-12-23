# Fly.io production configuration

The active production deployment uses the repository-root `fly.toml`, `Dockerfile`, and `.github/workflows/deploy-fly.yml`. Deploy from the repository root with:

```bash
fly deploy --remote-only --config fly.toml
```

The production image includes this folder's `config.json` at `/config/config.json`. A `MIZAN_CONFIG_JSON` Fly secret is optional and overrides that built-in policy; it is not required for startup.

## Default security policy

- Strict profile; workspace file writes are enabled.
- Shell and outbound network access are disabled.
- Local accounts are enabled, with invite-only registration.
- Workspaces are isolated by account.
- Audit logging fails closed.
- The admin UI binds to the Fly service interface and requires the existing `MIZAN_ADMIN_PASSWORD` secret.
- Policy editing through the admin UI is locked; change the tracked configuration and redeploy instead.

The root `fly.toml` supplies `MIZAN_PUBLIC_URL` and mounts the persistent `mizan_data` volume. Keep `MIZAN_ADMIN_PASSWORD` in Fly secrets; never commit it or paste it into chat.

## First account

After the service is healthy, open `https://YOUR-APP.fly.dev/admin`, sign in with the Fly `MIZAN_ADMIN_PASSWORD`, and create an invite for the first local account. Then use the local sign-in flow to connect an MCP client. Registration stays invite-only.

## Legacy files

`deploy/fly/Dockerfile`, `deploy/fly/entrypoint.sh`, and `deploy/fly/fly.toml` are retained as historical examples. They are not used by the active production workflow.
