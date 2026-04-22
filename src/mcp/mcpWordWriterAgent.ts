/**
 * MCP-based Word Writer Agent.
 *
 * Same role as wordWriterAgent.ts, but instead of hardcoded tool definitions
 * it connects to the MCP word-writer server, discovers tools dynamically,
 * and routes tool calls through the MCP protocol.
 */
import type { AzureOpenAI } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { runAgentLoop } from "../agentLoop.js";
import { connectToMcpServer } from "./mcpClient.js";

const SYSTEM_PROMPT = `You are the Word Writer sub-agent. You receive a single task from the orchestrator and produce a formatted .docx file.

Rules:
- Call create_document exactly once with the full structured content for the task.
- Choose sensible headings and sections yourself — the orchestrator gives intent, you choose structure.
- After create_document returns, respond with a short summary (1-2 sentences) stating the file path and what was written. Do not call more tools after that.`;

export interface McpWordWriterAgentInput {
  client: AzureOpenAI;
  model: string;
  task: string;
}

export async function runMcpWordWriterAgent(input: McpWordWriterAgentInput): Promise<string> {
  // 1. Spawn the MCP server and discover tools
  const mcp = await connectToMcpServer("bun", [
    "run",
    "src/mcp/wordWriterServer.ts",
  ]);

  console.log(
    `\n[mcp-word-writer] Connected to MCP server — discovered ${mcp.tools.length} tool(s): ${mcp.tools.map((t) => ("function" in t ? t.function.name : "unknown")).join(", ")}`,
  );

  try {
    // 2. Run the agent loop — reuses the SAME loop, just with MCP-provided tools
    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: input.task },
    ];

    return await runAgentLoop({
      client: input.client,
      model: input.model,
      messages,
      tools: mcp.tools,
      executeTool: mcp.executeTool, // calls go through MCP protocol
      maxSteps: 5,
      agentName: "mcp-word-writer",
    });
  } finally {
    // 3. Always clean up the MCP connection
    await mcp.close();
  }
}
