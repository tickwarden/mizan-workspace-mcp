# MCP client and OAuth compatibility notes

## Endpoint rule: `/mcp` is the protocol URL; `/lc` is not

For Claude or ChatGPT remote connectors, the configured server URL is the MCP transport endpoint, normally `https://host.example/mcp`. The server's `/lc` is a small informational landing page in this project. In the inspected `hardtools` source, `/lc` participates in a local-account/connector path and is not interchangeable with every MCP endpoint. Do not append `/lc` to a connector URL unless the server's own documentation explicitly says to.

A local connector is different from a remote connector. Local stdio clients spawn Node and exchange JSON-RPC over stdin/stdout; their authentication and browser callback constraints differ from hosted web clients.

## OAuth surface

Mizan advertises OAuth authorization-server metadata and protected-resource metadata, dynamic public-client registration (DCR), Claude client-ID metadata documents (CIMD), authorization-code flow, and PKCE S256. Claude CIMD is fetched only from HTTPS metadata URLs on the Claude-owned `claude.ai`/`claude.com` hosts; redirects are refused, metadata is size/time bounded and cached, and every redirect URI is checked against the same exact callback allowlist. The MCP endpoint expects `Authorization: Bearer` and returns a resource-metadata challenge when unauthorized. Redirect URIs are validated against built-in client callback forms, loopback callbacks, or exact operator-configured entries.

| Client family | Common callback family | Expected configuration | Caveat |
|---|---|---|---|
| Claude web connector | `https://claude.ai/api/mcp/auth_callback`; `claude.com` is also recognized | Use public `.../mcp`; leave client secret blank; OAuth is discovered automatically | Live OAuth and UI labels are not verified for this build. |
| ChatGPT custom connector | `https://chatgpt.com/connector/oauth/{callback_id}`; fixed `connector_platform_oauth_redirect` is also accepted | Enable Developer mode if the workspace/account requires it; use public `.../mcp`; public OAuth client/PKCE | Callback format and connector registration vary by ChatGPT version and account. No OpenAI challenge-specific route is implemented. |
| Claude Code/Desktop stdio | No remote OAuth callback required | Spawn `node src/cli.js serve --stdio` and set policy/state env | Local process inherits OS user authority; treat as local trusted software. |
| CLI HTTP client | Usually can set Authorization header | Send a bearer grant and `MCP-Protocol-Version`; optionally keep `Mcp-Session-Id` | Mizan does not issue a static shared bearer token through the CLI. |

Callback routing is app/client-specific. Do not assume the two ChatGPT callback URI patterns are equivalent, and do not assume Claude's callback is interchangeable with a local loopback URI. Register only the callback actually supplied by the client. The callback allowlist should remain exact and the public URL must be a trusted HTTPS origin.

## MCP transport compatibility

The server negotiates these protocol version strings: `2024-11-05`, `2025-03-26`, `2025-06-18`, `2025-11-25`. It implements initialize, ping, tools/list, tools/call, empty resources/prompts lists, and stdio line framing. HTTP supports JSON POST, authenticated session-bound GET event streams (keepalive only), and DELETE session termination. Every tool call is centrally schema- and policy-preflighted before execution; the CLI rejects malformed command/flag combinations before handlers run.

Not implemented: server-initiated MCP notifications/events, SSE-delivered tool responses or streaming chunks, MCP tasks, elicitation, roots/list or sampling. Clients with mandatory expectations around those surfaces require additional adapters and real client tests. This is intentionally stated rather than approximated as support.

The app has no CORS wildcard. A browser-based connector should call its server endpoint rather than requiring arbitrary browser JavaScript access. This has not been tested on live Claude or ChatGPT web clients.

## `/lc` and local account differences seen in the source review

The inspected `hardtools` project has local account/login code and `/lc` connector authorization branches in `src/oauth.ts`, alongside GitHub login and direct bearer-token fallback. Its tests include `/lc` account/workspace routing. That route's exact behavior is application logic, not an MCP standard. Mizan currently implements no local username/password account provider; its `/lc` page only explains where the actual `/mcp` URL is. GitHub OAuth is the only built-in remote identity provider so far.

The original project distinguishes Claude/ChatGPT web OAuth callbacks from local stdio and local connector paths. Its ChatGPT notes say ChatGPT's callback includes a per-connector callback ID and that its live connector flow was not yet verified in the inspected docs. Its Claude notes list `claude.ai` and `claude.com` callback routes, similarly reporting no live UI verification. Both statements should be rechecked against current client documentation before deployment; this document is an implementation matrix, not a guarantee that hosted clients still behave this way.

## Scope configuration

Mizan defaults to GitHub `read:user` only. `user:email` is needed only if verified-email allowlisting is enabled. `read:org`, `repo` and `gist` are broader, optional scopes; do not request them merely to establish account identity. GitHub CLI `gh` authentication is distinct from OAuth identity: Mizan does not import the `gh` token. If a local operator makes `gh` available to shell, explicitly allow a narrow prefix such as `gh auth status` and never `gh auth token`.

The original repo's inspected OAuth code requests `read:user user:email`. Its GitHub Actions dispatch config accepts login/email allowlists but warns and sets allow-any when both are empty with a client ID. Thus the deploy workflow permits a broader access posture than a fail-closed allowlist. Mizan intentionally does not default to any-account access.

## Integration test checklist before considering a release

- Register each connector dynamically and confirm it preserves the exact callback URI through authorize and token exchange.
- Confirm PKCE S256, state, one-use code, refresh-token rotation and logout/revocation behavior.
- Confirm failed GitHub allowlist/email checks do not issue a code or grant.
- Confirm each new client conversation gets an MCP session id and separate workspace; confirm token refresh continues that session.
- Confirm a request with a session ID and a different account/token is rejected.
- Test proxies with externally visible HTTPS, `Host`, no permissive CORS, body size limits and no token in query strings.
- Test each real client after a protocol/API update; don't infer web behavior from stdio tests.
