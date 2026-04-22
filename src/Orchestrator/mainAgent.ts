import { AzureOpenAI } from "openai";
import {
  ChatCompletionMessageParam,
  ChatCompletionAssistantMessageParam,
  ChatCompletionTool,
} from "openai/resources";
import * as prompt from "@clack/prompts";
import pc from "picocolors";
import { userMessageInput } from "../UI/inlineText";
import type { McpClientHandle } from "../agent/mcpClient";
import { mcpToolsToOpenAI, executeToolCalls } from "../agent/toolBridge";

type TokenStats = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  turns: number;
};

const MAX_TOOL_STEPS = 10;

export async function mainAgentLoop(client: AzureOpenAI, mcp: McpClientHandle) {
  const modelName = process.env.AZURE_OPENAI_MODEL || "gpt-5.4-mini";
  const messageHistory: ChatCompletionMessageParam[] = [
    { role: "system", content: "You are a helpful personal assistant called Word-PA." },
  ];
  const stats: TokenStats = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, turns: 0 };

  const mcpTools = await mcp.listTools();
  //   console.log(pc.cyan(`loaded ${mcpTools.length} tools from MCP client:`), mcpTools);
  const tools: ChatCompletionTool[] = mcpToolsToOpenAI(mcpTools);

  prompt.intro(pc.bgCyan(pc.black("\n \n Word-PA \n ")));
  prompt.log.info(pc.dim(`tools: ${mcpTools.map((t) => t.name).join(", ")}`));

  while (true) {
    const userMessage = await userMessageInput();
    if (prompt.isCancel(userMessage) || isExitCommand(userMessage)) break;

    messageHistory.push({ role: "user", content: userMessage });

    try {
      await runToolUseLoop(client, modelName, messageHistory, tools, mcp, stats);
    } catch (err) {
      prompt.log.error(err instanceof Error ? err.message : String(err));
      continue;
    }

    drawStats(stats);
  }

  prompt.outro(
    pc.dim(`${stats.turns} turns · ${stats.promptTokens + stats.completionTokens} total tokens`)
  );
}

async function runToolUseLoop(
  client: AzureOpenAI,
  modelName: string,
  messageHistory: ChatCompletionMessageParam[],
  tools: ChatCompletionTool[],
  mcp: McpClientHandle,
  stats: TokenStats
) {
  for (let step = 0; step < MAX_TOOL_STEPS; step++) {
    const spinner = drawSpinner();
    const response = await client.chat.completions.create({
      messages: messageHistory,
      max_completion_tokens: 16384,
      model: modelName,
      tools,
    });
    updateStats(stats, response);

    const assistantMsg = response.choices[0]?.message;
    messageHistory.push(assistantMsg as ChatCompletionAssistantMessageParam);

    const toolCalls = assistantMsg?.tool_calls ?? [];
    if (toolCalls.length === 0) {
      spinner.stop(pc.cyan("Word-PA"));
      prompt.log.message(assistantMsg?.content ?? pc.dim("(no response)"));
      return;
    }

    spinner.stop(pc.yellow(`tools (${toolCalls.length})`));
    for (const call of toolCalls) {
      if (call.type !== "function") continue;
      prompt.log.info(pc.dim(`→ ${call.function.name}(${call.function.arguments})`));
    }

    const results = await executeToolCalls(mcp, toolCalls);
    for (const r of results) {
      prompt.log.info(pc.dim(`← ${r.content}`));
      messageHistory.push(r);
    }
  }

  prompt.log.warn(`hit step cap of ${MAX_TOOL_STEPS}; stopping`);
}

function isExitCommand(message: string): boolean {
  const exitCommands = ["/exit", "/q", "/quit"];
  return exitCommands.includes(message.toLowerCase());
}

function drawSpinner() {
  const spinner = prompt.spinner();
  spinner.start("thinking");
  return spinner;
}

function updateStats(stats: TokenStats, response: any) {
  stats.promptTokens += response.usage?.prompt_tokens ?? 0;
  stats.completionTokens += response.usage?.completion_tokens ?? 0;
  stats.cachedTokens += response.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  stats.turns += 1;
}

function drawStats(stats: TokenStats) {
  prompt.log.info(
    pc.dim(
      `prompt ${stats.promptTokens} (cached ${stats.cachedTokens}) · ` +
        `completion ${stats.completionTokens} · turn ${stats.turns}`
    )
  );
}
