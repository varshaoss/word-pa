import { AzureOpenAI } from "openai";
import { ChatCompletionMessageParam } from "openai/resources";
import * as prompt from "@clack/prompts";
import pc from "picocolors";
import { resolve } from "node:path";
import { stat } from "node:fs/promises";
import { userMessageInput } from "../ui/cli";
import { formatToolCall, formatToolResult, createMarkdownStream } from "../ui/render";
import type { McpClientHandle } from "../core/mcpClient";
import { mcpToolsToInternal } from "../core/toolBridge";
import { agentLoop, type AgentEvent } from "../core/agentLoop";
import type { Tool } from "../core/types";
import { requireEnv } from "../core/env";
import { buildDelegates } from "./delegates";
import { listRoots, registerRoot } from "./state";
import { addRoot } from "../subagents/files/client";
import { createConversationLog } from "./conversationLog";
import { maybeCompact } from "../core/compaction";
import {
  enterInterview,
  detectGraduation,
  formatInterviewTypeList,
  type InterviewState,
} from "./interview";

type TokenStats = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  turns: number;
  costCents: number;
  lastPromptTokens: number;
};

const MAX_TOOL_STEPS = 10;
const MAX_COST_CENTS = 50;
const COMPACTION_THRESHOLD_TOKENS = Number(process.env.COMPACTION_THRESHOLD_TOKENS ?? "90000");
const COMPACTION_KEEP_LAST_TURNS = Number(process.env.COMPACTION_KEEP_LAST_TURNS ?? "4");

