import type { AzureOpenAI } from "openai";
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
import { createDocument } from "./wordWriter.js";
import type { DocumentInput } from "./wordWriter.js";
import { runAgentLoop } from "./agentLoop.js";

const SYSTEM_PROMPT = `You are the Word Writer sub-agent. You receive a single task from the orchestrator and produce a formatted .docx file.

Rules:
- Call create_document exactly once with the full structured content for the task.
- Choose sensible headings and sections yourself — the orchestrator gives intent, you choose structure.
- After create_document returns, respond with a short summary (1-2 sentences) stating the file path and what was written. Do not call more tools after that.`;

const tools: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "create_document",
      description:
        "Creates a formatted Word (.docx) document from structured content and saves it to the user's Documents folder.",
      parameters: {
        type: "object",
        properties: {
          filename: {
            type: "string",
            description: "The filename for the document, e.g. 'proposal.docx'",
          },
          title: { type: "string", description: "The main title of the document" },
          sections: {
            type: "array",
            description: "The sections of the document",
            items: {
              type: "object",
              properties: {
                heading: { type: "string", description: "Section heading" },
                content: { type: "string", description: "Section body text" },
              },
              required: ["heading", "content"],
            },
          },
        },
        required: ["filename", "title", "sections"],
      },
    },
  },
];

async function executeTool(name: string, args: Record<string, unknown>): Promise<string> {
  if (name === "create_document") {
    const filePath = await createDocument(args as unknown as DocumentInput);
    return `Document created successfully at: ${filePath}`;
  }
  return `Unknown tool: ${name}`;
}

export interface WordWriterAgentInput {
  client: AzureOpenAI;
  model: string;
  task: string;
}

export async function runWordWriterAgent(input: WordWriterAgentInput): Promise<string> {
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: input.task },
  ];

  return runAgentLoop({
    client: input.client,
    model: input.model,
    messages,
    tools,
    executeTool,
    maxSteps: 5,
    agentName: "word-writer",
  });
}
