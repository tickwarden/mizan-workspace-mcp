# hardtools feature-port status

**This is a separately implemented alternative, not a file-for-file copy or official successor.** The original checkout at `/home/user/source-review` was inspected statically only; its code, tests, build scripts and server were not run. The table is based on its README/package metadata and selected source definitions, and is therefore an incomplete inventory until the original maintainers' documentation is fully reviewed. No changes have been made to that checkout.

## Mizan coverage

| hardtools capability | Mizan status | Notes |
|---|---|---|
| Read/list/write/edit files; exact edits, hash guards | Implemented | Namespaced `mizan_*`; strict opt-in writes; no-clobber/if-hash controls. |
| Glob and search | Implemented | Bounded walk, literal default, worker-isolated regex; both `mizan_glob` and `mizan_search` respect nested `.gitignore` rules by default with an explicit opt-out. |
| mkdir, move, reversible trash, restore, undo | Implemented | Mizan's own trash/index format; do not mix with hardtools data. |
| Preview and permanently empty trash | Ported in first feature batch | `mizan_empty_trash` previews by default; irreversible deletion requires `confirm:true`, writes enabled. |
| Shell and session variables | Partial / deliberately different | Mizan supports literal `argv` and session variables; no shell pipelines, background execution, or workspace shell/container. Shell runs as the OS account and is not a sandbox. |
| Text web fetch | Implemented | `mizan_fetch`; strict allowlist/HTTPS/DNS/redirect checks. |
| HTML fetch, CSS controls, script stripping, pagination | Ported in first feature batch | `mizan_fetch_html`; output is untrusted text, never executed. Sanitization is best-effort and not safe-to-execute certification. |
| Image search and bounded previews | Ported in current feature batch | `mizan_image_search` searches Commons; for explicit Minecraft Fabric logo intent it uses only the fixed official FabricMC PNG, validates exact dimensions/header and requires `fabricmc.net` allowlisting. It does not assume reuse rights. |
| Memory and delayed read-only calls | Implemented | `mizan_memory` and in-memory `mizan_schedule`; schedules do not survive restart. |
| GitHub OAuth account allowlists; Claude OAuth client discovery; operator console | Partial | GitHub OAuth, DCR and Claude CIMD discovery/authorization are implemented with PKCE and per-grant/session isolation. Live hosted-client flow remains unverified; not all hardtools operator functions exist. |
| Custom profile, policy CLI, operator policy approval/lock model | Not yet ported | Mizan uses strict policy validation and a loopback admin policy editor. |
| Browser `ht_ask` and secret-aware `ht_user_input` forms | Implemented in third feature batch | HTTP-only one-time forms, owner-scoped state, expiry/cancel/wait, secret values hidden from MCP and selectively injected into shell with output masking. Memory-only; no stdio form UI. |
| Shares, downloadable links, MCP file resources | Implemented with limits | `mizan_share` makes short-lived per-engine snapshots; resource list/read are owner-scoped; HTTP links force attachment and are revocable capabilities. HTTP snapshots persist under the private state directory with content-hash verification; bytes are unencrypted at rest. Stdio shares remain volatile. |
| Workspace inventory/adoption | Implemented for HTTP | `mizan_workspace` lists only the authenticated GitHub owner's sessions and copies an explicitly selected prior workspace without overwriting; symlinks, hardlinks and sensitive metadata are excluded. Stdio does not expose remote workspace registry operations. |
| External upload transfer | Implemented | `mizan_transfer_file` is hidden unless explicit absolute `transfer.sources` directories are configured; regular files only, symlinks/hardlinks refused, writes stay within the destination root and honor hash/size guards. |
| New shell environment and stop guidance | Implemented for HTTP | `mizan_new_environment` rotates to a persisted per-session root and preserves the old environment; `mizan_stop` clears session variables/forms and returns a directive without pretending to close the client chat. |
| Per-user tool toggles and full operator actions | Partial | Mizan now persists owner-scoped tool preferences that can only narrow operator policy; chat-driven account/invite/password operations remain unported. |
| Account-local authentication, invite/password workflows and `/lc` routing | Implemented, deliberately different | Local accounts, invites and `/lc/<key>` with one workspace per account. Unlike hardtools, the URL alone grants nothing: the owner must sign in. Password changes: `/account`, admin reset or CLI. `mizan_operator` covers account administration for listed operators; passwords never pass through chat. |
| Audit snapshot export and verification workflow | Implemented with limits | `mizan_audit_export` streams a fixed per-engine JSONL snapshot in bounded base64 chunks (8 MiB maximum, four active snapshots, 15-minute TTL); CLI verification supports pinning the exported head. |
| Workspace backup, integrity check and restore | Implemented with limits | New `mizan_workspace_backup` and `mizan_workspace_restore` tools use account-hash isolation, HMAC manifests, SHA-256 content checks, fixed bounds and restore preview/no-clobber semantics. Backups are unencrypted local state; restore revalidates against current root/write policy. |
| Pre-execution controls for tools and CLI commands | Implemented centrally | Every MCP call validates tool availability, closed JSON schema, payload size, policy and shell command/cwd/resource bounds before handler execution. CLI uses a strict command grammar; CI validates tool contracts and package dry-run. Per-operation checks remain mandatory; this is not sandboxing. |
| Shell container, workspace egress proxy and deployment/keepalive workflows | Partial | Mizan deliberately has no container runtime; shell remains host-authority and opt-in. The active batch hardens npm verification/publication CI (pinned actions, Node 22/24/26 matrix, provenance and post-publish signature/install checks). MCP serve/keepalive, owned-zone DNS automation, bundle lifecycle and ordered unpublish are still not ported; a public custom domain requires a root zone delegated to an operator-controlled DNS server. |
| HTTP GET/SSE stream transport | Partial | Authenticated, session-bound GET opens a keepalive-only SSE stream; DELETE closes that MCP session. No server-initiated MCP notifications or streaming tool responses. |

