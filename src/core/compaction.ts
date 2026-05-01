import type { AzureOpenAI } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources";
import * as prompt from "@clack/prompts";
import pc from "picocolors";
import { usageToCents, type Usage } from "./pricing";

export type CompactHistoryInput = {
  client: AzureOpenAI;
  model: string;
  messages: ChatCompletionMessageParam[];
  keepLastTurns: number;
};

export type CompactHistoryResult = {
  newMessages: ChatCompletionMessageParam[];
  droppedTurns: number;
  summaryText: string;
  usage: Usage;
  costCents: number;
};

export type CompactDecision =
  | { kind: "go" }
  | { kind: "below_threshold"; lastPromptTokens: number; threshold: number }
  | { kind: "not_enough_turns"; userTurns: number; needed: number };

export function shouldCompact(args: {
  lastPromptTokens: number;
  threshold: number;
  messages: ChatCompletionMessageParam[];
  keepLastTurns: number;
}): CompactDecision {
  if (args.lastPromptTokens < args.threshold) {
    return {
      kind: "below_threshold",
      lastPromptTokens: args.lastPromptTokens,
      threshold: args.threshold,
    };
  }
  const userTurnIdxs = userTurnIndices(args.messages);
  const needed = args.keepLastTurns + 2;
  if (userTurnIdxs.length < needed) {
    return { kind: "not_enough_turns", userTurns: userTurnIdxs.length, needed };
  }
  return { kind: "go" };
}

export async function compactHistory(input: CompactHistoryInput): Promise<CompactHistoryResult> {
  const { client, model, messages, keepLastTurns } = input;

  const userTurnIdxs = userTurnIndices(messages);
  if (userTurnIdxs.length <= keepLastTurns + 1) {
    throw new Error("nothing to compact: not enough complete turns");
  }

  const cutIdx = userTurnIdxs[userTurnIdxs.length - keepLastTurns]!;
  const systemSlice = messages.slice(0, 1);
  const middleSlice = messages.slice(1, cutIdx);
  const tailSlice = messages.slice(cutIdx);

  const transcript = renderForSummary(middleSlice);
  const summaryPrompt = await Bun.file("src/core/compaction.prompt.md").text();

  const completion = await client.chat.completions.create({
    model,
    max_completion_tokens: 600,
    messages: [
      { role: "system", content: summaryPrompt },
      { role: "user", content: transcript },
    ],
  });

  const summaryText = completion.choices[0]?.message?.content?.trim() ?? "";
  if (!summaryText) throw new Error("compaction model returned empty summary");

  const usage: Usage = {
    promptTokens: completion.usage?.prompt_tokens ?? 0,
    completionTokens: completion.usage?.completion_tokens ?? 0,
    cachedTokens:
      (completion.usage as { prompt_tokens_details?: { cached_tokens?: number } } | undefined)
        ?.prompt_tokens_details?.cached_tokens ?? 0,
  };

  const summaryMsg: ChatCompletionMessageParam = {
    role: "user",
    content: `## Prior conversation summary\n\n${summaryText}`,
  };

  return {
    newMessages: [...systemSlice, summaryMsg, ...tailSlice],
    droppedTurns: countUserMessages(middleSlice),
    summaryText,
    usage,
    costCents: usageToCents(model, usage),
  };
}

function userTurnIndices(messages: ChatCompletionMessageParam[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i]!.role === "user") out.push(i);
  }
  return out;
}

function countUserMessages(slice: ChatCompletionMessageParam[]): number {
  return slice.reduce((n, m) => (m.role === "user" ? n + 1 : n), 0);
}

function renderForSummary(slice: ChatCompletionMessageParam[]): string {
  const parts: string[] = [];
  for (const m of slice) {
    if (m.role === "user") {
      parts.push(`### user\n${textOf(m.content)}`);
    } else if (m.role === "assistant") {
      const text = textOf(m.content);
      const calls =
        m.tool_calls && m.tool_calls.length > 0
          ? m.tool_calls
              .map((c) =>
                c.type === "function"
                  ? `→ ${c.function.name}(${truncate(c.function.arguments, 200)})`
                  : ""
              )
              .filter(Boolean)
              .join("\n")
          : "";
      const body = [text, calls].filter(Boolean).join("\n");
      if (body) parts.push(`### assistant\n${body}`);
    } else if (m.role === "tool") {
      parts.push(`### tool result\n${truncate(textOf(m.content), 800)}`);
    }
  }
  return parts.join("\n\n");
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (content == null) return "";
  if (Array.isArray(content)) {
    return content
      .map((p) => (typeof p === "object" && p && "text" in p ? (p as { text: string }).text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}… [truncated ${s.length - max} chars]`;
}

export type MaybeCompactConfig = {
  threshold: number;
  keepLastTurns: number;
};

export type MaybeCompactStats = {
  lastPromptTokens: number;
  costCents: number;
};

export async function maybeCompact(
  client: AzureOpenAI,
  model: string,
  messageHistory: ChatCompletionMessageParam[],
  stats: MaybeCompactStats,
  config: MaybeCompactConfig
) {
  const decision = shouldCompact({
    lastPromptTokens: stats.lastPromptTokens,
    threshold: config.threshold,
    messages: messageHistory,
    keepLastTurns: config.keepLastTurns,
  });
  if (decision.kind !== "go") {
    return;
  }
  const before = stats.lastPromptTokens;
  const spinner = prompt.spinner();
  spinner.start("compacting context");
  try {
    const result = await compactHistory({
      client,
      model,
      messages: messageHistory,
      keepLastTurns: config.keepLastTurns,
    });
    messageHistory.splice(0, messageHistory.length, ...result.newMessages);
    stats.costCents += result.costCents;
    spinner.stop(
      pc.cyan(
        `compacted ${result.droppedTurns} turn${result.droppedTurns === 1 ? "" : "s"} · ` +
          `~${before} prompt tokens → ${result.usage.completionTokens} summary tokens · ` +
          `+${result.costCents.toFixed(2)}¢`
      )
    );
  } catch (err) {
    spinner.stop(
      pc.yellow(`compaction skipped: ${err instanceof Error ? err.message : String(err)}`)
    );
  }
}
