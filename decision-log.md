# Decision Log

Condensed record of significant architectural changes and decisions. Newest entries on top. Each entry: what changed, why, and any follow-ups or trade-offs accepted.

## Format

```
## YYYY-MM-DD — Short title
**What:** one or two sentences on the change.
**Why:** the motivation / constraint / alternative rejected.
**Follow-ups:** optional — open questions, deferred work, things to revisit.
```

---

## 2026-04-24 — Structure refactor: core/, orchestrator/, ui/, docs/

**What:** Executed `plan.md` P0 plus UI reshape and word-writer rename in one pass. Moves: `src/agent/*` → `src/core/`; `Orchestrator/mainAgent.ts` → `orchestrator/index.ts`; `UI/inlineText.ts` → `ui/cli.ts`; merged `UI/divider.ts` + `UI/formatToolCall.ts` → `ui/render.ts`; `mcp-servers/word-writer/` → `mcp-servers/docs/`. Deleted: `Tokenizer/countTokens.ts`, both smoke tests, `calculator/server.ts`, `gpt-tokenizer` dep, stale `mcp:calc` / `mcp:smoke` / `mcp:writer-smoke` scripts; `mcp:writer` renamed to `mcp:docs`.
**Why:** Target layout in `plan.md` gives cleaner boundaries (core primitives, skinny orchestrator, ui, per-domain MCP servers). Bundling UI reshape and docs rename with P0 avoids a second churn pass later — the renames are mechanical and don't block future phases.
**Follow-ups:**

- Pre-existing tsc errors at `orchestrator/index.ts:152` — OpenAI SDK now types tool calls as `FunctionToolCall | CustomToolCall` union; `call.function` needs narrowing. Confirmed pre-existing on prior HEAD; left out of scope.
- Docs MCP server currently only has `create_document`; P1 extends with `search_files`, `read_document`, `list_sections`, etc.
- Windows case-only dir renames required two-step `mv` (e.g. `Orchestrator → orchestrator_tmp → orchestrator`) because NTFS is case-insensitive but git is case-sensitive — noting here in case future renames hit the same issue.
