# Claude remote connector OAuth setup

Mizan supports Claude's public OAuth client through both Dynamic Client Registration and Client ID Metadata Documents (CIMD). CIMD metadata lookup is deliberately restricted to Claude-owned HTTPS hosts; the callback still passes Mizan's exact redirect allowlist, PKCE S256, GitHub account allowlist, and per-grant/session workspace isolation.

## Required server configuration

1. Run Mizan behind a stable, publicly reachable HTTPS origin and set `MIZAN_PUBLIC_URL` to that exact origin (scheme + host + optional port only; no path, query, or fragment). For a tunnel, use the tunnel's public hostname, not localhost.
2. Configure the policy with a GitHub OAuth App client ID, a narrow GitHub scope (normally `read:user`), and an explicit `allowedLogins` and/or `allowedEmails` list. Keep `allowedLogins: ["*"]` only if intentionally allowing every GitHub account.
3. Store the GitHub OAuth App client secret in `MIZAN_GITHUB_CLIENT_SECRET` in the deployment's secret store. Do not commit or paste it in chat.
4. Set the GitHub OAuth App **Authorization callback URL** to `https://<your-public-origin>/oauth/github/callback` (the origin must match `MIZAN_PUBLIC_URL`).
5. In Claude, add the remote MCP endpoint as `https://<your-public-origin>/mcp`. Do not add `/lc` and do not put access tokens in a URL.

Claude's resource discovery challenge points to `/.well-known/oauth-protected-resource/mcp`; that document names the server as its authorization-server issuer. The issuer publishes `client_id_metadata_document_supported: true`, `token_endpoint_auth_methods_supported: ["none"]`, DCR, authorization-code and refresh-token grants, and PKCE S256.

## Operational limits and verification

- The Claude CIMD document is retrieved through a DNS-pinned HTTPS fetch with a 5-second timeout, a 64 KiB limit, and redirects refused. Validated metadata is cached for up to one hour.
- Only Claude's published callback URI is accepted by default. Other callbacks require an exact operator-configured redirect URI.
- Sign-in is allowed only for configured GitHub accounts; an empty allowlist does not silently become open access.
- Each OAuth grant and MCP session is isolated by default. A different grant or session—even for the same GitHub login—gets a separate workspace.
- Unit/integration tests validate discovery metadata, CIMD checks, DCR, PKCE, callback handling, account allowlisting, and isolation. A live Claude-through-tunnel flow has not been performed; confirm the public host, reverse-proxy forwarding, GitHub callback, and account allowlist in the actual deployment.

See `docs/COMPATIBILITY.md` for other client caveats and `docs/FEATURE-PARITY.md` for remaining full feature-port work.
