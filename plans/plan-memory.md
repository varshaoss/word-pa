# Plan — Memory sub-agent (P4)

## Context

`plans/plan.md` P4 calls for a `memory` sub-agent that lets Word-PA persist what it has learned about a project across CLI sessions. The user has refined the scope: memory is **project-level** and should capture **style** preferences, **sources** used, **structure** choices, and an **activity** log of work done — so future sessions in the same repo can reuse those decisions.

This refines `plan.md`'s generic taxonomy (`user | feedback | project | reference`) into four work-product-shaped types: `style | source | structure | activity`. The implementation mirrors the existing sub-agent + MCP-server scaffolding 1:1; no new core primitives are needed.

**Decisions locked in:**

- **Substrate:** plain markdown files under `memory/` at repo root. No vector store, no graph, no DB. Mirrors Claude Code's auto-memory pattern.
- **Frontmatter:** `name`, `description`, `type`, `created`, `updated`. Body is markdown.
- **Index:** `memory/MEMORY.md` — one line per entry, `- [<description>](<name>.md) [<type>]`. Agents read by name.
- **Trigger:** explicit only. Orchestrator decides when to call `read` (early in session if topic warrants) or `consolidate` (user asks to remember/forget, or after substantive work). No turn-counter, no auto-trigger.
- **Path:** `MEMORY_DIR` env var, default `./memory` (cwd-relative). No coupling to `WORD_PA_PRIMARY_ROOT`.
- **No Zod report schema:** the sub-agent's final assistant text *is* the result. `read` returns the recalled bodies; `consolidate` returns a short bullet list of changes.

## Out of scope (defer to v2)

- Auto-trigger consolidate on a turn or token threshold.
- Cross-project / cross-repo memory.
- Vector recall layer — only add if `read_memory` proves insufficient on real workloads.
- Survive-restart concerns for `activity` timestamps (today: ISO date at write time).
- Embedded provenance links from `source` entries to the docs they grounded (deferred — `delegate_to_web` already returns `sources[]`; the docs sub-agent will weave them in directly when P1 ships).

## Files to create / modify

**New files**

- `src/mcp-servers/memory/server.ts` — MCP server. Tools:
  - `list_memory({ type? })` — returns `MEMORY.md` (optionally filtered by type).
  - `read_memory({ name })` — returns the full entry text (frontmatter + body).
  - `write_memory({ name, type, description, body })` — upsert. Updates frontmatter timestamps and the index line.
  - `delete_memory({ name })` — remove file and index line.
  - All return JSON-stringified results or `isError: true` on failure.
  - Path resolution: `process.env.MEMORY_DIR ?? "./memory"`, `resolve()`d at module load.
- `src/subagents/memory/agent.ts` — `runMemoryAgent({ action, topic?, context?, client })`. Mirrors `runWebAgent` minus the JSON-schema parser. Spawns the memory MCP via `spawnMcpClient("bun", ["run", "src/mcp-servers/memory/server.ts"], "word-pa-memory")`. Loads prompt from `src/subagents/memory/prompt.md`. Model: `AZURE_OPENAI_MEMORY_MODEL || AZURE_OPENAI_MODEL || "gpt-5.4-mini"`. Budget: `maxSteps=8, maxCostCents=10`.
- `src/subagents/memory/prompt.md` — system prompt. Two action modes (`read` and `consolidate`) with explicit budgets and rules ("prefer update over duplicate"; "don't save things derivable from git log or CLAUDE.md").
- `memory/.gitkeep` — placeholder so the directory exists. Whether memory entries themselves are committed is left to the user.

**Modified files**

- `src/orchestrator/delegates.ts` — add `delegate_to_memory({ action, topic?, context? })` `LocalTool`. Args validated with Zod. Returns `{ summary, cost, steps, exitReason }`.
- `src/orchestrator/prompt.md` — short paragraph telling the orchestrator when to call each action.
- `package.json` — add `"mcp:memory": "bun run src/mcp-servers/memory/server.ts"`.
- `decision-log.md` — append entry: type taxonomy refined, markdown over vector store, on-demand consolidate, per-project scoping.

