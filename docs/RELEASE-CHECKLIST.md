# Release and migration record

**Historical snapshot (2026-12-21):** The statements below record the release and migration work completed at that time; they are not a live status report. The source tree has since advanced independently of published artifacts. As of 2026-12-23, `main` declares version `0.7.0`, while the latest GitHub early-access release listed is `v0.2.0`. Verify the npm registry separately with `npm view mizan-workspace-mcp version` before claiming or installing a source version. Never put provider tokens in this repository or chat.

## Mizan GitHub and version

- [x] Public repository: https://github.com/tickwarden/mizan-workspace-mcp (`main`). Feature batches include HTML fetch/trash cleanup (`ac89f5e`), scoped shares (`08c8147`), browser forms (`b74250d`), Commons image search (`c919b25`), output injection indicators (`5bd6a3b`), and the HTTP state-directory CI fix (`163f25c`).
- [x] `main` is published and synchronized; the npm release was built from commit `e9590d1d909f3a13cf0c0472206d67c18c7d568c`.
- [x] GitHub early-access release/tag `v0.1.0` points to the same published source commit: https://github.com/tickwarden/mizan-workspace-mcp/releases/tag/v0.1.0.
- [x] CI matrix passed on Node 22, 24 and 26: https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50866894901. The release workflow also ran syntax checks, tests, and package dry-run on Node 22.
- [x] The guarded hardtools-deprecation workflow is manual-only. A `confirm_deprecation=false` safety dispatch was skipped without running npm: https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50866916960.
- [x] GitHub session credential remains outside the repository with owner-only permissions. No logout was performed.

## npm publication verification

- [x] Initial public release `mizan-workspace-mcp@0.1.0` published; it was `latest` at that time. Registry tarball: https://registry.npmjs.org/mizan-workspace-mcp/-/mizan-workspace-mcp-0.1.0.tgz.
- [x] 0.1.0 provenance succeeded in release workflow run https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50867461455. Published integrity: `sha512-MoWn1OR+Wm/E/lDh/UW3nXRXPrpXFpT6JkCEU9sd/wN+W2bGS37O2+OU+VOCi+/yyZrAHH3DptDt9JbzX3my0A==`.
- [x] Published `mizan-workspace-mcp@0.2.0`; registry reports `latest: 0.2.0`. Tarball: https://registry.npmjs.org/mizan-workspace-mcp/-/mizan-workspace-mcp-0.2.0.tgz; integrity `sha512-CAuq8hTUcqkIh/YB5tsvuSlUnD0Sp0Sr6Skav4Z//iLqJAGi8i4KxMGzu8Xtv24P4q0craIoSORMroZQrdocjw==`; shasum `39152c9f0a1559ecafdddbfe5dc2ce881881dbde`.
- [x] 0.2.0 release provenance succeeded in workflow run https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50876693770; transparency entry https://search.sigstore.dev/?logIndex=4530289654.
- [x] Clean Node.js 22.24.0 install of `mizan-workspace-mcp@0.1.0` passed with `--engine-strict`; installed `mizan help` ran successfully.
- [x] `npm audit signatures` on a clean install reported one verified registry signature and one verified attestation.
- [x] First publish attempt was rejected with E422 because package provenance required `repository.url`. After adding the exact GitHub repository metadata, the second publish succeeded. The interim staging placeholder was not treated as a release; verification waited until `0.1.0` appeared and `latest` was correct.
- [x] Node v22.24.0 checks passed: syntax validation, **35/35 tests**, and `npm pack --dry-run`.

## Mizan 0.2.0 hardening release (completed)

- [x] User authorized one coherent npm `0.2.0` release; registry inspection found only `0.0.0-stage` and `0.1.0`, so unpublished commits will not be reissued as fabricated historical versions.
- [x] Central schema/policy preflight for every tool, shell-spawn guard, CLI grammar and bounded no-follow policy loading.
- [x] Added `mizan_workspace_backup` and `mizan_workspace_restore`: account-scoped HMAC manifests, content hashes, bounded payloads, preview-first conflict handling, and no-overwrite restore.
- [x] Node v22 local verification passed: `npm run verify`, **60/60 tests**, `npm pack --dry-run`, and extracted-published-tarball CLI/check/test smoke (**60/60**).
- [x] Source pushed to `main` at `3dd585767bba3e28d398dd240f3dd0639dc2d933`; annotated `v0.2.0` tag points to the published source.
- [x] CI passed on Node.js 22, 24 and 26 with package dry-run: https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50876565549. Tag CI also passed: https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50877094701.
- [x] Manual npm release workflow succeeded with provenance: https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50876693770. Transparency log entry: https://search.sigstore.dev/?logIndex=4530289654.
- [x] Registry metadata lists `0.2.0`; `latest` is `0.2.0`. Tarball bytes matched registry `dist.integrity` and `dist.shasum`; extracted package passed its own check and 60 tests.
- [x] GitHub early-access release published: https://github.com/tickwarden/mizan-workspace-mcp/releases/tag/v0.2.0.
- [x] After the stale CDN 404 cache expired, a clean Node.js 22 registry install of `0.2.0` passed `mizan help`; `npm audit signatures` verified one registry signature and one provenance attestation.
- [x] License remains intentionally undecided; no license was inferred from hardtools.

## Legacy `hardtools` npm deprecation

- [x] Owner approved deprecating **all versions** of `hardtools` and selected the exact message: `This package is deprecated. Mizan Workspace MCP is an independent alternative, not an official successor: https://github.com/tickwarden/mizan-workspace-mcp. The hardtools npm name is not transferred.`
- [x] Manual workflow `Deprecate legacy hardtools package` succeeded: https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50868222502.
- [x] Registry verification found 5 published versions and confirmed every version has the exact approved deprecation message. Latest remains `1.5.45`.
- [x] Deprecation does **not** transfer the package name, owner, repository or IP to Mizan.

## Original archived repository

- [x] Approved independent-alternative notice applied via merged PR #107; follow-up formatting PR #108 added the section heading.
- [x] After publication, updated the notice to say npm `0.1.0` is published and added its package link via merged PR #109 (`8d897eb…`).
- [x] `tickwarden/hardtools` was temporarily unarchived for those PR merges and is verified archived again afterward.
- [x] `/home/user/source-review` remained static-only: no edits, builds, tests, or scripts were run there.

## Remaining operational caveats (not publication blockers)

- No public service host or GitHub OAuth App was configured; hosted-client OAuth flows remain unverified against live Claude/ChatGPT accounts.
- Published `0.2.0` has memory-only browser forms and shares. On current `main`, HTTP file shares now persist in the private state directory; browser forms and stdio shares remain memory-only. HTTP MCP transport supports authenticated POST, session-bound keepalive-only GET/SSE and DELETE, but no server-initiated MCP notifications or streamed tool responses. Optional shell execution is not an OS sandbox.
- No license was selected: Mizan has no `LICENSE` file or SPDX `license` field. Do not infer the original project's MIT license. Choose a license before a follow-up release or broad redistribution.
- The immutable npm `0.1.0` README is the snapshot from the publish commit; the current GitHub README now includes npm installation instructions. Updating the npm page requires a new version (for example, a patch release).
- Revisit compatibility claims and security posture independently before any production deployment.
