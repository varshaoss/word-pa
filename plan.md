# Word-PA — 2-Week Learning & Implementation Plan

Two parallel tracks: **Learn** (concepts to internalize) and **Build** (what ships each day). Order is chosen so each build step forces you to exercise the concept you just learned.

Current baseline: `src/index.ts` is a single-shot Azure OpenAI chat completion with `prompt()` input. Everything below extends from there.

**Transport decision:** sub-agent tools live behind **local stdio MCP servers** we build ourselves (`word-writer-mcp`, `word-reader-mcp`). The agent loop still runs against the Azure OpenAI tool-calling API — MCP is the layer underneath, for where the tools are hosted and how they're discovered. Not an agent framework.

---

## Guiding principles (from the spec, adapted for MCP)

- **No agent frameworks.** MCP is a protocol, not a framework — we still hand-build the agent loop and the think→act→observe cycle.
- **Tool execution is out-of-process.** Orchestrator/sub-agents speak JSON-RPC over stdio to MCP servers. That's the whole boundary.
- **Errors as tool results**, never thrown out of the loop. Includes MCP transport errors (server crashed, timeout).
- **Every agent has a step + cost budget.** Enforced in the loop.
- **Sub-agents run in isolated contexts.** Only summaries return. Each sub-agent connects only to the MCP servers it needs.
- **LLM-agnostic core.** Keep the loop free of Azure-specific types; the MCP-client adapter is also swappable.

---

## Repo layout we're aiming at

```
src/
  agent/
    loop.ts              # generic agent loop (think/act/observe, budgets)
    mcpClient.ts         # spawns stdio servers, list_tools, call_tool
    toolBridge.ts        # Azure OpenAI tool-schema <-> MCP tool-schema
    pricing.ts           # tokens -> cents
  agents/
    orchestrator.ts
    wordWriter.ts        # sub-agent: LLM loop wired to word-writer-mcp
    documentReader.ts    # sub-agent: LLM loop wired to word-reader-mcp
    webSearch.ts         # sub-agent: wired to off-the-shelf search MCP
  mcp-servers/
    word-writer/         # our own MCP server, own entry point
      server.ts
    word-reader/         # our own MCP server, own entry point
      server.ts
  memory/                # plain JSON files, in-process (no MCP for v1)
  prompts/               # *.md prompt files
  index.ts               # CLI entry
evals/
  cases.json
  judge.ts
  run.ts
```

We'll use the official **`@modelcontextprotocol/sdk`** for both server and client sides — it handles JSON-RPC framing so we can focus on tool semantics, not transport plumbing.

---

## Week 1 — Foundations: MCP, agent loop, our two docx servers

### Day 1 (Mon) — MCP protocol + stdio client

**Learn**
- MCP message shapes: `initialize`, `tools/list`, `tools/call`; JSON-RPC over stdio framing (content-length headers).
- Server capabilities vs. client capabilities. Why stdio (not HTTP) for local process-per-capability.
- How `@modelcontextprotocol/sdk` exposes both sides.

**Build**
- `src/agent/mcpClient.ts`: `spawn(command, args) → { listTools(), callTool(name, args), close() }`.
- A throwaway `mcp-servers/hello/server.ts` with one tool (`echo`) to prove the round-trip without bringing docx into it.
- Smoke test: spawn → list → call → result printed → close cleanly.

**Done when:** the hello server, launched as a child process, answers `echo` calls from the client with proper shutdown on SIGTERM.

### Day 2 (Tue) — Agent loop bridging Azure OpenAI ↔ MCP

**Learn**
- OpenAI tool-use protocol: `tools` parameter, `tool_calls` on assistant messages, `role: "tool"` response messages, `tool_call_id` wiring.
- The *bridge*: MCP tool schemas aren't identical to OpenAI's `function` schemas. You translate once per connection.
- Termination conditions: no more tool calls, step cap hit, cost cap hit.

**Build**
- `src/agent/toolBridge.ts`: convert MCP `Tool` → OpenAI `ChatCompletionTool`, and route an OpenAI `tool_call` → `mcpClient.callTool`.
- `src/agent/loop.ts`: `runAgent({ system, mcpClients[], messages, maxSteps, maxUsdCents })`. Aggregates tools from all connected MCP clients.
- Track `usage` from every response; convert to cents with a per-model rate table in `pricing.ts`.
- Wrap every MCP call so transport errors + server-returned errors both become `{ ok: false, error }` tool results.

**Done when:** a hello-server tool that always throws doesn't crash the loop — the agent sees the error, and the step cap reliably stops a runaway loop.

### Day 3 (Wed) — `word-writer-mcp` server

