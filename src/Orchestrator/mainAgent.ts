import { AzureOpenAI } from "openai";
import {
  ChatCompletionMessageParam,
  ChatCompletionAssistantMessageParam,
  ChatCompletionMessageToolCall,
  ChatCompletionTool,
} from "openai/resources";
import * as prompt from "@clack/prompts";
import pc from "picocolors";
import { userMessageInput } from "../UI/inlineText";
import { formatToolCall, formatToolResult } from "../UI/formatToolCall";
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
    {
      role: "system",
      content:
        "You are Word-PA, a personal assistant that creates and edits Microsoft Word documents from natural-language requests. Before calling a tool, briefly say in one sentence what you are about to do and why.",
    },
  ];
  const stats: TokenStats = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, turns: 0 };

  const mcpTools = await mcp.listTools();
  //   console.log(pc.cyan(`loaded ${mcpTools.length} tools from MCP client:`), mcpTools);
  const tools: ChatCompletionTool[] = mcpToolsToOpenAI(mcpTools);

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
    const stream = await client.chat.completions.create({
      messages: messageHistory,
      max_completion_tokens: 16384,
      model: modelName,
      tools,
      stream: true,
      stream_options: { include_usage: true },
    });

    let contentStarted = false;
    let messageContent = "";
    const partials: Record<number, { id?: string; name?: string; args: string }> = {};

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;
      if (delta?.content) {
        if (!contentStarted) {
          spinner.stop(pc.cyan("Word-PA"));
          contentStarted = true;
        }
        process.stdout.write(delta.content);
        messageContent += delta.content;
      }
      if (delta?.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          const p = partials[idx] ?? { args: "" };
          if (tc.id) p.id = tc.id;
          if (tc.function?.name) p.name = tc.function.name;
          if (tc.function?.arguments) p.args += tc.function.arguments;
          partials[idx] = p;
        }
      }
      if (chunk.usage) updateTokenStats(stats, chunk);
    }

    if (contentStarted) process.stdout.write("\n");

    const toolCalls: ChatCompletionMessageToolCall[] = Object.values(partials)
      .filter((p) => p.id && p.name)
      .map((p) => ({
        id: p.id!,
        type: "function" as const,
        function: { name: p.name!, arguments: p.args },
      }));

    const assistantMsg: ChatCompletionAssistantMessageParam = {
      role: "assistant",
      content: messageContent || null,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    };
    messageHistory.push(assistantMsg);

    if (toolCalls.length === 0) {
      if (!contentStarted) {
        spinner.stop(pc.cyan("Word-PA"));
        prompt.log.message(pc.dim("(no response)"));
      }
      return;
    }

    if (!contentStarted) {
      spinner.stop(pc.yellow(`tools (${toolCalls.length})`));
    } else {
      prompt.log.info(pc.yellow(`tools (${toolCalls.length})`));
    }

    for (const call of toolCalls) {
      prompt.log.info(pc.dim(`→ ${formatToolCall(call.function.name, call.function.arguments)}`));
    }

    const results = await executeToolCalls(mcp, toolCalls);
    for (const r of results) {
      const { text, ok } = formatToolResult(String(r.content));
      const marker = ok ? pc.dim("←") : pc.red("←");
      prompt.log.info(`${marker} ${pc.dim(text)}`);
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

function updateTokenStats(stats: TokenStats, response: any) {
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
