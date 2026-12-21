# Release and migration checklist

Current state as of 2026-12-21. Publishing and legacy npm deprecation are **not complete**; npm authentication is the remaining blocker. Never put provider tokens in this repository or chat.

## GitHub project

- [x] Public repository created: https://github.com/tickwarden/mizan-workspace-mcp (`main`).
- [x] Feature-port batches pushed: HTML fetch/trash cleanup (`ac89f5e`), scoped shares (`08c8147`), browser forms (`b74250d`), Wikimedia image search (`c919b25`), and prompt-injection audit indicators (`5bd6a3b`).
- [x] Local `main` and `origin/main` were verified equal and clean at code-bearing commit `c479d8643fd01ae5f6075a9c5be88fa1a2211eab`; the CI matrix passed on Node 22, 24 and 26: https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50866894901. A checklist-only documentation update follows this verification.
- [x] Retained GitHub session remains outside the project with owner-only file permissions. No logout was performed.
- [ ] Create a GitHub OAuth App only if a public Mizan service host is configured and live OAuth login is needed. OAuth settings are separate from npm publication.

## Node.js validation

- [x] Node v22.24.0 syntax checks passed.
- [x] Full test suite passed: 35/35 after fixing startup-time state-directory resolution exposed by the GitHub Actions run.
- [x] `npm pack --dry-run` passed after the current feature batch.
- [x] GitHub's manual `Manual npm release` workflow was dispatched with `publish=false` and completed successfully: https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50866477220. No publication was attempted.
- [ ] Re-run all checks on `main` immediately before publication.

## npm package publication

- [x] Package name remains `mizan-workspace-mcp`; the registry lookup returned 404 on 2026-12-21, so it was not published/reserved at that check.
- [x] Manual-only GitHub Actions workflow exists at `.github/workflows/npm-publish.yml`; it requires dispatch input `publish=true`, `main`, `NPM_TOKEN`, Node 22 checks, and publishes with provenance. No automatic publish on push/tag.
- [x] `NPM_TOKEN` is now present as a GitHub Actions secret; only its presence was checked, never its value. Local `npm whoami` remains unauthenticated, by design.
- [x] First publish attempt (workflow run 50867239346) reached npm but failed with E422 because `package.json` lacked the repository URL required by provenance. No version was published (registry still returned 404); the failed attempt emitted a provenance statement to the transparency log.
- [x] Added the exact public GitHub `repository.url`, homepage and issues URL to `package.json` to satisfy provenance verification.
- [ ] Re-run `Manual npm release` with `publish=true` from `main`. Verify successful workflow, registry metadata, tarball/provenance, and install before announcement.
- [ ] After successful publish, create a GitHub Release/tag for the published version if desired; no tag or GitHub Release has been created yet.

## Legacy `hardtools` npm deprecation

- [x] Owner approved deprecating **all versions** of `hardtools`; registry currently reports `hardtools@1.5.45` and no existing deprecation notice.
- [x] Exact approved message: `This package is deprecated. Mizan Workspace MCP is an independent alternative, not an official successor: https://github.com/tickwarden/mizan-workspace-mcp. The hardtools npm name is not transferred.`
- [x] Added a separate manual-only workflow `.github/workflows/hardtools-deprecate.yml`; it requires `confirm_deprecation=true`, the `main` branch, and npm credentials. It cannot run implicitly on push. Safety check dispatched with `confirm_deprecation=false` was skipped without executing the npm command: https://github.com/tickwarden/mizan-workspace-mcp/actions/runs/50866916960.
- [ ] Deprecation has not been run because npm authentication is not configured here. The `NPM_TOKEN` secret must have write/deprecation rights on `hardtools` as well as publish rights on `mizan-workspace-mcp` (or the workflow must be adapted to a separate `HARDTOOLS_DEPRECATE_TOKEN`). After the secret is ready, dispatch `Deprecate legacy hardtools package` with `confirm_deprecation=true` and verify all versions' metadata. This is independent of Mizan publication and does not transfer package ownership/name.

## Original archived `tickwarden/hardtools` repository

- [x] Applied the approved independent-alternative notice to the original README through merged PR #107 (`03d3ae1…`); a follow-up formatting PR #108 (`de9b73e…`) added the approved heading.
- [x] Original repository is verified archived again after the README updates; archive status was temporarily lifted only for those PR merges.
- [x] No files, tests, builds, or scripts in `/home/user/source-review` were modified or run; the local checkout remains static-only.
- [ ] After the npm package is published, update the notice's current “npm package has not yet been published” status through a small PR, then restore the original archive state again.

## Remaining release gates

1. Operator adds the npm `NPM_TOKEN` secret and confirms it is ready.
2. Publish `mizan-workspace-mcp@0.1.0` (or a deliberately selected version) through the manual workflow; verify registry/provenance.
3. Deprecate all `hardtools` versions using the exact approved message; verify registry metadata.
4. Recheck GitHub and npm state and report the completed release details.
