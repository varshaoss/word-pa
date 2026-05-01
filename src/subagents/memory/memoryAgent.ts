import type { AzureOpenAI } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources";
import { spawnMcpClient } from "../../core/mcpClient";
import { mcpToolsToInternal } from "../../core/toolBridge";
import { agentLoop } from "../../core/agentLoop";
import type { AgentResult } from "../../core/types";

const MAX_STEPS = 8;
const MAX_COST_CENTS = 10;

export type MemoryAction = "read" | "consolidate";

export type MemoryInput = {
  action: MemoryAction;
  topic?: string;
  context?: string;
  client: AzureOpenAI;
};

export async function runMemoryAgent(input: MemoryInput): Promise<AgentResult> {
  const model =
    process.env.AZURE_OPENAI_MEMORY_MODEL || process.env.AZURE_OPENAI_MODEL || "gpt-5.4-mini";
  const systemPrompt = await Bun.file("src/subagents/memory/prompt.md").text();

  if (input.action === "consolidate" && !input.context) {
    return {
      summary: "consolidate called without context — nothing to do.",
      costCents: 0,
      stepsUsed: 0,
      exitReason: "error",
    };
  }

  // StdioClientTransport only forwards a tiny env allowlist (PATH, HOME, ...);
  // forward MEMORY_DIR explicitly so test/dev overrides reach the child.
  const childEnv: Record<string, string> = {};
  if (process.env.MEMORY_DIR) childEnv.MEMORY_DIR = process.env.MEMORY_DIR;

  let mcp;
  try {
    mcp = await spawnMcpClient(
      "bun",
      ["run", "src/mcp-servers/memory/server.ts"],
      "word-pa-memory",
      Object.keys(childEnv).length > 0 ? childEnv : undefined
    );
  } catch (err) {
    return {
      summary: `memory MCP failed to start: ${err instanceof Error ? err.message : String(err)}`,
      costCents: 0,
      stepsUsed: 0,
      exitReason: "error",
    };
  }

  try {
    const tools = mcpToolsToInternal(await mcp.listTools());

    const userParts = [`Action: ${input.action}`];
    if (input.action === "read") {
      userParts.push(`Topic: ${input.topic ?? "(none — return the full index)"}`);
    } else {
      userParts.push(`Context:\n${input.context}`);
      if (input.topic) userParts.push(`Hint: ${input.topic}`);
    }

    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: systemPrompt },
      { role: "user", content: userParts.join("\n\n") },
    ];

    return await agentLoop({
      client: input.client,
      model,
      messages,
      tools,
      mcp,
      maxSteps: MAX_STEPS,
      maxCostCents: MAX_COST_CENTS,
    });
  } finally {
    await mcp.close();
  }
}
