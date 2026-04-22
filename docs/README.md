# Word-PA Learning Walkthrough

A guided, ground-up tour of what's currently built in this project. Written as a 1-hour self-study session.

Read the parts in order. Each one has:
- **Read this** — which file/lines to open in your editor
- **What it does** — plain-English summary
- **Why it's this way** — the design reasoning
- **Check your understanding** — a question you answer silently before moving on

## Parts

| # | File | Topic | Approx. time |
|---|---|---|---|
| 0–1 | [00-overview-and-mental-models.md](00-overview-and-mental-models.md) | Big picture + LLM / tool / agent concepts | 10 min |
| 2 | [01-word-writer.md](01-word-writer.md) | `src/wordWriter.ts` — pure file I/O, no LLM | 8 min |
| 3 | [02-agent-loop.md](02-agent-loop.md) | `src/agentLoop.ts` — the heart of the system | 20 min |
| 4 | [03-word-writer-agent.md](03-word-writer-agent.md) | `src/wordWriterAgent.ts` — your first agent | 8 min |
| 5 | [04-orchestrator.md](04-orchestrator.md) | `src/orchestrator.ts` — delegation as a tool | 8 min |
| 6 | [05-entry-and-trace.md](05-entry-and-trace.md) | `src/index.ts` + end-to-end request trace | 5 min |

Total: ~60 minutes if you actually read the code alongside.

## What this covers

Only what's already implemented in the repo as of the current commit:
- The shared agent loop
- The Word Writer sub-agent
- The Orchestrator
- The CLI entry point

**Not covered yet** (build order for the remaining spec items):
1. File-based memory (preferences + document log)
2. Document Reader sub-agent (planned as an MCP server)
3. Edit flow (read → reason → rewrite)
4. LLM-as-a-judge eval harness
5. Context compaction
6. Web Search sub-agent
7. Multi-turn CLI

See the top-level `# Personal Word Assistant - Spec.md` for the full target.
