import type { AzureOpenAI } from "openai";
import type {
  ChatCompletionMessageParam,
  ChatCompletionAssistantMessageParam,
  ChatCompletionMessageToolCall,
} from "openai/resources";
import type { McpClientHandle } from "./mcpClient";
import type { Tool, AgentResult, AgentExitReason } from "./types";
import { toOpenAiTool } from "./types";
import { dispatchTool } from "./toolBridge";
import { usageToCents, type Usage } from "./pricing";

export type AgentEvent =
  | { kind: "step_start"; step: number }
  | { kind: "text_delta"; delta: string }
  | { kind: "usage"; usage: Usage; stepCostCents: number; totalCostCents: number }
  | { kind: "assistant_turn_end"; text: string; toolCallCount: number }
  | { kind: "tool_call"; call: ChatCompletionMessageToolCall }
  | { kind: "tool_result"; call: ChatCompletionMessageToolCall; content: string; ok: boolean }
  | { kind: "done"; reason: AgentExitReason; summary: string };

export type AgentLoopInput = {
  client: AzureOpenAI;
  model: string;
  messages: ChatCompletionMessageParam[];
  tools: Tool[];
  mcp?: McpClientHandle;
  maxSteps: number;
  maxCostCents: number;
  onEvent?: (e: AgentEvent) => void;
};

export async function agentLoop(input: AgentLoopInput): Promise<AgentResult> {
  const { client, model, messages, tools, mcp, maxSteps, maxCostCents, onEvent } = input;
  const emit = onEvent ?? (() => {});
  const openAiTools = tools.map(toOpenAiTool);

  let totalCostCents = 0;
  let stepsUsed = 0;
  let lastAssistantText = "";

  for (let step = 0; step < maxSteps; step++) {
    if (totalCostCents >= maxCostCents) {
      const summary = `budget cap reached (${totalCostCents.toFixed(3)}¢ ≥ ${maxCostCents}¢)`;
      emit({ kind: "done", reason: "budget_cap", summary });
      return { summary, costCents: totalCostCents, stepsUsed, exitReason: "budget_cap" };
    }

    emit({ kind: "step_start", step });
    stepsUsed = step + 1;

    const stream = await client.chat.completions.create({
      messages,
      max_completion_tokens: 16384,
      model,
      tools: openAiTools.length > 0 ? openAiTools : undefined,
      stream: true,
      stream_options: { include_usage: true },
    });

    let messageContent = "";
    const partials: Record<number, { id?: string; name?: string; args: string }> = {};
    let stepUsage: Usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0 };

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;
      if (delta?.content) {
        messageContent += delta.content;
        emit({ kind: "text_delta", delta: delta.content });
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
      if (chunk.usage) {
        stepUsage = {
          promptTokens: chunk.usage.prompt_tokens ?? 0,
          completionTokens: chunk.usage.completion_tokens ?? 0,
          cachedTokens:
            (chunk.usage as { prompt_tokens_details?: { cached_tokens?: number } })
              .prompt_tokens_details?.cached_tokens ?? 0,
        };
      }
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
    lastAssistantText = messageContent;

    const stepCostCents = usageToCents(model, stepUsage);
    totalCostCents += stepCostCents;
    emit({ kind: "usage", usage: stepUsage, stepCostCents, totalCostCents });
    emit({ kind: "assistant_turn_end", text: messageContent, toolCallCount: toolCalls.length });

    if (toolCalls.length === 0) {
      const summary = messageContent || "(no response)";
      emit({ kind: "done", reason: "no_tools", summary });
      return { summary, costCents: totalCostCents, stepsUsed, exitReason: "no_tools" };
    }

    for (const call of toolCalls) {
      emit({ kind: "tool_call", call });
      const result = await dispatchTool(call, tools, mcp);
      const ok = parseOk(String(result.content));
      emit({ kind: "tool_result", call, content: String(result.content), ok });
      messages.push(result);
    }
  }

  const summary = `step cap reached (${maxSteps})${lastAssistantText ? ` — last: ${lastAssistantText.slice(0, 200)}` : ""}`;
  emit({ kind: "done", reason: "step_cap", summary });
  return { summary, costCents: totalCostCents, stepsUsed, exitReason: "step_cap" };
}

function parseOk(content: string): boolean {
  try {
    const p = JSON.parse(content);
    if (p && typeof p === "object" && "ok" in p) return (p as { ok: unknown }).ok !== false;
  } catch {
    /* ignore */
  }
  return true;
}
