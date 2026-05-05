import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type CallToolOpts = {
  /** Override the MCP SDK's default 60s per-call timeout. ms. */
  timeoutMs?: number;
};

export type McpClientHandle = {
  listTools: () => Promise<Tool[]>;
  callTool: (
    name: string,
    args: Record<string, unknown>,
    opts?: CallToolOpts
  ) => Promise<CallToolResult>;
  close: () => Promise<void>;
};

export async function spawnMcpClient(
  command: string,
  args: string[] = [],
  clientName = "word-pa",
  env?: Record<string, string>
): Promise<McpClientHandle> {
  // The MCP SDK's StdioClientTransport only forwards a small allowlist of env vars
  // (PATH, HOME, etc.) by default — anything in `env` is merged in on top, so this
  // is how we hand secrets like API keys to a child MCP server.
  const transport = new StdioClientTransport({ command, args, stderr: "inherit", env });
  const client = new Client({ name: clientName, version: "0.1.0" });
  await client.connect(transport);

  return {
    listTools: async () => (await client.listTools()).tools,
    callTool: async (name, toolArgs, opts) =>
      (await client.callTool(
        { name, arguments: toolArgs },
        undefined,
        opts?.timeoutMs ? { timeout: opts.timeoutMs } : undefined
      )) as CallToolResult,
    close: async () => {
      await client.close();
    },
  };
}
