# Draft only — proposed addition to the original hardtools README

This text is a reviewable proposal. It has **not** been written to `tickwarden/hardtools`, committed there, or pushed. The original repository remains untouched. Confirm authority, wording, destination section and the exact target branch before any change to that repository.

---

## Independent alternative project

**Mizan Workspace MCP** is an independent Node.js MCP workspace-server project being developed separately from hardtools. It is not an official successor, fork, endorsement or affiliated release unless the hardtools maintainers explicitly approve that description.

Mizan currently offers a strict-by-default workspace policy, MCP tools over stdio and HTTP, optional GitHub OAuth, session-scoped workspaces, an operator console and a command-line interface. Its repository contains static compatibility notes about Claude and ChatGPT OAuth callbacks and the `/lc` path.

Mizan remains pre-release. Its hosted-client OAuth flows have not been verified against live Claude or ChatGPT accounts; its HTTP transport does not yet implement MCP GET/SSE streaming; and its optional shell is not an OS sandbox. It does not yet reproduce every hardtools feature. Evaluate its scope, security notes and migration behavior before using it with valuable data.

- Project: `mizan-workspace-mcp` (proposed npm name; publication still needs registry and account checks)
- Source: `<maintainer-approved repository URL>`
- Status and security model: see Mizan's own README and SECURITY.md

This notice does not alter hardtools' support status, ownership, license or security claims. Do not publish it until hardtools maintainers approve the wording and destination.

---
