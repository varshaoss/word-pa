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

## 2026-04-24 — Validator sub-agent (P2) + agentLoop primitive

**What:** Shipped the P2 validator sub-agent as the first sub-agent in the new architecture, plus the minimum scaffolding it forced into existence. New: `src/core/agentLoop.ts` (generic think/act/observe with cost budget + event hooks), `src/core/types.ts` (`Tool`, `AgentResult`, `ValidatorReport` + Zod schema), `src/core/pricing.ts` (per-model cents/token table), `src/subagents/validator/{agent.ts,prompt.md}` (LLM-as-judge with strict JSON output), `src/orchestrator/delegates.ts` (`delegate_to_validator` local tool), read tools on the docs MCP server (`read_document`, `list_sections`, `get_section`). `toolBridge.ts` now dispatches both MCP and local tools from one unified tool list. Orchestrator was refactored to consume `agentLoop` via event callbacks; UI behavior is unchanged. Added `mammoth` dep for .docx → HTML parsing; fixed the pre-existing `CustomToolCall` tsc error in the orchestrator while touching the file.

**Why:** P2 in `plans/plan.md` called for an LLM-as-judge validator but implementing it cleanly required deciding what "sub-agent" means in this codebase. Rather than building the full docs sub-agent (P1) first, we shipped only the minimum primitives the validator needs and wired it as a standalone `delegate_to_validator` from the orchestrator. Strict JSON output (rubric scores + verdict + structured critique) so the same prompt can power the offline eval judge in P6. Errors-as-results throughout: parse failures, bad paths, and budget cap all surface to the caller as tool results rather than exceptions. See `plans/plan-validator.md` for the full design.

**Follow-ups:**

- Docs sub-agent (P1) still open; once built, it should embed a write → validate → revise loop that calls the validator internally.
- Model tiering: validator currently falls back to orchestrator's model. Plug a dedicated cheap mini deployment into `AZURE_OPENAI_VALIDATOR_MODEL`.
- Orchestrator system prompt is still inline in `orchestrator/index.ts` — migrate to `orchestrator/prompt.md` alongside future delegates.
- Eval harness (P6): the validator prompt file + Zod schema are designed to drop into `evals/judge.ts`.
- Docs server mammoth-based HTML parsing is regex-driven (good enough for v1); revisit if complex layouts or tables appear in real documents.

---

## 2026-04-24 — Structure refactor: core/, orchestrator/, ui/, docs/

**What:** Executed `plans/plan.md` P0 plus UI reshape and word-writer rename in one pass. Moves: `src/agent/*` → `src/core/`; `Orchestrator/mainAgent.ts` → `orchestrator/index.ts`; `UI/inlineText.ts` → `ui/cli.ts`; merged `UI/divider.ts` + `UI/formatToolCall.ts` → `ui/render.ts`; `mcp-servers/word-writer/` → `mcp-servers/docs/`. Deleted: `Tokenizer/countTokens.ts`, both smoke tests, `calculator/server.ts`, `gpt-tokenizer` dep, stale `mcp:calc` / `mcp:smoke` / `mcp:writer-smoke` scripts; `mcp:writer` renamed to `mcp:docs`.
**Why:** Target layout in `plans/plan.md` gives cleaner boundaries (core primitives, skinny orchestrator, ui, per-domain MCP servers). Bundling UI reshape and docs rename with P0 avoids a second churn pass later — the renames are mechanical and don't block future phases.
**Follow-ups:**

- Pre-existing tsc errors at `orchestrator/index.ts:152` — OpenAI SDK now types tool calls as `FunctionToolCall | CustomToolCall` union; `call.function` needs narrowing. Confirmed pre-existing on prior HEAD; left out of scope.
- Docs MCP server currently only has `create_document`; P1 extends with `search_files`, `read_document`, `list_sections`, etc.
- Windows case-only dir renames required two-step `mv` (e.g. `Orchestrator → orchestrator_tmp → orchestrator`) because NTFS is case-insensitive but git is case-sensitive — noting here in case future renames hit the same issue.
