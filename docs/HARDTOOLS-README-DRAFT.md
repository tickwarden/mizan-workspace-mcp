# Applied notice — original `tickwarden/hardtools` README

The approved independent-alternative notice below was applied to the `main` branch of the original repository. Its archived state was temporarily lifted for the README commit, then restored. This does not claim Mizan is an official successor or that the npm package name was transferred.

---

## Independent alternative project

**Mizan Workspace MCP** is an independent Node.js MCP workspace-server project being developed separately from hardtools. It is not an official successor, fork, endorsement or affiliated release unless the hardtools maintainers explicitly approve that description.

Mizan currently offers a strict-by-default workspace policy, MCP tools over stdio and HTTP, optional GitHub OAuth, session-scoped workspaces, an operator console and a command-line interface. Its repository contains static compatibility notes about Claude and ChatGPT OAuth callbacks and the `/lc` path.

Mizan is an early-stage independent project; npm version `0.1.0` is published as `mizan-workspace-mcp`. Its hosted-client OAuth flows have not been verified against live Claude or ChatGPT accounts; its HTTP transport does not yet implement MCP GET/SSE streaming; and its optional shell is not an OS sandbox. It does not yet reproduce every hardtools feature. Evaluate its scope, security notes and migration behavior before using it with valuable data.

- Project: `mizan-workspace-mcp`
- npm package: https://www.npmjs.com/package/mizan-workspace-mcp
- Source: https://github.com/tickwarden/mizan-workspace-mcp
- Status and security model: see the Mizan repository's README and SECURITY.md

This notice does not alter hardtools' support status, ownership, license or security claims. It does not transfer the `hardtools` npm package name.

---
