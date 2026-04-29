# Plan — Web sub-agent (P3)

## Context

`plan.md` (sibling) P3 calls for a `web` sub-agent that lets Word-PA answer requests requiring fresh, online information. The plan's golden path:

> "write a one-pager on the latest OWASP top 10 — look it up."

The orchestrator currently has no path to the web; the docs MCP only sees local files. Adding `delegate_to_web` unblocks lookup-driven document tasks and follows the same shape proven by P2's `delegate_to_validator`.

The agent does not need new core primitives: `agentLoop`, `mcpClient`, `toolBridge`, `pricing`, and `LocalTool` already exist. Scope is limited to: a new sub-agent directory, a delegate, render hooks, env config, and a small Zod schema.

**Decisions locked in:**

- **Naming:** `web` / `delegate_to_web` (matches `plan.md` lines 36, 72, 102, 148).
- **Search MCP:** Tavily (off-the-shelf, agent-tuned, scored snippets). Spawned via `npx -y tavily-mcp@latest`.
- **Fetch:** no separate fetch MCP in P3. Rely on Tavily's `tavily-extract` tool for full-page reads.
- **Cloud justified:** no viable local web index. The user's "default local" preference is preserved everywhere else.
- **Output format:** strict JSON `{ summary, sources: [{ url, title }] }` (per `plan.md` line 106).
- **Citations downstream:** orchestrator threads `sources[]` from the web delegate's result into the docs delegate input. Docs sub-agent (P1) will emit a `References` section. The web sub-agent itself only returns the structured array — the API shape is fixed now so P1 can consume it cleanly.

## Out of scope

- Docs sub-agent (P1) and its `References` rendering. P3 only fixes the API shape; P1 implements the rendering.
- A separate fetch MCP. Add in P3.5 only if `tavily-extract` proves insufficient.
- Web → validator chaining (covered by existing P2 mechanics; nothing new needed here).
- Memory / scheduler sub-agents (P4 / P5).

## Files to create / modify

**New files**

- `src/subagents/web/agent.ts` — `runWebAgent({ client, query, maxResults? })`. Mirrors `src/subagents/validator/agent.ts` exactly: load prompt from file, env-overridable model with cheap-mini fallback, spawn one MCP client, run `agentLoop`, parse final assistant message into the report schema, errors-as-results.
- `src/subagents/web/prompt.md` — system prompt. Sections: role, hard caps ("at most 3 `tavily-search` calls, at most 2 `tavily-extract` calls"), strategy (refine query if results conflict; dedupe by domain; prefer primary sources), explicit JSON output schema, "exactly one JSON object as final message, no fences, no prose."
- `src/core/jsonExtract.ts` — lift `extractJson` and `lastAssistantText` out of `validator/agent.ts`. Both validator and web import from here. Avoids drift between two near-identical parsers.

**Modified files**

- `src/core/types.ts` — add `webReportSchema` (Zod) + inferred `WebReport` next to `validatorReportSchema`. URL field uses `z.string()` (not `.url()`) to tolerate odd encodings from search results — losing a whole report over one malformed URL is worse than accepting a slightly-off URL string.
- `src/orchestrator/delegates.ts` — add a second `LocalTool` to `buildDelegates()`: `delegate_to_web({ query, maxResults? })`. Args validated via Zod (`query: string`, `maxResults: int 1–10 optional`). `run` calls `runWebAgent`, returns `{ summary, sources, cost, steps, exitReason, ...(parseError ? { parseError } : {}) }`. No changes needed in `orchestrator/index.ts` — the tool list is auto-built.
- `src/subagents/validator/agent.ts` — switch to importing `extractJson` and `lastAssistantText` from `src/core/jsonExtract.ts` once they live there.
- `src/ui/render.ts` — extend `formatToolCall` with a `delegate_to_web` branch (renders `delegate_to_web(query="...", max=N)`); extend `formatToolResult` with a `summarizeWebReport` sibling to `summarizeValidatorReport` that prints `[N sources] <summary truncated> (S steps, C¢)`.
- `.env.example` — add `TAVILY_API_KEY=` (required for the web sub-agent; if empty, delegate returns a clean error result) and `AZURE_OPENAI_WEB_MODEL=` (optional cheap-tier override; falls back to `AZURE_OPENAI_MODEL`).
- `decision-log.md` — append a P3 entry: Tavily over Brave (agent-tuning + extract), no separate fetch MCP, sources schema fixed for P1 consumption.

## Web JSON contract (`WebReport`)

```ts
type WebReport = {
  summary: string;                              // 2–4 sentences, written for a downstream document writer
  sources: Array<{
    url: string;
    title: string;
  }>;
};
```

