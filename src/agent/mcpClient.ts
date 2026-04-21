import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type McpClientHandle = {
  listTools: () => Promise<Tool[]>;
  callTool: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>;
  close: () => Promise<void>;
};

export async function spawnMcpClient(
  command: string,
  args: string[] = [],
  clientName = "word-pa"
): Promise<McpClientHandle> {
  const transport = new StdioClientTransport({ command, args, stderr: "inherit" });
  const client = new Client({ name: clientName, version: "0.1.0" });
  await client.connect(transport);

  return {
    listTools: async () => (await client.listTools()).tools,
    callTool: async (name, toolArgs) =>
      (await client.callTool({ name, arguments: toolArgs })) as CallToolResult,
    close: async () => {
      await client.close();
    },
  };
}
