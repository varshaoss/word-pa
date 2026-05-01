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

## 2026-05-01 — Interview mode (orchestrator-level)

**What:** New `src/orchestrator/interview/` module with a per-doc-type schema registry (PRD only in v1), an interviewer system prompt template, and graduation detection. New REPL slash commands: `/interview` (list types), `/interview <type>` (enter mode), `/interview cancel` (exit without writing). On enter, `messageHistory[0]` is swapped to a schema-rendered interviewer prompt and a synthetic "Begin the interview." user message is appended so the model produces the first question on the next turn. Each turn snapshots `messageHistory.length` before running and, after running, scans the appended messages for a successful `create_document` tool result; if found, the original system prompt is restored and interview state is cleared.

**Why:** Interviewing the user multi-turn is a dialogue with the human, not a closed sub-agent loop, so the natural home is the orchestrator's REPL — not a new sub-agent (which return summaries and can't speak to the user mid-execution). Schemas anchor the model to a checklist (audience, problem, metrics, scope, risks for PRD) so it doesn't graduate too early or ramble forever. The graduation tool is the existing `create_document` MCP tool — no new MCP work, no new sub-agents, no `core/` changes. Confirmation ("ship it?") is prompt-driven rather than a code-side gate, on the principle that prompt failures should be fixed in the prompt.

**Follow-ups:**

- Add more schema types: post-mortem, design-doc, weekly-review. Same shape; ~30 lines per type.
- Wire the validator sub-agent in post-graduation as an optional critic loop (write → validate → revise once if `verdict === "revise"`).
- Resume an abandoned interview from the conversation transcript (currently a `/interview cancel` is terminal).
- Decide whether interview mode should restrict the available tool surface (currently keeps all delegates; the prompt asks the model to use them sparingly).

---

## 2026-05-01 — Orchestrator context compaction

**What:** New `src/core/compaction.ts` (`shouldCompact`, `compactHistory`) plus `src/core/compaction.prompt.md`. Wired into `src/orchestrator/orchestratorAgent.ts`: after each successful turn, if the last observed `usage.promptTokens` ≥ `COMPACTION_THRESHOLD_TOKENS` (default 90 000) and there are at least `COMPACTION_KEEP_LAST_TURNS + 2` user turns in history, the slice between the system prompt and the last K turns is summarized by a (possibly cheaper) model and replaced with a single `user` message tagged "Prior conversation summary". The summarization cost is rolled into session `stats.costCents`. Compaction failure logs a warning and leaves history intact. New env vars: `AZURE_OPENAI_COMPACTION_MODEL` (falls back to `AZURE_OPENAI_MODEL`), `COMPACTION_THRESHOLD_TOKENS`, `COMPACTION_KEEP_LAST_TURNS`.

**Why:** `messageHistory` was unbounded across REPL turns — long sessions would eventually exceed the model's effective context window, re-bill the same tokens turn after turn, and fragment prompt caching. Sub-agents already isolate their context per call, so the orchestrator REPL is the only surface that grew. Cutting at user-turn boundaries (rather than mid-turn inside `agentLoop`) avoids orphaned `tool_calls ↔ tool` pairings that would 400 from the API. Token-based trigger uses the actual `promptTokens` Azure billed for the last step — no separate tokenizer needed and it adapts to tool-result bloat. Mid-loop compaction inside `agentLoop` (P7's original framing in `plans/plan.md`) is deferred: the budget caps already bound any single sub-agent's context, and the win-to-complexity ratio is better at the orchestrator layer.

**Follow-ups:**

- Mid-loop compaction in `agentLoop` if a real sub-agent run ever blows context inside its step cap (none observed yet).
- A `/compact` slash command for explicit user-triggered compaction; v1 is automatic-only.
- Per-tool result size cap as a cheaper, complementary lever — would shrink history without an LLM round-trip and is orthogonal to summarization.
- The summary message uses `role: "user"` to stay clear of strict tool-call-pairing rules; revisit if a multi-summary sequence ever needs to coexist with the system prompt convention.

---

## 2026-05-01 — Conversation transcripts auto-saved per session

**What:** New `src/orchestrator/conversationLog.ts` opens `memory/conversations/session-<ISO>.md` at REPL startup and appends new messages after every turn. System messages, tool messages, and tool-call-only assistant turns are filtered out — the transcript is human-readable conversation only (`## user` / `## assistant` blocks). Path resolves under `MEMORY_DIR ?? "./memory"`. Filename is Windows-safe (colons replaced with hyphens). Wired into `mainAgentLoop` in `orchestrator/orchestratorAgent.ts`: log opened once, appended after each `runOrchestratorTurn` (success or error), failures warn but don't abort the session.

