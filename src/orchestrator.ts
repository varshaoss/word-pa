import type { AzureOpenAI } from "openai";
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { runAgentLoop } from "./agentLoop.js";
import { runWordWriterAgent } from "./wordWriterAgent.js";

const SYSTEM_PROMPT = `You are Word-PA, the orchestrator of a multi-agent personal Word assistant.

You do not create documents yourself. You decompose the user's request and delegate to specialized sub-agents, then synthesize the result for the user.

Available sub-agents (exposed as tools):
- delegate_to_word_writer: creates a new .docx file from a natural-language task description.

Rules:
- When the user asks for a new document, call delegate_to_word_writer with a clear task description. Include any constraints the user gave (tone, length, audience, file name).
- After the sub-agent returns its summary, write a short final reply to the user that confirms what was done and mentions the file path. Do not call more tools after that.
- If the request is not about Word documents, respond directly without delegating.`;

interface OrchestratorContext {
  client: AzureOpenAI;
  model: string;
}

function buildTools(): ChatCompletionTool[] {
  return [
    {
      type: "function",
      function: {
        name: "delegate_to_word_writer",
        description:
          "Delegates a document-creation task to the Word Writer sub-agent. The sub-agent will choose structure, write content, and produce a .docx file. Returns the sub-agent's summary including the file path.",
        parameters: {
          type: "object",
          properties: {
            task: {
              type: "string",
              description:
                "A self-contained description of the document to create, including topic, audience, tone, structure hints, and filename if the user specified one.",
            },
          },
          required: ["task"],
        },
      },
    },
  ];
}

function buildExecutor(ctx: OrchestratorContext) {
  return async (name: string, args: Record<string, unknown>): Promise<string> => {
    if (name === "delegate_to_word_writer") {
      const task = args.task;
      if (typeof task !== "string" || task.length === 0) {
        return "Error: delegate_to_word_writer requires a non-empty 'task' string.";
      }
      return runWordWriterAgent({ client: ctx.client, model: ctx.model, task });
    }
    return `Unknown tool: ${name}`;
  };
}

export interface OrchestratorInput {
  client: AzureOpenAI;
  model: string;
  userMessage: string;
}

export async function runOrchestrator(input: OrchestratorInput): Promise<string> {
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: input.userMessage },
  ];

  return runAgentLoop({
    client: input.client,
    model: input.model,
    messages,
    tools: buildTools(),
    executeTool: buildExecutor({ client: input.client, model: input.model }),
    maxSteps: 10,
    agentName: "orchestrator",
  });
}
