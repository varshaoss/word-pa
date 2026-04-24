import { AzureOpenAI } from "openai";
import {
  ChatCompletionMessageParam,
  ChatCompletionAssistantMessageParam,
  ChatCompletionMessageToolCall,
  ChatCompletionTool,
  CompletionUsage,
} from "openai/resources";
import * as prompt from "@clack/prompts";
import pc from "picocolors";
import { marked } from "marked";
import { markedTerminal } from "marked-terminal";
import { formatToolCall, formatToolResult } from "../UI/formatToolCall";
import type { ToolRunner } from "./localTools";
import { executeToolCalls } from "./toolBridge";

marked.use(markedTerminal() as never);

export type RunAgentOptions = {
  client: AzureOpenAI;
  modelName: string;
  messages: ChatCompletionMessageParam[];
  tools: ChatCompletionTool[];
  toolRunner: ToolRunner;
  maxSteps?: number;
  silent?: boolean;
  onUsage?: (usage: CompletionUsage) => void;
};

export type RunAgentResult = {
  finalContent: string | null;
  stepsUsed: number;
  stopReason: "complete" | "step_cap";
};

const DEFAULT_MAX_STEPS = 10;

export async function runAgent(opts: RunAgentOptions): Promise<RunAgentResult> {
  const { client, modelName, messages, tools, toolRunner, onUsage } = opts;
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const silent = opts.silent ?? false;

  for (let step = 0; step < maxSteps; step++) {
    const spinner = silent ? null : startSpinner();
    const stream = await client.chat.completions.create({
      messages,
      max_completion_tokens: 16384,
      model: modelName,
      tools,
      stream: true,
      stream_options: { include_usage: true },
    });

    let messageContent = "";
    const partials: Record<number, { id?: string; name?: string; args: string }> = {};

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;
      if (delta?.content) messageContent += delta.content;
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
      if (chunk.usage && onUsage) onUsage(chunk.usage);
    }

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
    messages.push(assistantMsg);

    if (toolCalls.length === 0) {
      if (spinner) {
        spinner.stop(pc.cyan("Word-PA"));
        const trimmed = messageContent.trim();
        prompt.log.message(trimmed.length > 0 ? renderMarkdown(trimmed) : pc.dim("(no response)"));
      }
      return {
        finalContent: messageContent || null,
        stepsUsed: step + 1,
        stopReason: "complete",
      };
    }

    if (spinner) {
      spinner.stop(pc.yellow(`tools (${toolCalls.length})`));
      const narration = messageContent.trim();
      if (narration.length > 0) prompt.log.message(narration);
      for (const call of toolCalls) {
        prompt.log.info(
          pc.dim(`→ ${formatToolCall(call.function.name, call.function.arguments)}`)
        );
      }
    }

    const results = await executeToolCalls(toolRunner, toolCalls);
    for (const r of results) {
      if (!silent) {
        const { text, ok } = formatToolResult(String(r.content));
        const marker = ok ? pc.dim("←") : pc.red("←");
        prompt.log.info(`${marker} ${pc.dim(text)}`);
      }
      messages.push(r);
    }
  }

  if (!silent) prompt.log.warn(`hit step cap of ${maxSteps}; stopping`);
  return { finalContent: null, stepsUsed: maxSteps, stopReason: "step_cap" };
}

function startSpinner() {
  const spinner = prompt.spinner();
  spinner.start("thinking");
  return spinner;
}

function renderMarkdown(md: string): string {
  const out = marked.parse(md) as string;
  return out.trim();
}
