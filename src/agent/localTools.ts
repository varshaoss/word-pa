import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export type ToolRunner = {
  listTools: () => Promise<Tool[]>;
  callTool: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>;
};

export type LocalToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<string>;
};

export function createLocalToolRunner(tools: LocalToolDef[]): ToolRunner {
  const toolsByName = new Map(tools.map((t) => [t.name, t]));

  const asMcpTool = (t: LocalToolDef): Tool => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema as Tool["inputSchema"],
  });

  return {
    listTools: async () => tools.map(asMcpTool),
    callTool: async (name, args) => {
      const tool = toolsByName.get(name);
      if (!tool) {
        return {
          content: [{ type: "text", text: `unknown local tool: ${name}` }],
          isError: true,
        };
      }
      try {
        const result = await tool.handler(args);
        return { content: [{ type: "text", text: result }], isError: false };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { content: [{ type: "text", text: msg }], isError: true };
      }
    },
  };
}
