# Word-PA — Architecture Plan

Clean re-layout after the exploration branch. Goal: orchestrator with no MCP tools (only local delegation), sub-agents own all MCP tools.

## Principles

- **No agent frameworks.** Hand-rolled loop. MCP is the tool-transport protocol, nothing more.
- **Orchestrator is skinny.** Its only "tools" are in-process delegation functions. It never connects to an MCP server.
- **Sub-agents own MCP.** Each sub-agent spawns exactly the MCP servers it needs, runs its own LLM loop, returns a summary.
- **Errors are tool results**, including MCP transport errors.
- **Every agent has a step + cost budget.** Enforced in `agentLoop`, checked before every model call.
- **Context isolation at every delegate call.** Fresh `messages[]`; only the summary crosses the boundary back up.
- **Prompts live in files**, not string literals.

## Target layout

```
src/
  core/                         # LLM-agnostic primitives
    agentLoop.ts                # think/act/observe, budget enforcement
    mcpClient.ts                # spawn stdio server, listTools, callTool
    toolBridge.ts               # MCP Tool  <->  OpenAI ChatCompletionTool
    pricing.ts                  # tokens -> cents
    types.ts                    # Message, Tool, AgentResult
  orchestrator/
    index.ts                    # LLM loop; tools = local delegate_* fns
    delegates.ts                # delegate_to_docs, _web, _scheduler, _memory
    prompt.md
  subagents/
    docs/                       # search + read + write .docx (combined)
      agent.ts
      prompt.md
    validator/                  # LLM-as-judge over a .docx
      agent.ts
      prompt.md
    web/                        # off-the-shelf search + fetch MCP
      agent.ts
      prompt.md
    scheduler/                  # create / list / cancel schedules
      agent.ts
      prompt.md
    memory/                     # read + write + consolidate memory files
      agent.ts
      prompt.md
  mcp-servers/                  # our own servers (each launchable standalone)
    docs/server.ts
    validator/server.ts
    scheduler/server.ts
    memory/server.ts
  ui/
    cli.ts                      # REPL loop, prompt UI
    render.ts                   # stats, agent indicators
  index.ts                      # entry point
prompts/                        # shared snippets (rubric, style guide)
memory/                         # persisted memory data (JSON / md)
data/
  schedules.jsonl               # persisted schedules
  docs.jsonl                    # record of docs touched
evals/                          # unchanged; LLM-as-judge harness
  cases.json
  judge.ts
  run.ts
```

## Orchestrator

Plain LLM loop, same shape as the sub-agents but with different tools.

- **System prompt:** routes by intent, picks a sub-agent, synthesizes the final reply.
- **Tools (local functions, not MCP):**
  - `delegate_to_docs({ task, inputPath?, outputPath? })`
  - `delegate_to_web({ query, maxResults? })`
  - `delegate_to_scheduler({ action, ... })` — action: `create | list | cancel`
  - `delegate_to_memory({ action, ... })` — action: `read | consolidate`
- **No access to MCP.** If it wants filesystem or web, it goes through a sub-agent.

## Sub-agents

### docs (combined search + read + write)

- **Why combined:** edit flows (read → reason → write) stay inside one context; one MCP server per invocation; smaller orchestrator surface. Loses a little prompt focus — fine.
- **MCP server (`mcp-servers/docs`):**
  - `search_files({ root, query })` — local filesystem search by name + content
  - `read_document({ path })` — metadata + section index
  - `list_sections({ path })`
  - `get_section({ path, heading })`
  - `search_in_document({ path, query })`
  - `write_document({ path, sections })` — fat create
  - `add_heading | add_paragraph | add_table | add_list ({ path, ... })`
- **Extra capability:** on write, sub-agent may call `validate_docx({ path })` — a local delegation to the validator sub-agent (same pattern as orchestrator→sub-agent, one level down). Loop: write → validate → revise if critique → write. Capped by step budget.
- **Returns:** `{ summary, artifactPath?, costCents, stepsUsed }`.

### validator

- LLM-as-judge sub-agent. Given `{ path, originalTask }` it reads the doc (via the docs MCP server, reader tools only) and produces:
  - rubric scores (`task_fulfilled`, `completeness`, `formatting`, `tone`, 1–5)
  - verdict (`pass | revise`)
  - structured critique