**Why:** Per-session transcripts give the user a durable, grep-able record of what the agent did — separately from the `style|source|structure|activity` memory entries written by `delegate_to_memory`. Per-turn append (rather than save-on-exit) survives crashes and process kills. No recall path yet — write-only by design; a future feature can read these files for session-resume or summarization. Stored under `memory/conversations/` so it shares the project-memory home; the sub-directory keeps it outside the memory MCP's view (which only scans top-level `memory/<name>.md`).

**Follow-ups:**

- Consider redacting / size-capping if transcripts ever ingest sensitive content. v1 stores everything verbatim.
- No rotation / cleanup. Sessions accumulate; user manages disk.
- `delegate_to_memory({ action: "consolidate" })` could optionally read the latest transcript for context — defer until consolidation proves to need it.

---

## 2026-05-01 — Memory sub-agent (P4)

**What:** Shipped the P4 memory sub-agent. New: `src/mcp-servers/memory/server.ts` (MCP server with `list_memory`, `read_memory`, `write_memory`, `delete_memory`; YAML frontmatter + body in plain markdown; `MEMORY.md` index; path resolves from `MEMORY_DIR ?? "./memory"`), `src/subagents/memory/{memoryAgent.ts,prompt.md}` (`runMemoryAgent({ action, topic?, context? })` — two action modes `read` / `consolidate`; budget `maxSteps=8 / maxCostCents=10`), `memory/.gitkeep`, `mcp:memory` script in `package.json`. Modified: `src/orchestrator/delegates.ts` adds `delegate_to_memory`; `src/orchestrator/prompt.md` documents when to call each action; `MEMORY_DIR` is forwarded explicitly to the child MCP because `StdioClientTransport` only forwards a small allowlist by default. The sub-agent's final assistant message _is_ the result — no Zod report schema (unlike validator/web/files); `read` returns recalled bodies, `consolidate` returns a short bullet list of changes.

**Why:** P4 in `plans/plan.md` calls for project-level memory persisted across CLI sessions. The user refined the type taxonomy from plan.md's generic `user | feedback | project | reference` to four work-product-shaped types: `style` (formatting/voice), `source` (research references actually used), `structure` (document/section templates), `activity` (log of completed work). Markdown files over a vector store keeps things local-first, transparent, and editable by hand — matches the `default local over cloud` preference and Claude Code's own auto-memory pattern. On-demand consolidate (no auto-trigger on token/turn thresholds) keeps memory writes intentional; auto-trigger is deferred to v2 if recall accuracy proves to be the bottleneck. No Zod schema because the sub-agent's job for `read` is to _be_ the recall channel — wrapping bodies in JSON would only force a parse-and-unwrap step in the orchestrator. See `plans/plan-memory.md`.

**Follow-ups:**