Verdict-style logic is unnecessary; the report is purely informational. Parse failure path mirrors validator: `tryParseReport` returns `{ ok: false, error }`, which `runWebAgent` surfaces as an `AgentResult` with explanatory `summary`, `parseError`, and no `report` — the orchestrator sees this and reacts (likely tells the user it couldn't search).

## Spawn pattern

```ts
const mcp = await spawnMcpClient("npx", ["-y", "tavily-mcp@latest"], "word-pa-web");
```

`spawnMcpClient` inherits parent env, so `TAVILY_API_KEY` from `.env` (already loaded in `src/index.ts`) is visible to the child. First run pays an `npx` cold-start to download the package; subsequent runs are cached. No `mcp:web` script in `package.json` — we don't own this server.

Pre-flight check at the top of `runWebAgent`: if `process.env.TAVILY_API_KEY` is empty, return immediately with `{ exitReason: "error", summary: "TAVILY_API_KEY not set; web search unavailable." }` — do NOT spawn the MCP. Saves a useless spawn + clearer error to the orchestrator.

## Budgets (v1 defaults)

- Web: `maxSteps = 8`, `maxCostCents = 15`. Higher than validator (6/10) because `tavily-extract` returns can be 5–20k tokens per fetch; two fetches dominate cost. Hard caps in the prompt (3 searches, 2 fetches) are the primary throttle; `maxSteps` is the safety net.
- Model env `AZURE_OPENAI_WEB_MODEL` with fallback to `AZURE_OPENAI_MODEL` then `gpt-5.4-mini` (same chain as validator). Cheap mini is the right tier — the work is summarization, not creative writing.

## Error handling (errors-as-results)

| Failure                                  | Path                                                             |
| ---------------------------------------- | ---------------------------------------------------------------- |
| `TAVILY_API_KEY` missing                 | early return from `runWebAgent` before MCP spawn                 |
| `npx` / MCP spawn fails                  | try/catch around spawn → graceful `AgentResult` with `error`     |
| Tavily API error (bad key / 429 / net)   | MCP returns `isError: true`; routed via `toolBridge` as tool result; agent may retry or give up |
| Final message not JSON / fails Zod       | `tryParseReport` → `parseError`-bearing `AgentResult`            |
| Step / cost cap                          | `agentLoop` returns `exitReason: "step_cap" \| "budget_cap"`    |

No throws escape `runWebAgent`; no throws escape the delegate's `run` (Zod arg-parse failure is the one place it does throw, mirroring validator — orchestrator catches that as a tool-call error).

## Verification

1. **Pre-flight:** add `TAVILY_API_KEY=...` to `.env`. Smoke `npx -y tavily-mcp@latest` from a shell once to confirm the package resolves.
2. **Lint/format:** `npm run lint && npm run format:check` clean.
3. **Golden path (`plan.md` line 148):** `npm start`, prompt: "write a one-pager on the latest OWASP top 10 — look it up. Save to `/tmp/owasp.docx`." Expect a `delegate_to_web(...)` call in the trace, then `create_document(...)`, then a non-empty `.docx`. (References-section rendering is P1; for P3, just confirm `sources[]` is present in the tool result.)
4. **Direct delegation:** "search the web for the latest TC39 stage 4 proposals; give me a 3-bullet summary." Expect a single `delegate_to_web` round-trip, summary + 2–4 sources, cost < 15¢.
5. **No-key error:** clear `TAVILY_API_KEY`, repeat. Tool result is `{ ok: false, error: "TAVILY_API_KEY not set..." }`. Orchestrator surfaces gracefully.
6. **Empty results:** prompt with deliberate gibberish ("search for asdfqwertyuiop2026"). Expect a parsed `WebReport` with empty `sources` and a "no relevant results" summary; no parse failure.
7. **Parse-failure simulation:** edit `prompt.md` locally to remove the JSON-only rule. Expect `parseError` populated, `summary` says "unparseable output: ...".
8. **Budget cap:** temporarily set `MAX_COST_CENTS = 1`. Run any query. Expect `exitReason: "budget_cap"` cleanly.
9. **Inspector smoke (optional):** `npx @modelcontextprotocol/inspector npx -y tavily-mcp@latest` to list its tool surface end-to-end.

## Critical files

- `C:\code\word-pa\src\subagents\validator\agent.ts` — structure to mirror.
- `C:\code\word-pa\src\subagents\validator\prompt.md` — prompt-style template.
- `C:\code\word-pa\src\orchestrator\delegates.ts` — site of new delegate.
- `C:\code\word-pa\src\core\types.ts` — site of `webReportSchema`.
- `C:\code\word-pa\src\ui\render.ts` — render hooks.
- `C:\code\word-pa\plans\plan.md` — P3 spec (lines 102–106, 148).

## Implementation order

1. `src/core/jsonExtract.ts` — lift helpers; update validator import.
2. `webReportSchema` + `WebReport` in `src/core/types.ts`.
3. `src/subagents/web/prompt.md` — full system prompt with hard caps and JSON schema.
4. `src/subagents/web/agent.ts` — `runWebAgent`, modeled on validator.
5. `delegate_to_web` in `src/orchestrator/delegates.ts`.
6. `.env.example` updates; render branches in `src/ui/render.ts`.
7. Manual verification (steps 3–8 above), `decision-log.md` entry.
