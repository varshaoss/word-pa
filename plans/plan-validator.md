# Plan — Validator sub-agent (P2)

## Context

`plan.md` (sibling) P2 calls for an LLM-as-judge validator sub-agent that reads a `.docx` and returns rubric scores + a verdict + a structured critique. Its purpose is twofold:

1. Enable a measurable write → validate → revise loop (eventually owned by the docs sub-agent).
2. Reuse the same prompt as the offline eval judge in `evals/` (P6).

P2 also forces us to decide what "being a sub-agent" actually means in this codebase, since today the orchestrator loop is inline in `src/orchestrator/index.ts` and there is no generic agent primitive, no cost tracking, and no read-side tools on the docs MCP server. We build the smallest scaffolding that makes a second agent possible, then the validator on top. The docs sub-agent (P1) is explicitly deferred — the orchestrator will call the validator directly via a new local delegate.

**Decisions locked in:**

- Integration: standalone `delegate_to_validator({ path, originalTask })` from orchestrator. Works without docs sub-agent.
- Output format: strict JSON (scores + verdict + structured critique).
- Scope: minimum scaffolding included (`agentLoop`, `types`, `pricing`, docs MCP read tools) — not a full P1.

## Out of scope

- Docs sub-agent (P1). The orchestrator keeps calling the docs MCP directly for now.
- Write → validate → revise loop inside the docs sub-agent (plan.md line 90). Rebuilt during P1.
- Web / scheduler / memory sub-agents.
- `search_files`, `search_in_document`, `write_document`, `add_*` docs tools. Only the read surface the validator needs is added now.
- Migrating the orchestrator system prompt to a file. Noted as a follow-up — not blocking.
- Eval harness in `evals/` (P6). The validator's JSON shape is designed so P6 can reuse the prompt, but P6 is not built here.

## Files to create / modify

**New files**

- `src/core/types.ts` — `Message`, `Tool`, `AgentResult`, `ValidatorReport`.
- `src/core/pricing.ts` — per-model cents/token table + `usageToCents()`.
- `src/core/agentLoop.ts` — generic think/act/observe, budget enforcement, usage accounting. Extracted from `orchestrator/index.ts` and shared by both orchestrator and sub-agents.
- `src/subagents/validator/agent.ts` — `runValidatorAgent({ path, originalTask })`. Spawns its own docs MCP client (read tools only), runs `agentLoop`, parses JSON from the final assistant message.
- `src/subagents/validator/prompt.md` — system prompt: rubric definitions (1–5 scale), verdict rules, strict JSON output schema, tool-use guidance.
- `src/orchestrator/delegates.ts` — `delegate_to_validator` (local function, exposed to orchestrator as a tool via the new local-tool bridge).

**Modified files**

- `src/orchestrator/index.ts` — adopt `agentLoop` (no behavior change for existing docs tool path). Register `delegate_to_validator` alongside MCP tools.
- `src/mcp-servers/docs/server.ts` — add read tools: `read_document`, `list_sections`, `get_section`. Implement by parsing the `.docx` via `mammoth`.
- `src/core/toolBridge.ts` — extend to support a `LocalTool` shape so delegates sit next to MCP tools in the same OpenAI tool list.
- `src/ui/render.ts` — format `delegate_to_validator` calls.
- `decision-log.md` — append entry on landing.

## Validator JSON contract (`ValidatorReport`)

```ts
type ValidatorReport = {
  scores: {
    task_fulfilled: 1 | 2 | 3 | 4 | 5;
    completeness:   1 | 2 | 3 | 4 | 5;
    formatting:     1 | 2 | 3 | 4 | 5;
    tone:           1 | 2 | 3 | 4 | 5;
  };
  verdict: "pass" | "revise";
  critique: Array<{
    section: string;
    severity: "minor" | "major";
    issue: string;
    suggestion: string;
  }>;
  summary: string;
};
```

Parsing lives in `runValidatorAgent`: validate with Zod, and if invalid, return an `AgentResult` describing the parse failure (errors-as-results). Verdict rule encoded in the prompt: `verdict = "pass"` iff `task_fulfilled ≥ 4` AND no `major` critique entries.

## agentLoop abstraction

```ts
export type AgentLoopInput = {
  client: AzureOpenAI;
  model: string;
  system: string;
  messages: ChatCompletionMessageParam[];
  tools: Tool[];                          // McpTool | LocalTool
  mcp?: McpClientHandle;                  // for MCP dispatch
  maxSteps: number;
  maxCostCents: number;
  onEvent?: (e: AgentEvent) => void;
};

export async function agentLoop(input: AgentLoopInput): Promise<AgentResult>;
```

- Budget check before every model call.
- Tool dispatch branches on `kind`. MCP path reuses `executeToolCalls`. Local path awaits `tool.run(args)` and wraps into the same `{ ok, result | error }` shape.
- `onEvent` emits streaming / tool events. UI (orchestrator) subscribes; sub-agents ignore or log.

## Budgets (v1 defaults)

- Orchestrator: `maxSteps = 10`, `maxCostCents = 50`.
- Validator: `maxSteps = 6`, `maxCostCents = 10`. Model env `AZURE_OPENAI_VALIDATOR_MODEL` with fallback to orchestrator's.

## Prompt strategy

Validator prompt lives in `src/subagents/validator/prompt.md`, loaded via `Bun.file(...).text()`. `originalTask` injected as the first user message — same system prompt reusable by `evals/`.

## Error handling (errors-as-results)

- MCP transport errors: already `{ ok: false, error }` via `toolBridge`.
- Docx parse failure in read tools: MCP tool returns `isError: true`.
- JSON parse failure on final assistant message: `runValidatorAgent` returns `AgentResult` with explanatory summary and no `report`.
- Budget exceeded: graceful `AgentResult` with "hit budget cap" summary.

## Verification

1. `npm start`, prompt: "create a one-pager on database indexing at `/tmp/idx.docx`".
2. Same session: "critique `/tmp/idx.docx` against my original task". Orchestrator calls `delegate_to_validator`; expect pass/revise verdict + summary + stats.

Targeted:

- Bad path: non-existent `.docx` → read tool `isError: true` → validator returns graceful summary.
- Unparseable output: monkey-patch the prompt locally → `runValidatorAgent` catches Zod failure.
- Budget cap: `maxCostCents: 1` → `agentLoop` short-circuits before the second model call.
- Inspector smoke: `npx @modelcontextprotocol/inspector bun src/mcp-servers/docs/server.ts` → list + call read tools.
- `npm run lint && npm run format:check` clean.

## Implementation order

1. `core/types.ts` + `core/pricing.ts`.
2. `core/agentLoop.ts` extracted; orchestrator swapped; existing docs flow regression-checked.
3. Docs server read tools + inspector smoke.
4. Validator prompt, `runValidatorAgent`, JSON parse.
5. `delegates.ts` + `LocalTool` support in `toolBridge`; wire into orchestrator.
6. UI touches, decision-log entry, manual run.
