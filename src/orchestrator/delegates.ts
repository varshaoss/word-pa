import type { AzureOpenAI } from "openai";
import { z } from "zod";
import type { LocalTool } from "../core/types";
import { runValidatorAgent } from "../subagents/validator/validatorAgent";
import { runWebAgent } from "../subagents/web/webAgent";
import { runFilesAgent } from "../subagents/files/fileSearchAgent";

export type DelegateDeps = {
  azureClient: AzureOpenAI;
};

const validatorArgs = z.object({
  path: z.string(),
  originalTask: z.string(),
});

const webArgs = z.object({
  query: z.string(),
  maxResults: z.number().int().min(1).max(10).optional(),
});

const filesArgs = z.object({
  query: z.string(),
});

export function buildDelegates(deps: DelegateDeps): LocalTool[] {
  return [
    {
      kind: "local",
      name: "delegate_to_validator",
      description:
        "Critique an existing .docx file against the user's original task. Returns a JSON report with rubric scores (1-5), a pass/revise verdict, a structured critique, and a short summary. Use this when the user asks to review, critique, or validate a document, or when you want to self-check a document you just wrote.",
      jsonSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Path to the .docx file to validate.",
          },
          originalTask: {
            type: "string",
            description:
              "The user's original task, verbatim or faithfully paraphrased. Grounds the validator's assessment.",
          },
        },
        required: ["path", "originalTask"],
        additionalProperties: false,
      },
      run: async (raw) => {
        const parsed = validatorArgs.safeParse(raw);
        if (!parsed.success) {
          throw new Error(`invalid args: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
        }
        const result = await runValidatorAgent({
          path: parsed.data.path,
          originalTask: parsed.data.originalTask,
          client: deps.azureClient,
        });
        return {
          verdict: result.report?.verdict ?? "unparseable",
          summary: result.summary,
          scores: result.report?.scores,
          critique: result.report?.critique,
          cost: `${result.costCents.toFixed(2)}¢`,
          steps: result.stepsUsed,
          exitReason: result.exitReason,
          ...(result.parseError ? { parseError: result.parseError } : {}),
        };
      },
    },
    {
      kind: "local",
      name: "delegate_to_web",
      description:
        "Search the web for current information and return a short summary with source URLs. Use when the user asks about something that would not be in their local files (current events, latest specs/standards, recent product details) or explicitly says to look something up. Returns { summary, sources: [{ url, title }] }.",
      jsonSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The search query in plain English. Be specific.",
          },
          maxResults: {
            type: "integer",
            minimum: 1,
            maximum: 10,
            description:
              "Optional soft hint for the maximum number of sources to return in the final report. The sub-agent treats this as guidance, not a hard cap.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      run: async (raw) => {
        const parsed = webArgs.safeParse(raw);
        if (!parsed.success) {
          throw new Error(`invalid args: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
        }
        const result = await runWebAgent({
          query: parsed.data.query,
          maxResults: parsed.data.maxResults,
          client: deps.azureClient,
        });
        return {
          summary: result.summary,
          sources: result.report?.sources ?? [],
          cost: `${result.costCents.toFixed(2)}¢`,
          steps: result.stepsUsed,
          exitReason: result.exitReason,
          ...(result.parseError ? { parseError: result.parseError } : {}),
        };
      },
    },
    {
      kind: "local",
      name: "delegate_to_files",
      description:
        "Search the user's local project files (notes, specs, prior docs) and return a short summary with the file paths used. Hybrid lexical + semantic search. Use this whenever the user asks something that depends on the contents of their own files. Returns { summary, sources: [{ path, snippet?, score? }] }.",
      jsonSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The search query in plain English. Be specific.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      run: async (raw) => {
        const parsed = filesArgs.safeParse(raw);
        if (!parsed.success) {
          throw new Error(`invalid args: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
        }
        const result = await runFilesAgent({
          query: parsed.data.query,
          client: deps.azureClient,
        });
        return {
          summary: result.summary,
          sources: result.report?.sources ?? [],
          cost: `${result.costCents.toFixed(2)}¢`,
          steps: result.stepsUsed,
          exitReason: result.exitReason,
          ...(result.parseError ? { parseError: result.parseError } : {}),
        };
      },
    },
  ];
}
