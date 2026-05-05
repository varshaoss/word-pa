import type { AzureOpenAI } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources";
import { spawnMcpClient } from "../../core/mcpClient";
import { mcpToolsToInternal } from "../../core/toolBridge";
import { agentLoop } from "../../core/agentLoop";
import type { AgentResult, WebReport } from "../../core/types";
import { webReportSchema } from "../../core/types";
import { extractJson, lastAssistantText } from "../../core/jsonExtract";
import { requireEnv } from "../../core/env";

const MAX_STEPS = 8;
const MAX_COST_CENTS = 15;

export type WebInput = {
  query: string;
  maxResults?: number;
  client: AzureOpenAI;
};

export type WebResult = AgentResult & {
  report?: WebReport;
  parseError?: string;
};

export async function runWebAgent(input: WebInput): Promise<WebResult> {
  if (!process.env.TAVILY_API_KEY) {
    return {
      summary: "API_KEY not set; web search unavailable.",
      costCents: 0,
      stepsUsed: 0,
      exitReason: "error",
    };
  }

  const model = process.env.AZURE_OPENAI_WEB_MODEL || requireEnv("AZURE_OPENAI_MODEL");
  const systemPrompt = await Bun.file("src/subagents/web/prompt.md").text();

  let mcp;
  try {
    mcp = await spawnMcpClient("npx", ["-y", "tavily-mcp@latest"], "word-pa-web", {
      TAVILY_API_KEY: process.env.TAVILY_API_KEY,
    });
  } catch (err) {
    return {
      summary: `web MCP failed to start: ${err instanceof Error ? err.message : String(err)}`,
      costCents: 0,
      stepsUsed: 0,
      exitReason: "error",
    };
  }

  try {
    const tools = mcpToolsToInternal(await mcp.listTools());

    const userParts = [`Query: ${input.query}`];
    if (typeof input.maxResults === "number") {
      userParts.push(`Hint: aim for at most ${input.maxResults} sources in the final report.`);
    }

    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content: userParts.join("\n\n") },
    ];

    const result = await agentLoop({
      client: input.client,
      model,
      messages,
      tools,
      mcp,
      maxSteps: MAX_STEPS,
      maxCostCents: MAX_COST_CENTS,
    });

    const finalText = lastAssistantText(messages);
    const parsed = tryParseReport(finalText);
    if (!parsed.ok) {
      return {
        ...result,
        summary: `web agent produced unparseable output: ${parsed.error}`,
        parseError: parsed.error,
      };
    }
    return {
      ...result,
      summary: parsed.report.summary,
      report: parsed.report,
    };
  } finally {
    await mcp.close();
  }
}

type ParseOutcome = { ok: true; report: WebReport } | { ok: false; error: string };

function tryParseReport(text: string): ParseOutcome {
  const jsonText = extractJson(text);
  if (!jsonText) return { ok: false, error: "no JSON object found in model output" };
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const validated = webReportSchema.safeParse(raw);
  if (!validated.success) {
    const msg = validated.error.issues
      .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
      .join("; ");
    return { ok: false, error: msg };
  }
  return { ok: true, report: validated.data };
}
