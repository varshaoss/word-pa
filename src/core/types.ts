import type { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources";
import { z } from "zod";

export type Message = ChatCompletionMessageParam;

export type McpTool = {
  kind: "mcp";
  name: string;
  description: string;
  jsonSchema: Record<string, unknown>;
};

export type LocalTool = {
  kind: "local";
  name: string;
  description: string;
  jsonSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>) => Promise<unknown>;
};

export type Tool = McpTool | LocalTool;

export function toOpenAiTool(t: Tool): ChatCompletionTool {
  return {
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.jsonSchema },
  };
}

export type AgentExitReason = "no_tools" | "step_cap" | "budget_cap" | "error";

export type AgentResult = {
  summary: string;
  artifactPath?: string;
  costCents: number;
  stepsUsed: number;
  exitReason: AgentExitReason;
};

export const validatorReportSchema = z.object({
  scores: z.object({
    task_fulfilled: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
    completeness: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
    formatting: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
    tone: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  }),
  verdict: z.union([z.literal("pass"), z.literal("revise")]),
  critique: z.array(
    z.object({
      section: z.string(),
      severity: z.union([z.literal("minor"), z.literal("major")]),
      issue: z.string(),
      suggestion: z.string(),
    })
  ),
  summary: z.string(),
});

export type ValidatorReport = z.infer<typeof validatorReportSchema>;

export const webReportSchema = z.object({
  summary: z.string(),
  sources: z.array(
    z.object({
      url: z.string(),
      title: z.string(),
    })
  ),
});

export type WebReport = z.infer<typeof webReportSchema>;

export const filesReportSchema = z.object({
  summary: z.string(),
  sources: z.array(
    z.object({
      path: z.string(),
      snippet: z.string().optional(),
      score: z.number().optional(),
    })
  ),
});

export type FilesReport = z.infer<typeof filesReportSchema>;

export const panelCritiqueSchema = z.object({
  quote: z.string(),
  issue: z.string(),
  severity: z.union([z.literal("minor"), z.literal("major")]),
});

export const panelTurnSchema = z.object({
  persona: z.string(),
  take: z.string(),
  critiques: z.array(panelCritiqueSchema),
  engages_with: z.array(z.string()),
});

export const panelReportSchema = z.object({
  path: z.string(),
  turns: z.array(panelTurnSchema),
});

export type PanelCritique = z.infer<typeof panelCritiqueSchema>;
export type PanelTurn = z.infer<typeof panelTurnSchema>;
export type PanelReport = z.infer<typeof panelReportSchema>;
