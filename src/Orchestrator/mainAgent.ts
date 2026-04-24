import { AzureOpenAI } from "openai";
import {
  ChatCompletionMessageParam,
  ChatCompletionTool,
  CompletionUsage,
} from "openai/resources";
import * as prompt from "@clack/prompts";
import pc from "picocolors";
import { userMessageInput } from "../UI/inlineText";
import type { ToolRunner } from "../agent/localTools";
import { mcpToolsToOpenAI } from "../agent/toolBridge";
import { runAgent } from "../agent/loop";

type TokenStats = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  turns: number;
};

const DEFAULT_SYSTEM_PROMPT =
  "You are Word-PA, a personal assistant that creates and edits Microsoft Word documents from natural-language requests. Before calling a tool, briefly say in one sentence what you are about to do and why.";

export async function mainAgentLoop(
  client: AzureOpenAI,
  toolRunner: ToolRunner,
  options?: { systemPrompt?: string }
) {
  const modelName = process.env.AZURE_OPENAI_MODEL || "gpt-5.4-mini";
  const messageHistory: ChatCompletionMessageParam[] = [
    { role: "system", content: options?.systemPrompt ?? DEFAULT_SYSTEM_PROMPT },
  ];
  const stats: TokenStats = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, turns: 0 };

  const mcpTools = await toolRunner.listTools();
  const tools: ChatCompletionTool[] = mcpToolsToOpenAI(mcpTools);

  prompt.intro(pc.bgCyan(pc.black("\n \n Word-PA \n ")));
  prompt.log.info(pc.dim(`tools: ${mcpTools.map((t) => t.name).join(", ")}`));

  while (true) {
    const userMessage = await userMessageInput();
    if (prompt.isCancel(userMessage) || isExitCommand(userMessage)) break;

    messageHistory.push({ role: "user", content: userMessage });

    try {
      await runAgent({
        client,
        modelName,
        messages: messageHistory,
        tools,
        toolRunner,
        onUsage: (u) => updateTokenStats(stats, u),
      });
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

function isExitCommand(message: string): boolean {
  const exitCommands = ["/exit", "/q", "/quit"];
  return exitCommands.includes(message.toLowerCase());
}

function updateTokenStats(stats: TokenStats, usage: CompletionUsage) {
  stats.promptTokens += usage.prompt_tokens ?? 0;
  stats.completionTokens += usage.completion_tokens ?? 0;
  stats.cachedTokens += usage.prompt_tokens_details?.cached_tokens ?? 0;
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
