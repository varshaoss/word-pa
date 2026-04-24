import type { AzureOpenAI } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources";
import { spawnMcpClient } from "../../core/mcpClient";
import { mcpToolsToInternal } from "../../core/toolBridge";
import { agentLoop } from "../../core/agentLoop";
import type { AgentResult, ValidatorReport } from "../../core/types";
import { validatorReportSchema } from "../../core/types";

const MAX_STEPS = 6;
const MAX_COST_CENTS = 10;
const READ_ONLY_TOOLS = new Set(["read_document", "list_sections", "get_section"]);

export type ValidatorInput = {
  path: string;
  originalTask: string;
  client: AzureOpenAI;
};

export type ValidatorResult = AgentResult & {
  report?: ValidatorReport;
  parseError?: string;
};

export async function runValidatorAgent(input: ValidatorInput): Promise<ValidatorResult> {
  const model =
    process.env.AZURE_OPENAI_VALIDATOR_MODEL || process.env.AZURE_OPENAI_MODEL || "gpt-5.4-mini";
  const systemPrompt = await Bun.file("src/subagents/validator/prompt.md").text();

  const mcp = await spawnMcpClient(
    "bun",
    ["run", "src/mcp-servers/docs/server.ts"],
    "word-pa-validator"
  );
  try {
    const allMcpTools = mcpToolsToInternal(await mcp.listTools());
    const tools = allMcpTools.filter((t) => READ_ONLY_TOOLS.has(t.name));

    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: `Original user task:\n\n${input.originalTask}\n\nDocument to validate: ${input.path}`,
      },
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
        summary: `validator produced unparseable output: ${parsed.error}`,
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

function lastAssistantText(messages: ChatCompletionMessageParam[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && typeof m.content === "string" && m.content.trim().length > 0) {
      return m.content;
    }
  }
  return "";
}

type ParseOutcome = { ok: true; report: ValidatorReport } | { ok: false; error: string };

function tryParseReport(text: string): ParseOutcome {
  const jsonText = extractJson(text);
  if (!jsonText) return { ok: false, error: "no JSON object found in model output" };
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const validated = validatorReportSchema.safeParse(raw);
  if (!validated.success) {
    const msg = validated.error.issues
      .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
      .join("; ");
    return { ok: false, error: msg };
  }
  return { ok: true, report: validated.data };
}

function extractJson(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) return fence[1].trim();
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) return trimmed.slice(first, last + 1);
  return null;
}
