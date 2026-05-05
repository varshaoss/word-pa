// Non-interactive orchestrator entry point for eval harnesses.
//
// Sibling of mainAgentLoop in orchestratorAgent.ts — shares the same delegates,
// docs MCP, and agentLoop primitive, but runs a single turn against a single
// prompt and returns a structured result. The agent emits its final answer by
// calling the `submit_answer` tool, which is registered only here (eval mode);
// the interactive REPL never sees it.

import type { AzureOpenAI } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources";
import type { McpClientHandle } from "../core/mcpClient";
import { mcpToolsToInternal } from "../core/toolBridge";
import { agentLoop, type AgentEvent } from "../core/agentLoop";
import type { Tool, LocalTool, AgentExitReason } from "../core/types";
import { requireEnv } from "../core/env";
import { buildDelegates } from "./delegates";
import { addRoot } from "../subagents/files/client";

export type SubmittedAnswer = string | number | string[] | Record<string, unknown> | null;

export type ToolCallTrace = {
  name: string;
  ok: boolean;
  durationMs: number;
};

export type RunOnceResult = {
  answer: SubmittedAnswer;
  messageHistory: ChatCompletionMessageParam[];
  costCents: number;
  stepsUsed: number;
  exitReason: AgentExitReason | "submitted";
  toolCalls: ToolCallTrace[];
  durationMs: number;
  errorMessage?: string;
};

export type RunOnceOpts = {
  client: AzureOpenAI;
  mcp: McpClientHandle;
  prompt: string;
  /** Override the orchestrator system prompt (default: load src/orchestrator/prompt.md and append the eval suffix). */
  systemPrompt?: string;
  /** Roots to index into files-MCP before the run (e.g. evals/benchmarks/financebench/docs). */
  rootsToIndex?: string[];
  /**
   * Whitelist of tool names the agent is allowed to see, in addition to the
   * always-on `submit_answer`. When omitted, all tools (docs MCP + every
   * delegate) are exposed. Use to scope an eval to one sub-agent — e.g.
   * `["delegate_to_files", "read_document"]` for FinanceBench so the agent
   * can't burn budget on web search when the corpus is local.
   */
  allowedTools?: string[];
  maxSteps?: number;
  maxCostCents?: number;
  modelName?: string;
};

const EVAL_PROMPT_SUFFIX = `

## EVAL MODE — strict output contract
You are answering a single benchmark task. The user does NOT see your prose; they only see what you pass to \`submit_answer\`.

**Hard rules:**
1. EVERY task MUST end with a \`submit_answer\` tool call. If you write the answer in text but skip the tool call, the task scores 0.
2. Use sub-agents to find the answer. Do NOT chat back to the user.
3. The moment you can answer, call \`submit_answer\`. Do not first explain, summarise, or reflect — go straight to the tool call.
4. If you genuinely cannot find an answer after exhausting your tools, still call \`submit_answer\` with your best guess (or the empty string), never end without a tool call.

**Answer shapes:**
- Number: a bare number, no units, no \$, no commas, no %, no quotes. \`1577\` not \`"$1,577 million"\`.
- String: a short string, no extra explanation. The exact line-item name or short label.
- List: an array of strings, one item per element.
- JSON: an object with named fields, when the task asks for structured output.

If the task implies a unit/format (e.g. "as a percentage", "in millions", "round to 2 dp"), match that format precisely.
`;

export async function runOrchestratorOnce(opts: RunOnceOpts): Promise<RunOnceResult> {
  const startTime = Date.now();
  const modelName = opts.modelName ?? requireEnv("AZURE_OPENAI_MODEL");
  const maxSteps = opts.maxSteps ?? 10;
  const maxCostCents = opts.maxCostCents ?? 50;

  for (const root of opts.rootsToIndex ?? []) {
    const outcome = await addRoot(root);
    if (!outcome.ok) {
      return {
        answer: null,
        messageHistory: [],
        costCents: 0,
        stepsUsed: 0,
        exitReason: "error",
        toolCalls: [],
        durationMs: Date.now() - startTime,
        errorMessage: `failed to index root ${root}: ${outcome.error}`,
      };
    }
  }

  const basePrompt =
    opts.systemPrompt ?? (await Bun.file("src/orchestrator/prompt.md").text());
  const systemPrompt = basePrompt + EVAL_PROMPT_SUFFIX;

  const messageHistory: ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: opts.prompt },
  ];

  let submittedAnswer: SubmittedAnswer = null;
  const submitAnswerTool: LocalTool = {
    kind: "local",
    name: "submit_answer",
    description:
      "Submit your final answer to the benchmark task. Call this exactly once when you have the answer. The harness records the value and ends the run; do not call other tools afterward.",
    jsonSchema: {
      type: "object",
      properties: {
        answer: {
          description:
            "The final answer. Use a number for numeric tasks, a short string for text tasks, an array of strings for list tasks, or an object with named fields for structured tasks. No units or formatting on numbers.",
        },
      },
      required: ["answer"],
      additionalProperties: false,
    },
    run: async (raw) => {
      submittedAnswer = (raw as { answer: SubmittedAnswer }).answer;
      return { ok: true, message: "answer recorded; stop calling tools." };
    },
  };

  const mcpTools = mcpToolsToInternal(await opts.mcp.listTools());
  const delegates = buildDelegates({ azureClient: opts.client });
  const allTools: Tool[] = [...mcpTools, ...delegates];
  const filtered = opts.allowedTools
    ? allTools.filter((t) => opts.allowedTools!.includes(t.name))
    : allTools;
  // submit_answer is always available — that's the harness's contract with the agent.
  const tools: Tool[] = [...filtered, submitAnswerTool];

  const toolCalls: ToolCallTrace[] = [];
  const toolStartTimes = new Map<string, number>();

  const handleEvent = (e: AgentEvent) => {
    if (e.kind === "tool_call") {
      toolStartTimes.set(e.call.id, Date.now());
    } else if (e.kind === "tool_result") {
      const start = toolStartTimes.get(e.call.id) ?? Date.now();
      const name = e.call.type === "function" ? e.call.function.name : "<unknown>";
      toolCalls.push({ name, ok: e.ok, durationMs: Date.now() - start });
    }
  };

  try {
    const result = await agentLoop({
      client: opts.client,
      model: modelName,
      messages: messageHistory,
      tools,
      mcp: opts.mcp,
      maxSteps,
      maxCostCents,
      onEvent: handleEvent,
    });
    return {
      answer: submittedAnswer,
      messageHistory,
      costCents: result.costCents,
      stepsUsed: result.stepsUsed,
      exitReason: submittedAnswer !== null ? "submitted" : result.exitReason,
      toolCalls,
      durationMs: Date.now() - startTime,
    };
  } catch (err) {
    return {
      answer: submittedAnswer,
      messageHistory,
      costCents: 0,
      stepsUsed: 0,
      exitReason: "error",
      toolCalls,
      durationMs: Date.now() - startTime,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}