- Same prompt doubles as the offline eval judge in `evals/`.
- Cheap model; tight budget.

### web

- Off-the-shelf MCP (Tavily or Brave) + fetch MCP. No custom server.
- Hard caps: max N searches, max M fetches.
- Returns `{ summary, sources: [{ url, title }] }`.

### scheduler (simple, in-process)

- Scope v1: schedules live for the lifetime of the CLI session. No daemon, no OS cron.
- **MCP server (`mcp-servers/scheduler`):**
  - `create_schedule({ whenIso, kind, payload })` — kind: `reminder | run_task`
  - `list_schedules()`
  - `cancel_schedule({ id })`
- A tiny in-process timer wakes on due schedules and surfaces them to the CLI (reminder) or dispatches a task back through the orchestrator (run_task). Persist to `data/schedules.jsonl` so a later session can see what was set, even if v1 doesn't auto-restore timers.
- v2 follow-up: survive restart / OS-level trigger.

### memory (consolidation)

- Files in `memory/` (JSON / markdown). On-demand only — orchestrator delegates `consolidate` when it decides to.
- **MCP server (`mcp-servers/memory`):**
  - `read_memory({ topic? })`
  - `write_memory({ name, type, body })` — type: `user | feedback | project | reference`
  - `list_memory()`
  - `delete_memory({ name })`
- Sub-agent's job on `consolidate`: read recent conversation (passed in by orchestrator), diff against existing memory, write new / update / drop stale entries. Returns a short summary of what changed.

## Shared core

- `agentLoop({ system, tools, mcpClients, messages, maxSteps, maxUsdCents })`
  - Builds the unified tool list from delegate fns + MCP clients.
  - Streams through think → act (OpenAI or MCP) → observe.
  - Budget check before every model call.
  - All errors become `{ ok: false, error }` tool results.
- `pricing.ts`: per-model cents/token table. One source of truth.
- `types.ts`: `Message`, `Tool`, `AgentResult = { summary, artifactPath?, costCents, stepsUsed }`. Azure SDK and MCP SDK types never leak past `core/`.

## Implementation phases

Each phase ends with something demonstrable; stop and re-evaluate between phases.

**P0 — carve out `core/`.** Move `src/agent/*` into `src/core/`, rename `mainAgent` → `orchestrator/index.ts`, delete calculator / smoke-test / Tokenizer. Verify existing loop still runs end-to-end.

**P1 — docs sub-agent + docs MCP server.** Combined search/read/write. Orchestrator gets `delegate_to_docs`. Golden path: "create a one-pager on X at /tmp/x.docx" and "summarize /tmp/x.docx".

**P2 — validator sub-agent.** Wire docs → validator loop. Measure: does revise-loop improve outputs vs. no-loop on 3 hand-picked cases?

**P3 — web sub-agent.** Wire off-the-shelf MCP; `delegate_to_web` in orchestrator. Golden path: "write a one-pager on the latest OWASP top 10 — look it up."

**P4 — memory sub-agent.** Read/write/consolidate. Orchestrator calls `consolidate` explicitly (no auto-trigger in v1).

**P5 — scheduler sub-agent.** In-process timers only. Golden path: "remind me in 30 seconds to check the proposal" surfaces a reminder mid-REPL.

**P6 — evals.** LLM-as-judge harness in `evals/`, reusing the validator prompt. Run 10 cases × 3, report against spec gates.

**P7 — polish.** Context compaction in `agentLoop`, CLI indicators, session log, README with standalone MCP server launch instructions.

## Open items

- **Model tiering:** cheap model (mini) for validator / memory-consolidator / compaction; capable model for orchestrator + docs. Revisit after P2.
- **docs tool granularity:** start fat (`write_document(sections)`), add the small `add_*` tools only if the model struggles with incremental edits.
- **Scheduler persistence:** decide whether v1 reloads `schedules.jsonl` on startup or treats it as log-only.
- **Validator feedback format:** strict JSON (easier to parse) vs. markdown critique (easier for the writer to act on). Pick during P2.
