import type { AzureOpenAI } from "openai";
import { z } from "zod";
import type { LocalTool } from "../core/types";
import { runValidatorAgent } from "../subagents/validator/agent";

export type DelegateDeps = {
  azureClient: AzureOpenAI;
};

const validatorArgs = z.object({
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
  ];
}
