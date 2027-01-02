# Credits and AI disclosure

Parts of this repository were written with AI assistance. Earlier work was produced with arena.ai.

The branch `fix/deny-bypasses-and-limits` (December 2026) was written by Claude (Anthropic): subtree-aware deny rules, the trash-path guard, `tools.limits`, tool annotations, `mizan policy explain`, the serverInfo version fix and their tests. A second batch adds background jobs, per-minute limits, the policy lock, `policy set`, audit rotation and lifecycle fixes, also written by Claude. A third batch adds local accounts, durable undo, shell deny rules and a Dockerfile.

The pinned DNS lookup fix and its test were also written by Claude.

## hardtools

`src/accounts.js` and `src/shell-rules.js` are adapted from [hardtools](https://github.com/tickwarden/hardtools):

MIT License, Copyright (c) 2026 hardtools contributors. Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Programs used at runtime

They are separate programs, not part of the npm package.

- [bubblewrap](https://github.com/containers/bubblewrap), LGPL-2.0-or-later: the shell sandbox.
- [cloudflared](https://github.com/cloudflare/cloudflared), Apache-2.0: the public address of `serve --http`. Downloaded once if it is not installed.

## AI commit log

- 2026-12-22 · Claude (Anthropic) · `fix(oauth): repair Claude/ChatGPT connections; add /lc/<key>` · written by AI
- 2026-12-22 · Claude (Anthropic) · `chore(release): 0.4.0` · written by AI
- 2026-12-22 · Claude (Anthropic) · `feat: port hardtools account portal, operator tool and signup modes` · written by AI
- 2026-12-22 · Claude (Anthropic) · `feat(cli): add mizan config edit` · written by AI
- 2026-12-23 · Claude (Anthropic) · `fix: audit findings` · written by AI
- 2026-12-23 · Claude (Anthropic) · `feat: port hardtools device flow` · written by AI
- 2026-12-23 · Claude (Anthropic) · `feat: port hardtools container shell and policy change review` · written by AI
- 2026-12-23 · Claude (Anthropic) · `chore(release): 0.5.0` · written by AI
- 2026-12-23 · Claude (Anthropic) · `feat: port hardtools workspace egress proxy` · written by AI
- 2026-12-23 · Claude (Anthropic) · `chore(release): 0.6.0` · written by AI
- Claude (Anthropic): `feat: custom domain tools` (written by AI)
- Claude (Anthropic): domain tools documentation (written by AI)
- 2026-12-23 · an AI agent on Arena.ai · 0.7.1, 0.8.0, 0.9.0, 0.10.0, 0.10.1 and 0.11.0 · written by AI

## Review of 0.11.0 (December 2026)

Written by Claude (Anthropic): the fixes listed under "Unreleased" in CHANGELOG.md. In the code they are marked "AI-assisted fix (Claude)" or "AI-written (Claude)". The fixed code was not tested, and no person had reviewed it at the time of writing.

- `.github/workflows/serve.yml`, step "Simulate mizan-workspace-mcp.dev": written with AI assistance (Claude).

## Security changes reapplied and fixed (AI-written, Claude)

The source changes reverted in 0fd826e are back, with their regressions fixed and unused imports removed.
No tests were written or run locally.

## Page styles restored (AI-written, Claude)

The shared stylesheet from #53 was taken out and the earlier per-page CSS put back. Not checked in a browser.

## Review of 85d7d4a (AI-written, Claude)

Three changes reverted and reapplied with fixes: folder copy, the schedule limit and the read-only dry run. No tests were written.

## Shell isolation, URL schemes and stored secrets (AI-written, Claude)

URL scheme check: the quadratic scan that could stall the server was fixed (AI-written, Claude). No tests were run.