## Memory entry contract

```markdown
---
name: one_pager_structure
description: Standard one-pager structure for this project
type: structure
created: 2026-05-01
updated: 2026-05-01
---

One-pagers in this project use four headings, in order:

1. Problem
2. Approach
3. Risks
4. Next Steps
```

Index line: `- [Standard one-pager structure for this project](one_pager_structure.md) [structure]`.

## Spawn pattern

```ts
const mcp = await spawnMcpClient(
  "bun",
  ["run", "src/mcp-servers/memory/server.ts"],
  "word-pa-memory"
);
```

`spawnMcpClient` inherits the parent process's cwd, so `./memory` resolves under the user's repo root (i.e. wherever the CLI was launched). `MEMORY_DIR` env override is available for tests.

## Budgets (v1 defaults)

- `maxSteps = 8`, `maxCostCents = 10`. Memory work is tiny: at most one `list_memory` + a few `read_memory` for `read`; one `list_memory` + a handful of `write_memory` for `consolidate`.
- Cheap mini model is the right tier — the work is classification + small writes, not creative writing.

## Error handling (errors-as-results)

| Failure | Path |
| --- | --- |
| MCP spawn fails | try/catch around spawn → graceful `AgentResult` with `error` |
| Bad name (not `[a-z0-9_-]+`) | server returns `isError: true` |
| `read_memory` for missing entry | server returns `isError: true` |
| `consolidate` called without context | early return `AgentResult` with `error` |
| Step / cost cap | `agentLoop` returns `exitReason: "step_cap" \| "budget_cap"` |

No throws escape `runMemoryAgent`. Zod arg-parse failure inside the delegate's `run` throws (mirrors validator/web — orchestrator catches as a tool-call error).

## Verification

1. `npm run lint && npm run format:check` clean.
2. **Server standalone:** `npx @modelcontextprotocol/inspector bun src/mcp-servers/memory/server.ts` — confirm 4 tools listed; round-trip `write → list → read → delete` against a temp `MEMORY_DIR`.
3. **REPL end-to-end** (`npm start`):
   - "Remember that one-pagers in this project use Problem / Approach / Risks / Next Steps." → orchestrator calls `delegate_to_memory(action=consolidate)`; verify a `memory/<slug>.md` file appears with frontmatter, and `memory/MEMORY.md` has a corresponding line.
   - Restart REPL. Ask "what structure do we use for one-pagers?" → `delegate_to_memory(action=read)`; verify the entry comes back in the assistant's reply.
   - "Forget the one-pager structure." → file and index line removed.
   - After creating any docx in a session, ask "remember what we just did." → an `activity` entry appears.
4. No test runner is wired up (per `CLAUDE.md`); REPL verification is the bar.

## Critical files

- `C:\code\word-pa\src\subagents\web\webAgent.ts` — sub-agent template to mirror.
- `C:\code\word-pa\src\mcp-servers\files\server.ts` — MCP server template (Zod shape, registerTool, errorResult).
- `C:\code\word-pa\src\orchestrator\delegates.ts:71` — `LocalTool` registration template.
- `C:\code\word-pa\src\core\agentLoop.ts:22` — agent loop signature; reuse as-is.
- `C:\code\word-pa\plans\plan.md` — P4 spec (lines 119-126, 150).

## Implementation order

1. `src/mcp-servers/memory/server.ts`.
2. `src/subagents/memory/prompt.md`.
3. `src/subagents/memory/agent.ts`.
4. `delegate_to_memory` in `src/orchestrator/delegates.ts`.
5. Orchestrator prompt update; `mcp:memory` script in `package.json`; `memory/.gitkeep`.
6. Manual verification (steps 2–3 above), `decision-log.md` entry.