**Learn**
- `.docx` is a zip of XML. Use the `docx` npm package (pure JS, Bun-compatible) for writing.
- Tool granularity tradeoff: one fat `create_document({ sections })` is simpler for the LLM; many small `add_*` tools give finer control. Start with the fat tool plus a couple of modifiers.

**Build**
- `src/mcp-servers/word-writer/server.ts` — registered tools:
  - `create_document({ path, sections })` — sections: `[{ type: "heading"|"paragraph"|"table"|"list", ... }]`
  - `add_heading({ path, level, text })`
  - `add_paragraph({ path, text, style? })`
  - `add_table({ path, rows })`
  - `add_list({ path, items, ordered })`
- `bun run src/mcp-servers/word-writer/server.ts` should launch a valid stdio MCP server.
- Direct test via the Day-1 client (no LLM in the loop yet).

**Done when:** calling `create_document` with a realistic sections payload produces a `.docx` you'd show a colleague.

### Day 4 (Thu) — `word-reader-mcp` server

**Learn**
- Parsing `.docx` back to structured form. `mammoth` for text+basic structure is simplest; `docx` library has a parse path for higher fidelity. Pick simplicity for v1.
- Why the reader returns a *summary* / section slice, not the whole doc — keeps the sub-agent's summary back to the orchestrator small.

**Build**
- `src/mcp-servers/word-reader/server.ts` — registered tools:
  - `read_document({ path })` — returns metadata + section index (not full text).
  - `list_sections({ path })`
  - `get_section({ path, heading })`
  - `search_in_document({ path, query })` — full-text search, returns matching snippets with section context.
- Direct test via Day-1 client on the doc produced Day 3.

**Done when:** you can list sections of the Day-3 proposal and pull a specific section by heading; `search_in_document` returns sensible snippets.

### Day 5 (Fri) — File-based memory + first sub-agent wiring

**Learn**
- Memory is "files the orchestrator reads at startup, writes on change." No MCP server for v1 — the ceremony isn't worth it.
- Sub-agent pattern: Word Writer is its own LLM loop (its own `messages[]`, own budget) that connects only to `word-writer-mcp`. It doesn't know about the reader server.

**Build**
- `src/memory/` with `preferences.json`, `templates/`, `documents.jsonl`.
- `src/agents/wordWriter.ts`: spawns `word-writer-mcp`, runs `runAgent` with a writer-focused system prompt, returns `{ summary, artifactPath, costCents, stepsUsed }`.
- `src/agents/documentReader.ts`: same pattern, connected to `word-reader-mcp`.
- CLI shortcuts to invoke each sub-agent directly (pre-orchestrator): `word-pa write "<desc>"`, `word-pa read <path> "<q>"`.

**Done when:** "create a one-page project proposal for migrating to PostgreSQL" routed through the writer sub-agent produces a good doc; "what's the timeline?" on that doc via the reader sub-agent returns a crisp answer. Preferences set in one session are visible in the next.

### Weekend — optional catch-up / reading

- Skim Anthropic's "Building effective agents" post and the MCP spec (`tools/*` section) again, now that you've implemented both sides.
- Finish Day 5 if behind. Week 2 assumes both sub-agents work end-to-end against their MCP servers.

---

## Week 2 — Orchestration, research, evals, polish

### Day 6 (Mon) — Orchestrator + context isolation

**Learn**
- Context isolation is a *pattern*, not a library feature: the orchestrator spawns sub-agents with `messages: []` and keeps only the returned summary.
- The orchestrator's toolset stays tiny (~5 delegation tools) — it does **not** connect to the docx MCP servers directly. Only sub-agents do.

**Build**
- `src/agents/orchestrator.ts`. Its tools are *local TS functions* (not MCP): `delegate_to_writer`, `delegate_to_reader`, `delegate_to_web` (stub today), `get_preference`, `save_document_record`.
- Each `delegate_*`: builds fresh message array, spawns the sub-agent (which spawns its MCP server), runs `runAgent` with the sub-agent's budget, tears down the MCP process cleanly, returns `{ summary, artifactPath?, costCents, stepsUsed }`.
- Replace Day-5 direct CLI with `word-pa chat` → orchestrator.

**Done when:** "read /tmp/report.docx and create a shorter version at /tmp/short.docx" triggers reader → writer in sequence, the orchestrator never sees the full doc text, and every spawned MCP process exits cleanly.

### Day 7 (Tue) — Edit flow (read + write in one request)

**Learn**
- The edit problem: read → decide changes → write back without trashing unrelated structure. For v1, "read → model rewrites → write new file" is acceptable; preserving exact original formatting is v2.

