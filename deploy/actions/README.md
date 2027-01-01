# Serve from GitHub Actions with a permanent address

Claude/ChatGPT and the GitHub OAuth App only ever see the relay address.

1. `cd deploy/actions && npx wrangler kv namespace create RELAY`, put the id into `wrangler.toml`,
   then `npx wrangler deploy` and `npx wrangler secret put RELAY_SECRET` (32+ random characters).
2. GitHub OAuth App callback URL: `https://<relay>/oauth/github/callback`.
3. Repository variables: `MIZAN_RELAY_URL`, `MIZAN_GITHUB_CLIENT_ID`, `MIZAN_ALLOWED_LOGINS`. Optional: `MIZAN_POLICY`, a JSON object merged over the defaults, for example `{"profile":"balanced"}` or `{"shell":{"enabled":false}}`. Without it the profile is `open`: writing, every shell command and every public HTTPS host are allowed. Mizan checks it when the run starts and stops if it is wrong. Sign-in (`oauth.allowedLogins`, `signup` off, `githubClientId`), the folders, `admin` and `session.isolateWorkspaces` are fixed, whatever the variable says.
4. Repository secrets: `MIZAN_RELAY_SECRET`, `MIZAN_GITHUB_CLIENT_SECRET`, `MIZAN_STATE_PASSWORD` (20+ characters).
5. Actions, "Serve", Run workflow. Add `https://<relay>/mcp` to the client once.

The run asks `<relay>/healthz` every 24 seconds. Three failed checks in a row (a non-200 answer, `ok` not true, or no answer) stop the server, save the state, clean the runner and fail the run with exit code 1.

State is saved when a run ends or is cancelled. A killed runner loses that run's changes.
Running a server on hosted runners may break GitHub's terms for Actions.
