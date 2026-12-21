# Release and account setup checklist

No GitHub repository, GitHub secret, OAuth App, npm publication, deprecation, or remote README change has been made. This is a local preparation list; values belong in the provider's secret manager, never in this repository or chat.

## GitHub repository and authentication

- [x] Confirmed target and visibility: `tickwarden/mizan-workspace-mcp`, public.
- [x] Created the GitHub repository through the GitHub REST API and pushed the initial `main` commit (`c7fbea5`): https://github.com/tickwarden/mizan-workspace-mcp. Remote branch and public repository metadata were verified. No token was written to the project or retained in CLI config.
- [x] Following the operator's no-logout instruction, a new device-flow session is retained outside the project under owner-only permissions; no logout was performed. The access credential and any provider-issued refresh material are never printed or copied into project files. Repository Actions secrets still require a real npm token through the provider UI/API.
- [ ] Retry `gh auth login --web --scopes repo,workflow --git-protocol https --hostname github.com` in a normal trusted terminal. Do not add org-admin, delete-repo, package-delete, codespace or unrelated scopes for this repo task.
- [ ] After sign-in, confirm `gh auth status`; check the owner with `gh api user --jq .login` before creating a remote.
- [ ] GitHub OAuth Apps are created in the GitHub web UI (Settings → Developer settings → OAuth Apps); `gh auth login` does not create one. Set homepage to the HTTPS public origin and callback to `https://<public-host>/oauth/github/callback`.
- [ ] Put `MIZAN_GITHUB_CLIENT_SECRET` in the runtime provider's secret store. Put only the client ID in the policy. Configure at least one `allowedLogins` or `allowedEmails`; empty allowlists fail closed. Default scope is `read:user`; request `user:email` only for email checks.

## npm release workflow

- [ ] Confirm `mizan-workspace-mcp` is still available under the intended npm account. A read-only registry lookup returned 404 during this prep; names can change before release.
- [ ] Create a granular npm automation/access token limited to publish this exact package; store it as GitHub Actions secret `NPM_TOKEN`. Do not paste it into source, issues, or chat.
- [x] Local release validation on Node v22.24.0: `npm run check`, `npm test` (24/24), and `npm pack --dry-run` all passed after the second feature-port batch. The npm workflow is manual-only, restricted to publishing from `main`, checks `NPM_TOKEN`, and uses provenance; run it with `publish=false` after the remote exists.
- [ ] Only a maintainer should manually run `Manual npm release` with `publish=true`. The workflow checks for `NPM_TOKEN`, deletes the local-only `private` field in its runner, and publishes with npm provenance. No automatic tag/push publication is configured.
- [ ] Verify the published metadata, tarball contents, provenance and install in a clean environment before announcing or deprecating anything.

## Deprecating the legacy npm package

No deprecation has been run. Before one, confirm npm ownership, exact package identity/version range, migration URL, message text and a support/migration window. `hardtools@*` deprecation would affect every consumer and must not be tied automatically to publishing Mizan. A separate manual maintainer action is safer.

## Archived `hardtools` repository

The original local checkout `/home/user/source-review` has not been changed. `docs/HARDTOOLS-README-DRAFT.md` is only a proposal. Before unarchiving, editing, pushing, and re-archiving, the maintainer must approve the exact text, branch, and archive timing. Do not imply official succession/endorsement without the original maintainers' approval.
