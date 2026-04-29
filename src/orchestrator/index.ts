import { AzureOpenAI } from "openai";
import { ChatCompletionMessageParam } from "openai/resources";
import * as prompt from "@clack/prompts";
import pc from "picocolors";
import { userMessageInput } from "../ui/cli";
import { formatToolCall, formatToolResult, createMarkdownStream } from "../ui/render";
import type { McpClientHandle } from "../core/mcpClient";
import { mcpToolsToInternal } from "../core/toolBridge";
import { agentLoop, type AgentEvent } from "../core/agentLoop";
import type { Tool } from "../core/types";
import { buildDelegates } from "./delegates";

type TokenStats = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  turns: number;
  costCents: number;
};

const MAX_TOOL_STEPS = 10;
const MAX_COST_CENTS = 50;

export async function mainAgentLoop(client: AzureOpenAI, mcp: McpClientHandle) {
  const modelName = process.env.AZURE_OPENAI_MODEL || "gpt-5.4-mini";
  const messageHistory: ChatCompletionMessageParam[] = [
    {
      role: "system",
      content:
        "You are Word-PA, a personal assistant that creates and edits Microsoft Word documents from natural-language requests. Before calling a tool, briefly say in one sentence what you are about to do and why.",
    },
  ];
  const stats: TokenStats = {
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    turns: 0,
    costCents: 0,
  };

  const mcpTools = mcpToolsToInternal(await mcp.listTools());
  const delegates = buildDelegates({ azureClient: client });
  const tools: Tool[] = [...mcpTools, ...delegates];

  const cols = process.stdout.columns ?? 80;
  const wordText = "  Word ";
  const paText = " PA  ";
  const sepText = "  ─  ";
  const tagText = "your personal AI assistant";
  const pad = " ".repeat(
    Math.max(0, cols - wordText.length - paText.length - sepText.length - tagText.length - 4)
  );
  prompt.intro(
    pc.bold(pc.bgCyan(pc.black(wordText))) +
      pc.bgBlue(pc.bold(pc.white(paText)) + pc.dim(sepText) + pc.italic(pc.dim(tagText)) + pad)
  );
  prompt.log.info(pc.dim(`tools: ${tools.map((t) => t.name).join(", ")}`));

  while (true) {
    const userMessage = await userMessageInput();
    if (prompt.isCancel(userMessage) || isExitCommand(userMessage)) break;

    messageHistory.push({ role: "user", content: userMessage });

    try {
      await runOrchestratorTurn(client, modelName, messageHistory, tools, mcp, stats);
    } catch (err) {
      prompt.log.error(err instanceof Error ? err.message : String(err));
      continue;
    }

    drawStats(stats);
  }

  prompt.outro(
    pc.dim(
      `${stats.turns} turns · ${stats.promptTokens + stats.completionTokens} total tokens · ${stats.costCents.toFixed(2)}¢`
    )
  );
}

async function runOrchestratorTurn(
  client: AzureOpenAI,
  modelName: string,
  messageHistory: ChatCompletionMessageParam[],
  tools: Tool[],
  mcp: McpClientHandle,
  stats: TokenStats
) {
  let spinner: ReturnType<typeof prompt.spinner> | null = null;
  let contentStarted = false;
  const md = createMarkdownStream();

  const handleEvent = (e: AgentEvent) => {
    switch (e.kind) {
      case "step_start":
        spinner = prompt.spinner();
        spinner.start("thinking");
        contentStarted = false;
        md.reset();
        return;
      case "text_delta":
        if (!contentStarted && spinner) {
          spinner.stop(pc.cyan("Word-PA"));
          spinner = null;
          contentStarted = true;
        }
        process.stdout.write(md.write(e.delta));
        return;
      case "usage":
        stats.promptTokens += e.usage.promptTokens;
        stats.completionTokens += e.usage.completionTokens;
        stats.cachedTokens += e.usage.cachedTokens;
        stats.turns += 1;
        stats.costCents += e.stepCostCents;
        return;
      case "assistant_turn_end":
        if (contentStarted) {
          const tail = md.flush();
          if (tail) process.stdout.write(tail);
          process.stdout.write("\n");
        }
        if (e.toolCallCount > 0) {
          if (!contentStarted && spinner) {
            spinner.stop(pc.yellow(`tools (${e.toolCallCount})`));
            spinner = null;
          } else {
            prompt.log.info(pc.yellow(`tools (${e.toolCallCount})`));
          }
        } else if (!contentStarted && spinner) {
          spinner.stop(pc.cyan("Word-PA"));
          spinner = null;
          prompt.log.message(pc.dim("(no response)"));
        }
        return;
      case "tool_call":
        if (e.call.type === "function") {
          prompt.log.info(
            pc.dim(`→ ${formatToolCall(e.call.function.name, e.call.function.arguments)}`)
          );
        }
        return;
      case "tool_result": {
        const name = e.call.type === "function" ? e.call.function.name : undefined;
        const { text, ok } = formatToolResult(e.content, name);
        const marker = ok ? pc.dim("←") : pc.red("←");
        prompt.log.info(`${marker} ${pc.dim(text)}`);
        return;
      }
      case "done":
        if (e.reason === "step_cap") prompt.log.warn(`hit step cap of ${MAX_TOOL_STEPS}; stopping`);
        else if (e.reason === "budget_cap")
          prompt.log.warn(`hit cost cap of ${MAX_COST_CENTS}¢; stopping`);
        return;
    }
  };

  await agentLoop({
    client,
    model: modelName,
    messages: messageHistory,
    tools,
    mcp,
    maxSteps: MAX_TOOL_STEPS,
    maxCostCents: MAX_COST_CENTS,
    onEvent: handleEvent,
  });
}

function isExitCommand(message: string): boolean {
  const exitCommands = ["/exit", "/q", "/quit"];
  return exitCommands.includes(message.toLowerCase());
}

function drawStats(stats: TokenStats) {
  prompt.log.info(
    pc.dim(
      `prompt ${stats.promptTokens} (cached ${stats.cachedTokens}) · ` +
        `completion ${stats.completionTokens} · turn ${stats.turns} · ${stats.costCents.toFixed(2)}¢`
    )
  );
}
