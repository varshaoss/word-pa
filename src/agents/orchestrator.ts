import { AzureOpenAI } from "openai";
import { createLocalToolRunner, type LocalToolDef } from "../agent/localTools";
import { mainAgentLoop } from "../Orchestrator/mainAgent";
import { wordWriterAgent } from "./wordWriter";

const ORCHESTRATOR_SYSTEM_PROMPT = `You are the Word-PA orchestrator. Users ask you in natural language to create, edit, or improve Microsoft Word documents.

You do not write documents yourself. You coordinate specialized sub-agents:
- delegate_to_writer: dispatches a writing task to the word-writer sub-agent, which produces a .docx file.

For each user request:
1. Understand the intent. If something is ambiguous, ask one short clarifying question before delegating.
2. Construct a self-contained task string for the sub-agent. Include: what to write, desired tone/length, any specific formatting requests, and the output file path.
3. Call delegate_to_writer with that task.
4. After the sub-agent returns, summarize what was produced for the user in 1-2 sentences.

Before calling a tool, briefly state what you are about to delegate.`;

export async function runOrchestrator(client: AzureOpenAI) {
  const modelName = process.env.AZURE_OPENAI_MODEL || "gpt-5.4-mini";

  const tools: LocalToolDef[] = [
    {
      name: "delegate_to_writer",
      description:
        "Delegate a writing task to the word-writer sub-agent. The sub-agent runs in its own isolated context, produces a .docx file, and returns a one-sentence summary. Provide a complete, self-contained task — the sub-agent does not see the user's history.",
      inputSchema: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description:
              "A self-contained instruction: what to write, tone, structure hints, any styling requests, and the output file path (e.g. ./out/proposal.docx).",
          },
        },
        required: ["task"],
        additionalProperties: false,
      },
      handler: async (args) => {
        const task = String(args.task ?? "");
        if (!task) return "error: missing task";
        const result = await wordWriterAgent({ task, client, modelName, maxSteps: 5 });
        return `writer sub-agent returned: ${result.summary} (steps=${result.stepsUsed}, stopReason=${result.stopReason})`;
      },
    },
  ];

  const toolRunner = createLocalToolRunner(tools);

  await mainAgentLoop(client, toolRunner, { systemPrompt: ORCHESTRATOR_SYSTEM_PROMPT });
}
