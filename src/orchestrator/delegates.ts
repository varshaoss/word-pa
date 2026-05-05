import type { AzureOpenAI } from "openai";
import { z } from "zod";
import type { LocalTool } from "../core/types";
import { runValidatorAgent } from "../subagents/validator/validatorAgent";
import { runWebAgent } from "../subagents/web/webAgent";
import { runFilesAgent } from "../subagents/files/fileSearchAgent";
import { runMemoryAgent } from "../subagents/memory/memoryAgent";
import { runPanelAgent } from "../subagents/panel/panelAgent";
import { divider, renderPersonaBlock } from "../ui/render";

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

const memoryArgs = z.object({
  action: z.union([z.literal("read"), z.literal("consolidate")]),
  topic: z.string().optional(),
  context: z.string().optional(),
});

const panelArgs = z.object({
  path: z.string(),
  originalTask: z.string(),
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
      name: "delegate_to_memory",
      description:
        'Read or consolidate this project\'s memory (markdown files under memory/). Use action="read" with a topic when the user references prior style/sources/structure/activity, or to seed the start of a session. Use action="consolidate" with a context block when the user explicitly asks to remember/forget something, or after substantive work worth persisting. Memory types are style | source | structure | activity. Returns a short summary; for read this IS the recalled content.',
      jsonSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["read", "consolidate"],
            description:
              "read: recall entries matching the topic. consolidate: review the context and add/update/drop entries.",
          },
          topic: {
            type: "string",
            description:
              "For read: what to recall (e.g. 'one-pager structure'). For consolidate: optional hint about what to focus on.",
          },
          context: {
            type: "string",
            description:
              "For consolidate: a chunk of recent conversation containing the facts to consolidate. Required when action=consolidate.",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      run: async (raw) => {
        const parsed = memoryArgs.safeParse(raw);
        if (!parsed.success) {
          throw new Error(`invalid args: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
        }
        const result = await runMemoryAgent({
          action: parsed.data.action,
          topic: parsed.data.topic,
          context: parsed.data.context,
          client: deps.azureClient,
        });
        return {
          summary: result.summary,
          cost: `${result.costCents.toFixed(2)}¢`,
          steps: result.stepsUsed,
          exitReason: result.exitReason,
        };
      },
    },
    {
      kind: "local",
      name: "delegate_to_panel",
      description:
        "Send an existing .docx file through a five-persona review panel (Devil's Advocate, Supportive Editor, Domain Expert, Confused Reader, Pedantic Grammarian). Each persona defends a different value and sees prior panelists' takes, so disagreements chain naturally. Returns { turns: [{ persona, take, critiques: [{ quote, issue, severity }], engages_with }] }. Use when the user asks for richer feedback than a single validator gives, or explicitly says 'panel' / 'multiple perspectives' / 'have agents argue about this'. More expensive than delegate_to_validator (~5× model calls) — don't run on every doc.",
      jsonSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Path to the .docx file to review.",
          },
          originalTask: {
            type: "string",
            description:
              "The user's original task, verbatim or faithfully paraphrased. Grounds each panelist's assessment.",
          },
        },
        required: ["path", "originalTask"],
        additionalProperties: false,
      },
      run: async (raw) => {
        const parsed = panelArgs.safeParse(raw);
        if (!parsed.success) {
          throw new Error(`invalid args: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
        }
        const result = await runPanelAgent({
          path: parsed.data.path,
          originalTask: parsed.data.originalTask,
          client: deps.azureClient,
          onTurn: (turn, index) => {
            divider();
            console.log(renderPersonaBlock(turn, index));
          },
        });
        return {
          summary: result.summary,
          turns: result.report?.turns ?? [],
          cost: `${result.costCents.toFixed(2)}¢`,
          steps: result.stepsUsed,
          exitReason: result.exitReason,
          ...(result.parseErrors ? { parseErrors: result.parseErrors } : {}),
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
