# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Runtime

Uses **Bun** (not Node). TypeScript files run directly via `bun run`; there is no separate build step. `bun-types` is the only type set in `tsconfig.json`.

## Commands

- `npm start` / `bun run src/index.ts` — run the CLI REPL (requires `.env`; copy `.env.example` and fill Azure OpenAI credentials).
- `npm run mcp:docs` — run the docs MCP server standalone over stdio.
- `npm run lint` / `npm run lint:fix` — ESLint over `src/`.
- `npm run format` / `npm run format:check` — Prettier over `src/`.
- Inspect an MCP server interactively: `npx @modelcontextprotocol/inspector bun src/mcp-servers/docs/server.ts` (run from repo root so the server's relative paths resolve).

No test runner is wired up yet.

## Architecture

Target layout and principles are spelled out in `plans/plan.md` — read it before making structural changes. Current code is mid-migration toward that plan; not every directory in the plan exists yet.

**Core shape: hand-rolled agent loop, no frameworks. MCP is used only as the tool transport.**

- `src/index.ts` — entry point. Reads Azure OpenAI env vars, spawns the docs MCP server as a subprocess over stdio, hands the client to the orchestrator, tears it down on exit.
- `src/orchestrator/index.ts` (`mainAgentLoop`) — the REPL + think/act/observe loop. Streams Azure OpenAI chat completions, accumulates streamed `tool_calls` fragments by `index`, dispatches them, appends tool results to `messageHistory`, and iterates until the model stops emitting tool calls or `MAX_TOOL_STEPS` is hit.
- `src/core/mcpClient.ts` — thin `spawnMcpClient(command, args)` wrapper around `@modelcontextprotocol/sdk` that returns `{ listTools, callTool, close }` over `StdioClientTransport`.
- `src/core/toolBridge.ts` — converts MCP `Tool[]` to OpenAI `ChatCompletionTool[]` and executes `ChatCompletionMessageToolCall[]` against an `McpClientHandle`. **All errors (including transport errors) are returned as `{ ok: false, error }` tool results** rather than thrown — this is deliberate so the model can see and recover.
- `src/mcp-servers/docs/server.ts` — MCP server exposing `create_document`: takes an ordered list of discriminated-union sections (`heading | paragraph | list | table`) validated with Zod and emits a `.docx` via the `docx` library. Headings/paragraphs accept either plain `text` or styled `runs[]`.
- `src/ui/cli.ts`, `src/ui/render.ts` — `@clack/prompts` + `picocolors` UI: input prompt, streamed assistant output, tool-call/result formatting, token stats.

### Where the plan diverges from current code

`plans/plan.md` describes sub-agent delegation (orchestrator holds only `delegate_to_*` fns; sub-agents own MCP). Today the orchestrator calls MCP tools directly and there are no sub-agents, no `agentLoop` abstraction, no validator/web/scheduler/memory servers. Treat the plan as the direction of travel, not the current state.

### Adding a new MCP tool to the docs server

Register with `server.registerTool(name, { description, inputSchema }, handler)`. `inputSchema` is a Zod **shape object** (not `z.object(...)`) — see `createDocInput` in `src/mcp-servers/docs/server.ts`. Return `{ content: [{ type: "text", text }] }`. Set `isError: true` on failure so `toolBridge` marks the result `ok: false`.

### Adding a new MCP server

Follow the pattern in `src/mcp-servers/docs/server.ts` (McpServer over `StdioServerTransport`). Add a `mcp:<name>` script to `package.json`. From the orchestrator side, spawn via `spawnMcpClient("bun", ["run", "src/mcp-servers/<name>/server.ts"])` in `src/index.ts`.

## Plans

Planning documents live in `plans/` at the repo root. `plans/plan.md` is the top-level roadmap; phase- or feature-specific plans go in `plans/plan-<topic>.md` (e.g. `plans/plan-validator.md`). When the user asks for a new plan, write it there — not to `~/.claude/plans/` and not loose at the repo root.

## Decision log

After significant changes or decisions (architectural shifts, new sub-agents/MCP servers, abandoned approaches, trade-offs worth remembering), append a condensed entry to `decision-log.md` at the repo root. Keep entries short — one entry per decision, newest on top, using the format shown in the file. Skip it for routine edits, bug fixes, and cosmetic changes.

## Conventions

- ESM only (`"type": "module"`); import paths are extensionless (bundler moduleResolution).
- Prettier + ESLint (flat config) are the source of truth for style — run `format` and `lint` before finishing.
- Exit commands in the REPL: `/exit`, `/q`, `/quit`.

## Line endings

This repo enforces LF via `.gitattributes`. When creating new files on
Windows, write LF (`\n`) not CRLF (`\r\n`). Don't run formatters that
rewrite line endings to CRLF. If `git status` shows whole-file diffs that
look like only line-ending changes, run `git add --renormalize .` rather
than committing them.
