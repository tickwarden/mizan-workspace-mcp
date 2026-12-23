# Security model and review notes

## Security status

Mizan is an early engineering build, not an audited product. Tests are regression evidence for specific code paths, not proof of safety. The implementation does not claim zero defects, complete containment, or certification. Run only on data you can restore. Do not deploy before independent review and operational hardening.

## Intended threat model

Defenses target accidental or model-induced unsafe tool calls, untrusted workspace content, common filesystem path escapes, accidental overwrites/deletes, OAuth redirect abuse, cross-conversation workspace leakage, SSRF into common private IPv4 ranges, and unbounded output/time for selected operations.

Out of scope: compromised OS/account, kernel or runtime escape, malicious administrator, hostile same-UID process racing filesystem changes, arbitrary shell containment, and remote immutable audit storage.

## Implemented controls

- Policy is loaded from an operator-selected file, strict keys reject typos, roots are canonicalized, `/` and the home directory itself are forbidden, and policy edits happen only through the authenticated admin surface or out-of-band file edits.
- Filesystem calls check root containment, refuse symlink components, reject hard-linked read targets, suppress common sensitive paths, bound file sizes, use temporary files plus rename/link for writes, avoid overwrite by default, and support SHA-256 preconditions.
- Multi-file edit prepares content before commit and attempts rollback if a later file fails. This is not a filesystem transaction; concurrent outside writers and power failure may produce partial state.
- Trash renames entries into a per-root folder; it is not a secure erase. The index and file move are not a crash-atomic transaction.
- Regex search runs in a worker thread which is terminated on timeout. A pathological expression can consume worker resources up to its deadline.
- Shell requires explicit enablement and literal command-prefix allowlisting; subprocess execution never invokes a shell. The command still runs as the server OS user, can access more than the MCP filesystem roots, may invoke project scripts/hooks, and can print inherited or managed values. There is no namespace, seccomp, cgroup, CPU or memory sandbox.
- Network fetch is HTTPS-only and opt-in. It resolves and checks all DNS answers and pins the selected public IPv4 address for that request; redirects are revalidated. IPv6 is denied rather than partially filtered. This is not a full URL parser/IP canonicalization audit and should be retested on each supported Node/OS version.
- HTTP validates the configured `Host`, requires bearer grants at `/mcp`, uses PKCE S256, exact client redirect registration rules and SameSite/CSRF checks for admin mutations. The built-in admin server should bind only to loopback. The app itself does not terminate TLS.
- OAuth access and refresh bearer strings are random and not persisted; hashes are persisted. GitHub user identity is fetched from GitHub's fixed API hosts; GitHub access token is discarded after identity lookup. MCP session IDs are stored in local state so workspace roots can be resumed after restart; protect that state directory.
- Audit records form an append-only-by-convention local hash chain and can be verified offline. The process owner can alter the file, remove a suffix, or rewrite the chain unless a trusted checkpoint is held elsewhere. It is tamper-evident, not signed or remotely immutable.
- `mizan_share` snapshots one explicitly selected file with strict size and lifetime limits. Stdio returns an in-memory MCP resource. HTTP snapshots persist in `MIZAN_STATE_DIR/shares` as private, content-hash-verified records; the directory is restricted to the service account, but snapshot bytes are not encrypted at rest. HTTP serves only through an unguessable, time-limited capability path with forced attachment headers. The URL grants access to that one snapshot to anyone holding it; HTTP session revocation removes its persisted record, but copied downloads cannot be recalled. Stdio shares vanish on process restart.
- `mizan_ask`/`mizan_user_input` use one-time random form URLs, owner-scoped in-memory requests, HTML escaping, no-store headers, a restrictive CSP and Origin checking on form submission. Secret values are omitted from tool views and audit, are never persisted, and are injected into a child process only when `inherit_user_input:true`. Captured output is masked for secret strings of at least four characters. This reduces accidental disclosure; an allowed command can still exfiltrate an inherited value.
- Every MCP tool call passes a shared preflight gate before its handler: known/available tool check, closed JSON-schema validation including nested fields and bounded payload size, operator/user enablement, policy gating, and a separate shell allowlist/cwd/resource check before spawn. Rejected/successful preflights are audited without argument values. The operation handlers retain their own checks; schema validation is not a sandbox or a defense against same-UID TOCTOU races.
- CLI input is validated against an explicit command/flag grammar before `init`, server startup, audit verification, or the optional `gh auth status` command. CI validates tool-schema contracts, regression tests, supported Node versions and `npm pack --dry-run`.
- `mizan_workspace_backup` stores bounded persistent, account-hash-scoped snapshots under `MIZAN_STATE_DIR/backups`; manifests are HMAC-authenticated and file bytes are SHA-256 checked. Restore validates the entire manifest and content before planning, previews by default and uses no-clobber writes only after explicit confirmation. Symlinks, hard links, sensitive/denied paths and `.mizan-trash` are excluded. Backup payloads are **not encrypted**; local state directory permissions remain the confidentiality boundary. Path-based exclusions are not content-level DLP, so secrets embedded in ordinary files may be included. HMAC protects against accidental/tampered content only while the signing key remains protected; a compromised state owner can replace both.