- Out of scope this round: vector recall layer (add only if `read_memory` falls short on real workloads); cross-project memory; auto-consolidation on a turn/token threshold; embedded provenance links from `source` entries to the docs they grounded (the docs sub-agent in P1 will weave `delegate_to_web`'s `sources[]` directly anyway).
- Whether `memory/<entry>.md` files are committed to git is left to the user — `.gitkeep` only ensures the directory exists. Consider a project decision once the first non-trivial entries land.
- No `formatToolCall` / `summarizeMemoryReport` branch in `src/ui/render.ts` yet — the current generic tool render is fine for v1; revisit if the trace becomes hard to scan.
- Schema-version concern: if the type taxonomy changes (e.g. add a `decision` type), existing entries with the old set of types will fail `parseEntryFile`. Current strategy: just add the new type to `TYPES` and old entries continue to validate. Removing a type would force a one-shot rename pass — defer until needed.

---

## 2026-04-29 — Files MCP + file-search sub-agent (hybrid local search)

**What:** Shipped a standalone `mcp-servers/files/` server with hybrid lexical + semantic search over the user's project files, plus the file-search sub-agent that owns the MCP lifecycle. Storage is one SQLite DB at `<primary-root>/.word-pa/index.db` with `fts5` (porter+unicode61 tokenizer) for lexical and `vec0` (from `sqlite-vec`) for vectors. Embeddings are local — `@xenova/transformers` running ONNX `Xenova/bge-small-en-v1.5` (384-d, quantized, cached under `.word-pa/models/`). Indexer walks roots respecting `.gitignore` via the `ignore` package, skips `node_modules`/`.git`/`.word-pa`/etc., handles `.md|.markdown|.txt|.docx`, chunks markdown by H1/H2 with sliding-window overlap, embeds in batch, transactionally upserts files + chunks + fts + vec. Server tools: `add_root`, `list_roots`, `lexical_search` (FTS5 BM25), `semantic_search` (vec KNN), `hybrid_search` (RRF k=60, fused in JS not SQL), `list_files` (glob over indexed paths), `read_file` (markdown for `.docx` via shared `core/markdown.ts`), `index_status` (counts + sqlite-vec version + stale count), `reindex`. The orchestrator's LLM never sees these tools directly — only `delegate_to_files({ query })` is exposed; the sub-agent runs an LLM loop scoped to the search-side tools and returns `{ summary, sources: [{ path, snippet?, score? }] }` parsed via `filesReportSchema`. The MCP client is held in `subagents/files/client.ts` as a lazy session-scoped singleton (one process per session, one model load); the same module exports `addRoot()` for the `/add-dir` REPL slash command (no LLM round-trip). New: `src/mcp-servers/files/{server,db,indexer,chunker,search,embedder}.ts`, `src/core/markdown.ts` (extracted from docs server), `src/orchestrator/state.ts` (in-memory roots registry), `src/subagents/files/{fileSearchAgent.ts,client.ts,prompt.md}`, `src/orchestrator/prompt.md` (orchestrator system prompt extracted from inline). Renamed: `orchestrator/index.ts` → `orchestrator/orchestratorAgent.ts`; sub-agent `agent.ts` → `validatorAgent.ts` / `webAgent.ts` / `fileSearchAgent.ts`. Modified: `src/orchestrator/orchestratorAgent.ts` adds `parseSlashCommand` with `/add-dir`, `/roots`, `/exit` (replaces `isExitCommand`); `src/orchestrator/delegates.ts` adds `delegate_to_files`; `src/index.ts` spawns only the docs MCP, sets `WORD_PA_PRIMARY_ROOT` env, calls `disposeFilesMcp()` at shutdown. `.env.example` adds `EMBEDDING_MODEL`, `FILES_INDEX_MAX_MB`, optional `AZURE_OPENAI_FILES_MODEL`. `.gitignore` excludes `.word-pa/`. New `mcp:files` script.

**Why:** `plans/plan.md` had a stub `search_files` tool under the docs MCP, but search is heavy enough (sqlite-vec extension, ONNX model, indexer state) to deserve its own server — and other sub-agents (validator, future memory) can reuse it without inheriting docs-write tools. Pulled `htmlToMarkdown` + `docxToMarkdown` into `core/markdown.ts` so the docs MCP and the files MCP share the same .docx → md conversion. Picked SQLite over LanceDB/Chroma/Qdrant: one file, one process, FTS5 + vec0 in the same DB, hybrid in one SQL or one JS fuse. Picked transformers.js over Ollama or Azure embeddings: zero external service requirement, matches "local first" preference, ~130 MB cold-download amortized across the project's lifetime. Hybrid via RRF is fused in JS rather than a single SQL with two CTEs — the JS path is clearer to read, easier to debug, and the perf delta on N≤500 results is irrelevant. F0 explicitly verified `sqlite-vec` loads under `bun:sqlite` on Windows before further work; the Windows x64 binary ships in the npm package's optional deps and `vec_version()` returned cleanly. Porter stemming on FTS5 was added after F3 smoke tests showed `cookie` not matching `cookies`. The files MCP was originally held by the orchestrator with a `combineMcpClients` helper; pulled into the sub-agent module (and helper deleted) after it became clear the orchestrator shouldn't know about it at all — matches plan.md "skinny orchestrator" intent. The lazy-singleton pattern (rather than per-call spawn like validator/web) is the pragmatic deviation: a fresh spawn per `delegate_to_files` would re-pay the ~5 s ONNX model load each call. See `plans/plan-files.md` for the phased plan.

**Follow-ups:**

- Out of scope this round: PDF and source-code chunking; file watcher; persistence of `/add-dir` roots across sessions; cross-encoder reranker on top of RRF; nested `.gitignore` (currently only the root one is read).
- Schema migrations: changing the embedding model or FTS tokenizer requires nuking `.word-pa/index.db`. Add a `schema_version` row + auto-rebuild when a v1.1 model swap is on the table.
- First-run model download (~130 MB) is logged to stderr at 10% buckets. Consider a one-shot `prefetch-model` command so the first user query doesn't pay the download tax.
- Docs sub-agent (P1) still open. When it ships, move the docs MCP spawn out of `src/index.ts` into the sub-agent (mirroring what we did for files), and plumb roots from `orchestrator/state.ts` into its delegate args.

---

## 2026-04-29 — Web sub-agent (P3)

**What:** Shipped the P3 web research sub-agent. New: `src/subagents/web/{agent.ts,prompt.md}` (`runWebAgent({ query, maxResults? })` — spawns Tavily MCP via `npx -y tavily-mcp@latest`, runs `agentLoop`, parses strict JSON `{ summary, sources: [{ url, title }] }`), `src/core/jsonExtract.ts` (lifted `extractJson` + `lastAssistantText` out of validator so both sub-agents share one parser), `webReportSchema` + `WebReport` in `src/core/types.ts`. Modified: `src/orchestrator/delegates.ts` adds `delegate_to_web`; `src/ui/render.ts` adds `formatToolCall` + `summarizeWebReport` branches; `.env.example` adds `TAVILY_API_KEY` and optional `AZURE_OPENAI_WEB_MODEL`. Budget: `maxSteps=8`, `maxCostCents=15` (higher than validator's 6/10 because `tavily-extract` returns can dominate token cost). Hard caps in the prompt: 3 searches, 2 fetches.

**Why:** P3 in `plans/plan.md` calls for off-the-shelf search + fetch MCP, no custom server. Picked Tavily over Brave because it's agent-tuned (relevance-scored summarized results) and bundles `tavily-extract`, which collapses search+fetch into one MCP server — no second child process needed in v1. Cloud is justified here despite the user's "default local" rule because there is no viable local web index; local-over-cloud is preserved everywhere else. Pre-flight `TAVILY_API_KEY` check returns a clean error result before spawning the MCP. Errors-as-results throughout: missing key, MCP spawn failure, parse failures, and budget cap all surface as tool results, not exceptions. Output schema `{ summary, sources }` is fixed now so the docs sub-agent (P1) can consume `sources[]` directly into a References section without API churn. See `plans/plan-web.md`.

**Follow-ups:**

- Citation pass-through: when the docs sub-agent (P1) ships, it should accept `sources[]` and emit a "References" section so web-derived documents preserve provenance.
- Add a separate fetch MCP (e.g. `@kazuph/mcp-fetch`) only if `tavily-extract` proves insufficient for paywalled / JS-heavy pages.
- Rate-limit handling: detect Tavily 429s in the MCP error result and surface a friendlier `exitReason`.
- First run pays an `npx` cold-start to download `tavily-mcp`; subsequent runs are cached. Document in README when one exists.

---

## 2026-04-24 — Validator sub-agent (P2) + agentLoop primitive

**What:** Shipped the P2 validator sub-agent as the first sub-agent in the new architecture, plus the minimum scaffolding it forced into existence. New: `src/core/agentLoop.ts` (generic think/act/observe with cost budget + event hooks), `src/core/types.ts` (`Tool`, `AgentResult`, `ValidatorReport` + Zod schema), `src/core/pricing.ts` (per-model cents/token table), `src/subagents/validator/{agent.ts,prompt.md}` (LLM-as-judge with strict JSON output), `src/orchestrator/delegates.ts` (`delegate_to_validator` local tool), read tools on the docs MCP server (`read_document`, `list_sections`, `get_section`). `toolBridge.ts` now dispatches both MCP and local tools from one unified tool list. Orchestrator was refactored to consume `agentLoop` via event callbacks; UI behavior is unchanged. Added `mammoth` dep for .docx → HTML parsing; fixed the pre-existing `CustomToolCall` tsc error in the orchestrator while touching the file.

**Why:** P2 in `plans/plan.md` called for an LLM-as-judge validator but implementing it cleanly required deciding what "sub-agent" means in this codebase. Rather than building the full docs sub-agent (P1) first, we shipped only the minimum primitives the validator needs and wired it as a standalone `delegate_to_validator` from the orchestrator. Strict JSON output (rubric scores + verdict + structured critique) so the same prompt can power the offline eval judge in P6. Errors-as-results throughout: parse failures, bad paths, and budget cap all surface to the caller as tool results rather than exceptions. See `plans/plan-validator.md` for the full design.

**Follow-ups:**

- Docs sub-agent (P1) still open; once built, it should embed a write → validate → revise loop that calls the validator internally.
- Model tiering: validator currently falls back to orchestrator's model. Plug a dedicated cheap mini deployment into `AZURE_OPENAI_VALIDATOR_MODEL`.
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
