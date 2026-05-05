import type { AzureOpenAI } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources";
import { mcpToolsToInternal } from "../../core/toolBridge";
import { agentLoop } from "../../core/agentLoop";
import type { AgentResult, FilesReport } from "../../core/types";
import { filesReportSchema } from "../../core/types";
import { extractJson, lastAssistantText } from "../../core/jsonExtract";
import { requireEnv } from "../../core/env";
import { getFilesMcp } from "./client";

const MAX_STEPS = 6;
const MAX_COST_CENTS = 10;

// Tools the search agent is allowed to call. Excludes mutating tools
// (add_root, reindex) and bookkeeping tools (list_roots, index_status) —
// those belong to the user-facing CLI, not the LLM.
const SEARCH_TOOLS = new Set([
  "lexical_search",
  "semantic_search",
  "hybrid_search",
  "list_files",
  "read_file",
]);

export type FilesInput = {
  query: string;
  client: AzureOpenAI;
};

export type FilesResult = AgentResult & {
  report?: FilesReport;
  parseError?: string;
};

export async function runFilesAgent(input: FilesInput): Promise<FilesResult> {
  const model = process.env.AZURE_OPENAI_FILES_MODEL || requireEnv("AZURE_OPENAI_MODEL");
  const systemPrompt = await Bun.file("src/subagents/files/prompt.md").text();

  const mcp = await getFilesMcp();
  const allTools = mcpToolsToInternal(await mcp.listTools());
  const tools = allTools.filter((t) => SEARCH_TOOLS.has(t.name));

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `Query: ${input.query}` },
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
      summary: `files agent produced unparseable output: ${parsed.error}`,
      parseError: parsed.error,
    };
  }
  return {
    ...result,
    summary: parsed.report.summary,
    report: parsed.report,
  };
}

type ParseOutcome = { ok: true; report: FilesReport } | { ok: false; error: string };

function tryParseReport(text: string): ParseOutcome {
  const jsonText = extractJson(text);
  if (!jsonText) return { ok: false, error: "no JSON object found in model output" };
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const validated = filesReportSchema.safeParse(raw);
  if (!validated.success) {
    const msg = validated.error.issues
      .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
      .join("; ");
    return { ok: false, error: msg };
  }
  return { ok: true, report: validated.data };
}
