import type { Tool as McpSdkTool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  ChatCompletionMessageToolCall,
  ChatCompletionToolMessageParam,
} from "openai/resources";
import type { McpClientHandle } from "./mcpClient";
import type { McpTool, Tool } from "./types";

export function mcpToolsToInternal(tools: McpSdkTool[]): McpTool[] {
  return tools.map((t) => ({
    kind: "mcp",
    name: t.name,
    description: t.description ?? "",
    jsonSchema: (t.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>,
  }));
}

export async function dispatchTool(
  call: ChatCompletionMessageToolCall,
  tools: Tool[],
  mcp?: McpClientHandle
): Promise<ChatCompletionToolMessageParam> {
  return { role: "tool", tool_call_id: call.id, content: await runOne(call, tools, mcp) };
}

async function runOne(
  call: ChatCompletionMessageToolCall,
  tools: Tool[],
  mcp?: McpClientHandle
): Promise<string> {
  if (call.type !== "function") {
    return errResult(`unsupported tool call type: ${call.type}`);
  }
  const tool = tools.find((t) => t.name === call.function.name);
  if (!tool) return errResult(`unknown tool: ${call.function.name}`);

  let args: Record<string, unknown>;
  try {
    args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
  } catch (err) {
    return errResult(`invalid JSON arguments: ${String(err)}`);
  }

  try {
    if (tool.kind === "mcp") {
      if (!mcp) return errResult("MCP client not available for MCP tool");
      const result = (await mcp.callTool(call.function.name, args)) as CallToolResult;
      const text = result.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("");
      return JSON.stringify({ ok: !result.isError, result: text });
    }
    const out = await tool.run(args);
    const text = typeof out === "string" ? out : JSON.stringify(out);
    return JSON.stringify({ ok: true, result: text });
  } catch (err) {
    return errResult(err instanceof Error ? err.message : String(err));
  }
}

function errResult(message: string): string {
  return JSON.stringify({ ok: false, error: message });
}
