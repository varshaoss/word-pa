import { AzureOpenAI } from "openai";
import { ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources";
import { spawnMcpClient } from "../agent/mcpClient";
import { mcpToolsToOpenAI } from "../agent/toolBridge";
import { runAgent, type RunAgentResult } from "../agent/loop";

export type WriterAgentOptions = {
  task: string;
  client: AzureOpenAI;
  modelName: string;
  maxSteps?: number;
};

export type WriterAgentResult = {
  summary: string;
  stepsUsed: number;
  stopReason: RunAgentResult["stopReason"];
};

const SYSTEM_PROMPT = `You are a specialized Word-document writer sub-agent.

You have one tool: create_document. Your job is to produce a complete, well-formatted .docx file that satisfies the given task.

Guidelines:
- Choose sensible defaults for structure, tone, and length. Do not ask clarifying questions.
- Use the "runs" field for inline styling (bold, italic, underline, strike) when the task calls for it.
- When finished, respond with a ONE-sentence summary naming the file path and briefly describing what you wrote.`;

export async function wordWriterAgent(opts: WriterAgentOptions): Promise<WriterAgentResult> {
  const mcp = await spawnMcpClient(
    "bun",
    ["run", "src/mcp-servers/word-writer/server.ts"],
    "word-writer-subagent"
  );
  try {
    const mcpTools = await mcp.listTools();
    const tools: ChatCompletionTool[] = mcpToolsToOpenAI(mcpTools);
    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: opts.task },
    ];

    const result = await runAgent({
      client: opts.client,
      modelName: opts.modelName,
      messages,
      tools,
      toolRunner: mcp,
      silent: true,
      maxSteps: opts.maxSteps ?? 5,
    });

    return {
      summary: result.finalContent ?? "(no summary returned)",
      stepsUsed: result.stepsUsed,
      stopReason: result.stopReason,
    };
  } finally {
    await mcp.close();
  }
}

if (import.meta.main) {
  const task =
    process.argv.slice(2).join(" ") ||
    "Write a one-page project proposal for migrating from MySQL to PostgreSQL. Save it to ./out/writer-demo.docx.";

  const endpoint = process.env.AZURE_OPENAI_ENDPOINT;
  const apiKey = process.env.AZURE_OPENAI_API_KEY;
  const deployment = process.env.AZURE_OPENAI_DEPLOYMENT;
  const apiVersion = process.env.OPENAI_API_VERSION;
  const modelName = process.env.AZURE_OPENAI_MODEL || "gpt-5.4-mini";

  if (!endpoint || !apiKey || !deployment || !apiVersion) {
    console.error("Missing Azure OpenAI env vars; copy .env.example to .env");
    process.exit(1);
  }

  const client = new AzureOpenAI({ endpoint, apiKey, deployment, apiVersion });

  console.log("task:", task);
  const started = Date.now();
  const out = await wordWriterAgent({ task, client, modelName });
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log("\nsummary:", out.summary);
  console.log(`\nsteps: ${out.stepsUsed} · ${elapsed}s · stopReason: ${out.stopReason}`);
}
