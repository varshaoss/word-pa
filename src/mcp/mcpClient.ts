/**
 * Utility: connects to an MCP server, discovers its tools, and converts them
 * into the OpenAI ChatCompletionTool[] format so the existing agent loop can
 * consume them without changes.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { ChatCompletionTool } from "openai/resources/chat/completions";
import type { ToolExecutor } from "../agentLoop.js";

export interface McpConnection {
  client: Client;
  transport: StdioClientTransport;
  tools: ChatCompletionTool[];
  executeTool: ToolExecutor;
  close: () => Promise<void>;
}

/**
 * Spawn the MCP server, connect, list tools, and return everything the agent
 * loop needs: an OpenAI-shaped tool array and an executeTool function.
 */
export async function connectToMcpServer(
  command: string,
  args: string[],
): Promise<McpConnection> {
  const transport = new StdioClientTransport({ command, args });

  const client = new Client({ name: "word-pa-client", version: "1.0.0" });
  await client.connect(transport);

  // --- Discover tools from the server ---
  const { tools: mcpTools } = await client.listTools();

  // Convert MCP tool schemas → OpenAI function-calling format
  const tools: ChatCompletionTool[] = mcpTools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description ?? "",
      parameters: (t.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>,
    },
  }));

  // Route tool calls through the MCP client
  const executeTool: ToolExecutor = async (name, toolArgs) => {
    const result = await client.callTool({ name, arguments: toolArgs });
    // MCP returns content as an array of typed blocks; join text blocks
    const texts = (result.content as Array<{ type: string; text?: string }>)
      .filter((c) => c.type === "text" && c.text)
      .map((c) => c.text as string);
    return texts.join("\n") || "(no output from tool)";
  };

  const close = async () => {
    await client.close();
    await transport.close();
  };

  return { client, transport, tools, executeTool, close };
}
