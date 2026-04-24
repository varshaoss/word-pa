# Word-PA

An AI personal assistant that creates Microsoft Word documents from natural-language requests. Built from scratch as a multi-agent learning project — **no agent frameworks**, raw LLM calls + structured tool use + MCP over stdio.

> *"Write a project proposal for migrating to PostgreSQL, save to ./out/proposal.docx."*
> → produces a formatted `.docx` with headings, paragraphs, tables, and lists.

---

## What works today

- **Create** Word documents from natural-language descriptions
- **Inline styling** — bold / italic / underline / strike on any text run (paragraphs and headings)
- **Streaming** LLM responses with per-turn narration before tool calls
- **Markdown-rendered** final replies (bold, bullets, tables) in the terminal
- **Sub-agent pattern** with isolated context — writer sub-agent implemented
- **Compact tool-call UI** — no JSON walls, human-readable `→`/`←` lines
- **Schema-validated tool inputs** via zod
- **Graceful tool failures** — errors flow back as tool results, never crash the loop

---

## Architecture

```
   USER
     │
     ▼
  ┌──────────────────────────┐
  │  CHAT SHELL (REPL)       │   src/Orchestrator/mainAgent.ts
  └────────────┬─────────────┘
               │
               ▼
  ┌──────────────────────────┐
  │  AGENT LOOP (runAgent)   │   src/agent/loop.ts
  │  think → act → observe   │
  └────────────┬─────────────┘
               │
        ┌──────┴─────────┐
        ▼                ▼
  Azure OpenAI      MCP CLIENT        src/agent/mcpClient.ts
   (the brain)           │
                         ▼
                  ┌──────────────────────┐
                  │  WORD-WRITER SERVER  │  src/mcp-servers/word-writer/server.ts
                  │  (uses `docx` lib)   │
                  └──────────┬───────────┘
                             ▼
                        .docx file
```

**Sub-agents** are just `runAgent` with `silent: true` and a fresh `messages[]`. See `src/agents/wordWriter.ts`.

---

## Quickstart

### Prerequisites
- [Bun](https://bun.sh) runtime (install: `npm install -g bun`)
- An Azure OpenAI resource with a deployed model

### Setup

```bash
npm install
cp .env.example .env
# then edit .env:
#   AZURE_OPENAI_API_KEY
#   AZURE_OPENAI_ENDPOINT
#   AZURE_OPENAI_DEPLOYMENT
#   OPENAI_API_VERSION
```

### Three ways to run

**1. Interactive chat (main entry)**
```bash
npm start
```
Type a request. Exit with `/exit`.

**2. Writer sub-agent (one-shot, no chat)**
```bash
npm run agent:writer -- "Write a cover letter for a Python developer. Save to ./out/letter.docx."
```
Task in → one-sentence summary out. Demonstrates the sub-agent pattern.

**3. Direct MCP tool test (no LLM)**
```bash
npm run mcp:writer-smoke
```
Exercises the word-writer MCP server through the client directly. Useful for debugging tool-level issues.

---

## Project layout

```
src/
  agent/
    loop.ts                 # generic runAgent (think/act/observe, streaming, step cap)
    mcpClient.ts            # spawn stdio MCP server, list + call tools
    toolBridge.ts           # MCP <-> OpenAI tool-schema translation
    smokeTestCalculator.ts  # MCP plumbing test (no LLM)
    smokeTestWordWriter.ts  # word-writer MCP test (no LLM)
  agents/
    wordWriter.ts           # writer sub-agent (runAgent + silent)
  mcp-servers/
    word-writer/server.ts   # MCP server exposing create_document
    calculator/server.ts    # sample server used to bring up the plumbing
  Orchestrator/
    mainAgent.ts            # interactive REPL shell, calls runAgent
  UI/
    formatToolCall.ts       # compact tool call / result display
    inlineText.ts           # user prompt helper
    divider.ts              # cosmetic
  Tokenizer/
    countTokens.ts          # (unused so far)
  index.ts                  # CLI entry — spawns MCP server, starts REPL
initial-spec/
  personal-word-assistant-spec.md
plan.md                     # 2-week build plan
```

---

## Design decisions

Non-obvious choices worth knowing:

- **MCP for tool transport.** Each tool server runs as a separate subprocess communicating over stdio. Enables isolation, reuse (Claude Desktop could register the same servers), and language-independence.
- **Fat `create_document` tool** instead of many small `add_*` tools. One structured payload, no mutable per-call state. Simpler schema, easier for the LLM.
- **JSON sections schema + optional `runs`** for inline styling, instead of HTML or Markdown as the tool input. Trades expressive range for validated, diffable inputs. `runs` can be extended with color / size / hyperlinks later.
- **Sub-agents share `runAgent`.** Isolation comes from a fresh `messages[]` and `silent: true`, not a subclass hierarchy. Same loop, different config.
- **Errors as tool results.** Tool failures return `{ok: false, error}`. The LLM reasons about them and may retry. The loop never throws.
- **Stream, then render markdown at end.** Content is buffered during streaming so `**bold**` in the final reply can be rendered instead of shown as literal asterisks. Narrations before tool calls still print plain-text.

---

## Commands reference

| Command | What it does |
|---|---|
| `npm start` | Interactive chat REPL |
| `npm run agent:writer -- "<task>"` | One-shot writer sub-agent |
| `npm run mcp:writer` | Launch word-writer MCP server standalone |
| `npm run mcp:writer-smoke` | Exercise word-writer via direct MCP calls (no LLM) |
| `npm run mcp:calc` | Launch the sample calculator MCP server |
| `npm run mcp:smoke` | Exercise calculator (original plumbing test) |
| `npm run lint` | ESLint |
| `npm run format` | Prettier |

---

## Not built yet

Roadmap items from `plan.md`:

- **Word-reader MCP server** — required for Edit and Improve modes
- **Memory** — preferences, templates, document history (file-based JSON)
- **Web-search sub-agent** — off-the-shelf MCP (Tavily / Brave)
- **Orchestrator with `delegate_*` local tools** — coordinates multiple sub-agents
- **Context compaction** for long sessions
- **Per-agent budgets** (step + cost caps enforced, currently informational)
- **LLM-as-a-judge eval harness** — 10 test cases covering create / read / edit / improve
- **Reflection agent** (v2 stretch) — independent critic over sub-agent outputs
- **Schema gaps** — hyperlinks, footers, page layout, images

See `plan.md` for the full two-week build plan and learning outcomes.