**Build**
- Orchestrator tool `edit_document({ inputPath, outputPath, instruction })` chaining reader → writer internally.
- Golden path: "make the executive summary shorter" on a real doc.

**Done when:** the requested change happened and the rest is still recognizably the same document.

### Day 8 (Wed) — Web Search via off-the-shelf MCP

**Learn**
- Off-the-shelf MCP servers (Tavily MCP, Brave Search MCP, fetch MCP) plug into the same `mcpClient.ts` as ours. That's the point of a protocol.
- Why we don't hand-roll this one: custom-MCP learning should stay focused on docx.

**Build**
- `src/agents/webSearch.ts`: connects to chosen search MCP (Tavily or Brave) + fetch MCP.
- Hard caps: max N searches, max M fetches per invocation.
- Returns `{ summary, sources: [{ url, title }] }`.
- Orchestrator `delegate_to_web` wired up.

**Done when:** "write a one-pager on the latest OWASP top 10 — look it up" produces a doc with cited sources.

### Day 9 (Thu) — Context compaction + budgets everywhere

**Learn**
- Compaction = summarize old turns into a single system-style message when the array gets large. Different from truncation (which silently drops info).
- Budget checks live in `runAgent`, *before* every model call, not after.

**Build**
- `compactHistory(messages)` helper: keeps system + last K turns, summarizes the rest via a cheap model call.
- Trigger when token estimate > 70% of context window.
- Audit: every agent has `maxSteps` and `maxUsdCents`; every MCP server has a spawn timeout and graceful shutdown path.

**Done when:** long chat sessions don't blow up on context; a runaway tool-call loop dies at the step cap with a clear message; a crashed MCP server is reported as a tool error, not an uncaught exception.

### Day 10 (Fri) — LLM-as-a-judge eval harness

**Learn**
- The judge is just another agent loop: given `(task, output, rubric)` → structured scores. Same prompt works at runtime (reflection, v2) and offline (eval).
- Run each case 3× and take the median — LLM variance is real.

**Build**
- `evals/cases.json` — 10 cases covering create/read/edit/improve (per spec §Success Criteria).
- `evals/judge.ts` — rubric scoring `task_fulfilled`, `completeness`, `formatting`, `tone` (1–5), verdict `pass|revise`.
- `evals/run.ts` — run all cases 3× through the orchestrator, write `evals/results/<timestamp>.json`.
- Plain-text report showing per-dimension averages against spec gates (≥4.0 avg, no dim <3.5, no case <3.0).

**Done when:** `bun run evals/run.ts` tells you whether the system meets the spec's quality gates.

### Days 11–12 (weekend / buffer) — slack, polish, stretch

**Must-do if behind:** finish whichever day slipped. Evals (Day 10) are the most important to actually run — they're how you know if you're done.

**Polish (pick what hurts most):**
- CLI UX (colors, "which agent/server is talking" indicator, per-turn cost).
- Session log file with every MCP call + tool result.
- README: setup, `.env` template, example transcripts, how to launch each MCP server standalone (so Claude Desktop could use them).

**Stretch (only if green on the gates):**
- Reflection Agent (spec v2) — same judge prompt, orchestrator uses verdict to decide whether to re-invoke.
- Promote memory to its own `memory-mcp` server (now the ceremony might be worth it).
- Saved templates flow (create, save, reuse).
- Session resumability (persist orchestrator messages, reload on `--resume`).

---

## Cross-cutting

- **Cost rate table** in `src/agent/pricing.ts`. Tokens × rate → cents. Update on model switch.
- **Model tiering**: cheap model (mini) for judge, web summarizer, compaction; capable model for orchestrator + writer. Decide Day 2, revisit after Day 10 evals.
- **Type discipline**: one `Tool` type (MCP-shaped), one `AgentResult`, one `Message`. Don't let Azure SDK or MCP SDK types leak past `src/agent/`.
- **Prompts as files**, not string literals: `src/prompts/orchestrator.md`, `src/prompts/word-writer.md`, etc.
- **Our MCP servers should be launchable standalone** (Claude Desktop can register them). Worth keeping as a design constraint from Day 3.

## Learning-outcome checklist

By end of Week 2 you should be able to explain, from your own code:
- [ ] The MCP stdio handshake and how `tools/list` / `tools/call` flow
- [ ] How an Azure OpenAI `tool_call` gets bridged to an MCP `callTool`
- [ ] How a raw agent loop terminates and why
- [ ] What context isolation *actually* means in code
- [ ] Why sub-agent summaries, not transcripts, return to the orchestrator
- [ ] How the same judge prompt serves reflection and offline evals
- [ ] Where each $0.01 of a session was spent

If you can't, the week isn't done regardless of what the evals say.