export async function mainAgentLoop(
  client: AzureOpenAI,
  mcp: McpClientHandle,
  opts: { primaryRoot: string }
) {
  const modelName = requireEnv("AZURE_OPENAI_MODEL");
  const compactionModel = process.env.AZURE_OPENAI_COMPACTION_MODEL || modelName;
  const interviewModel = process.env.AZURE_OPENAI_INTERVIEW_MODEL || modelName;
  const systemPrompt = await Bun.file("src/orchestrator/prompt.md").text();
  const messageHistory: ChatCompletionMessageParam[] = [{ role: "system", content: systemPrompt }];
  const stats: TokenStats = {
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    turns: 0,
    costCents: 0,
    lastPromptTokens: 0,
  };

  // The orchestrator only sees the docs MCP tools + delegate_* functions.
  // File-search lives entirely behind delegate_to_files; the files sub-agent
  // owns its MCP client (lazily spawned in subagents/files/client.ts).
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
  prompt.log.info(
    pc.dim(
      `models: default=${modelName}` +
        (interviewModel !== modelName ? ` · interview=${interviewModel}` : "") +
        (compactionModel !== modelName ? ` · compaction=${compactionModel}` : "")
    )
  );
  prompt.log.info(pc.dim(`primary root: ${opts.primaryRoot}`));

  let convLog: Awaited<ReturnType<typeof createConversationLog>> | null = null;
  try {
    convLog = await createConversationLog();
    prompt.log.info(pc.dim(`transcript: ${convLog.path}`));
  } catch (err) {
    prompt.log.warn(
      `couldn't open transcript: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  await indexRootForUi(opts.primaryRoot, "primary root");

  let interview: InterviewState | null = null;

  while (true) {
    const userMessage = await userMessageInput();
    if (prompt.isCancel(userMessage)) break;

    const cmd = parseSlashCommand(userMessage);
    if (cmd?.kind === "exit") break;
    if (cmd?.kind === "add-dir") {
      await handleAddDir(cmd.path);
      continue;
    }
    if (cmd?.kind === "roots") {
      prompt.log.info(`roots: ${listRoots().join(", ") || "(none)"}`);
      continue;
    }
    if (cmd?.kind === "interview-list") {
      prompt.log.info(`available interview types: ${formatInterviewTypeList()}`);
      continue;
    }
    if (cmd?.kind === "interview-cancel") {
      if (!interview) {
        prompt.log.info("not in interview mode");
        continue;
      }
      messageHistory[0] = { role: "system", content: interview.originalSystemPrompt };
      interview = null;
      prompt.log.info(pc.dim("interview cancelled"));
      continue;
    }
    if (cmd?.kind === "interview-start") {
      if (interview) {
        prompt.log.warn("already in interview mode; type /interview cancel first");
        continue;
      }
      const original =
        typeof messageHistory[0]?.content === "string" ? messageHistory[0].content : systemPrompt;
      const outcome = await enterInterview(cmd.type, original);
      if (!outcome.ok) {
        prompt.log.error(outcome.error);
        continue;
      }
      interview = outcome.state;
      messageHistory[0] = { role: "system", content: outcome.systemPrompt };
      messageHistory.push({ role: "user", content: "Begin the interview." });
      prompt.log.info(
        pc.cyan(`entering interview mode: ${interview.schema.docTitle}`) +
          pc.dim(` (model: ${interviewModel})`)
      );
      // fall through: run a turn so the model produces the first question
    } else {
      messageHistory.push({ role: "user", content: userMessage });
    }

    const turnStartIndex = messageHistory.length;
    const turnModel = interview ? interviewModel : modelName;

    let turnOk = true;
    try {
      await runOrchestratorTurn(client, turnModel, messageHistory, tools, mcp, stats);
    } catch (err) {
      prompt.log.error(err instanceof Error ? err.message : String(err));
      turnOk = false;
    }

    if (interview && turnOk && detectGraduation(messageHistory, turnStartIndex)) {
      messageHistory[0] = { role: "system", content: interview.originalSystemPrompt };
      const elapsed = Math.round((Date.now() - interview.startedAt) / 1000);
      prompt.log.info(pc.green(`interview complete (${elapsed}s) — back to Word-PA`));
      interview = null;
    }

    if (convLog) {
      try {
        await convLog.append(messageHistory);
      } catch (err) {
        prompt.log.warn(
          `couldn't append transcript: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    if (turnOk) {
      await maybeCompact(client, compactionModel, messageHistory, stats, {
        threshold: COMPACTION_THRESHOLD_TOKENS,
        keepLastTurns: COMPACTION_KEEP_LAST_TURNS,
      });
      drawStats(stats);
    }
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
        stats.lastPromptTokens = e.usage.promptTokens;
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

type SlashCommand =
  | { kind: "exit" }
  | { kind: "add-dir"; path: string }
  | { kind: "roots" }
  | { kind: "interview-list" }
  | { kind: "interview-start"; type: string }
  | { kind: "interview-cancel" };

function parseSlashCommand(message: string): SlashCommand | null {
  const trimmed = message.trim();
  if (!trimmed.startsWith("/")) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "/exit" || lower === "/q" || lower === "/quit") return { kind: "exit" };
  if (lower === "/roots") return { kind: "roots" };
  if (lower.startsWith("/add-dir")) {
    const arg = trimmed.slice("/add-dir".length).trim();
    if (!arg) return { kind: "add-dir", path: "" };
    return { kind: "add-dir", path: arg };
  }
  if (lower === "/interview") return { kind: "interview-list" };
  if (lower.startsWith("/interview ")) {
    const arg = trimmed.slice("/interview".length).trim();
    if (arg.toLowerCase() === "cancel") return { kind: "interview-cancel" };
    return { kind: "interview-start", type: arg.toLowerCase() };
  }
  return null;
}

async function handleAddDir(raw: string) {
  if (!raw) {
    prompt.log.warn("usage: /add-dir <path>");
    return;
  }
  const abs = resolve(raw);
  try {
    const s = await stat(abs);
    if (!s.isDirectory()) {
      prompt.log.error(`not a directory: ${abs}`);
      return;
    }
  } catch (err) {
    prompt.log.error(`cannot access ${abs}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  await indexRootForUi(abs, `/add-dir ${raw}`);
}

async function indexRootForUi(abs: string, label: string) {
  const spinner = prompt.spinner();
  spinner.start(`indexing ${label} (${abs})`);
  try {
    const outcome = await addRoot(abs);
    if (!outcome.ok) {
      spinner.stop(pc.red(`failed: ${outcome.error.slice(0, 120)}`));
      return;
    }
    registerRoot(abs);
    const s = outcome.stats;
    spinner.stop(
      pc.green(
        `indexed ${label} — ${s.filesScanned} scanned, ${s.filesIndexed} new, ${s.filesUnchanged} unchanged, ${s.chunksWritten} chunks`
      )
    );
  } catch (err) {
    spinner.stop(pc.red(`add_root failed: ${err instanceof Error ? err.message : String(err)}`));
  }
}

function drawStats(stats: TokenStats) {
  prompt.log.info(
    pc.dim(
      `prompt ${stats.promptTokens} (cached ${stats.cachedTokens}) · ` +
        `completion ${stats.completionTokens} · turn ${stats.turns} · ${stats.costCents.toFixed(2)}¢`
    )
  );
}