## Delivery approach

Port capabilities in small reviewable batches, with Mizan-native APIs and tests rather than copying the source tree. Preserve least-privilege defaults and document behavior differences. Do not claim feature parity until each row is implemented and tested in Mizan. The original project is MIT-licensed, but no original source code has been copied into this project in the current batch.

### Completed after the initial GitHub push

- Heuristic injection-suspicion scanning runs on tool result text without changing or blocking results. It emits only stable pattern labels and byte counts to the audit log—never the matched content. This is advisory detection, not a security boundary.
- `mizan_fetch_html`: reuses the same public-HTTPS allowlist, DNS pinning, redirect revalidation and response budget as `mizan_fetch`. CSS modes are `keep`, `inline` and `strip`; scripts may be kept or stripped; responses support character pagination and optional response metadata. `sanitize:true` strips active content and external resource references on a best-effort basis, but is not a standards-compliant sanitizer or a guarantee that output is safe to open.
- `mizan_image_search`: calls the public Wikimedia Commons API and optionally returns at most three bounded raster previews; the network policy must allow `commons.wikimedia.org` and the thumbnail hosts. Explicit Minecraft Fabric-logo requests use only the official `fabricmc.net` PNG and require that host in the allowlist. Preview response bytes are capped, non-HTTPS/foreign hosts and non-raster formats are refused, dimensions are checked from image headers, and SVG/animated formats are not embedded. Always verify source attribution and licensing separately.
- `mizan_empty_trash`: requires the same filesystem-write policy as other mutating tools. A call without `confirm:true` only previews. Confirmed emptying deletes the selected configured root's `.mizan-trash` contents and index; symlinks are not followed. It does not empty other roots unless explicitly selected.

### Second feature batch (pushed to `main`)

- `mizan_share`: owner-scoped short-lived snapshot shares, list/revoke, MCP resource list/read, and HTTP attachment downloads via random capability URL. HTTP shares persist in a private, bounded, content-hash-verified state store across restart; stdio remains memory-only. Stored bytes are unencrypted. Anyone holding a public share URL can download that one snapshot until expiry/revocation; it does not grant MCP access.

### Third feature batch (pushed to `main`)

- `mizan_ask` and `mizan_user_input`: one-time HTTP forms, multi-choice/custom answers, typed fields, owner-specific reads, cancel, optional wait, secret masking, explicit shell-env inheritance, HTML-escaped forms, Origin validation and strict CSP. No state persistence; HTTP-only; no direct stdio interaction.

## Verification boundary

Mizan's test suite may be run in the Mizan project. Never run code, tests, package scripts or builds in `/home/user/source-review`; its inspection remains static-only.

## Not ported (0.4.0)

Shell container and workspace egress proxy; login-free and `/c/<key>` public modes; OAuth device flow and GitHub device flow; policy approval workflow; reader app and single-file bundle; ChatGPT plugin templates; Fly deployment, GitHub Actions tunnel and keepalive workflows.