## Risks requiring attention

1. **Filesystem TOCTOU:** path components can change after validation. The implementation uses `O_NOFOLLOW` when available and atomic replacement for some writes, but is not race-free against a hostile same-UID process.
2. **Shell is not a sandbox:** path/command prefix controls do not constrain what an allowed binary does. `git`, `npm`, `node`, language runtimes, package managers and `gh` may execute arbitrary code or expose data. Keep shell disabled for untrusted repos; otherwise use a disposable container/VM and separate OS user.
3. **Workspace isolation is app-level:** roots are hashed per identity/session, but files/state are still managed by the same OS process. Misconfigured shared state directories, weak host policy or a client that deliberately shares a bearer token can defeat expected tenant separation.
4. **MCP transport subset:** HTTP supports authenticated POST plus session-bound GET/SSE keepalive and DELETE termination. GET does not stream server-initiated MCP notifications or tool responses; MCP tasks are also absent. Clients requiring those features may fail to connect or lose capabilities.
5. **OAuth integration is not live-verified:** GitHub app registration, OAuth callback, refresh and each Claude/ChatGPT revision need end-to-end tests against actual clients. Client UI behavior can change independently of this project.
6. **Admin password:** set a long random secret in a secret manager/environment. A `scrypt$...` representation is accepted for a pre-hashed password; a raw environment value is compared with timing-safe equality but is still a secret in process environment. Login throttling is in memory and resets on restart.
7. **SSRF testing:** DNS rebinding, unusual IPv4 textual forms, IPv4-mapped IPv6, resolver behavior and proxy deployments need specialist adversarial testing. The current policy deliberately denies IPv6; that is a compatibility restriction, not proof every IPv4 corner case is covered.
8. **Audit failure windows:** the tool-call record is written before the operation, but a later result record can fail after a file operation has completed. A failing audit backend cannot roll back an already committed external side effect.
9. **Secret scan is heuristic:** only a handful of well-known token/private-key formats are blocked. It is not DLP and should not be trusted to identify every secret.
10. **Multi-process state writes:** state JSON is atomic per process but has no cross-process lock/CAS. Run one server process per state directory unless this is redesigned and tested.
11. **Resource exhaustion:** regex, file walks, shell and network operations are bounded, but there is no global request concurrency/admission controller or process-wide rate limit on every endpoint yet.

## Safe operating baseline

- Use a dedicated OS user and private `MIZAN_STATE_DIR` with restrictive permissions.
- Keep root directories narrow; avoid passing a home folder or broad monorepo root.
- Keep writes, shell, networking and OAuth off until separately configured and reviewed.
- If enabling shell, run a disposable OS sandbox outside this implementation.
- Bind admin to `127.0.0.1`; if exposing HTTP, terminate TLS at a trusted reverse proxy, set `MIZAN_PUBLIC_URL`, enforce its own authentication/rate limits, and ensure only the proxy can reach the app.
- The included Fly template binds the shared HTTP listener to `0.0.0.0` so Fly Proxy can reach MCP; this also makes `/admin` publicly reachable. It requires `MIZAN_ADMIN_PASSWORD`, and but password protection is not an upstream access gate. The included policy also allows every shell command and public HTTPS host to any invited account. Put an access proxy in front of `/admin` if this exposure is not acceptable.
- Back up workspace data and audit checkpoints. Test restoration.
- Do not log or share OAuth callback codes, access tokens, refresh tokens or `/lc` handoff URLs if they carry a future capability.

## Static-only review of original `hardtools`

The original repository is covered separately in [docs/STATIC-REVIEW.md](docs/STATIC-REVIEW.md). It was never executed in this review. The review is not an independent security audit and includes gaps/partial output described there.

## Custom domains

<!-- AI-written (Claude) -->

- A hostname is routed only after its TXT record proves control. The record is checked once; remove the mapping if the domain changes hands.
- Traffic is forwarded only while the listening process runs from inside the owner's workspace.
- App domains are separate hostnames from the server, so apps do not share an origin with `/admin`.
- `shell.enabled` without container isolation is not a multi-user boundary: users who can run commands may reach each other's files.
