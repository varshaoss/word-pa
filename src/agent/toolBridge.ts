import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  ChatCompletionTool,
  ChatCompletionMessageToolCall,
  ChatCompletionToolMessageParam,
} from "openai/resources";
import type { McpClientHandle } from "./mcpClient";

// maps MCP tools to OpenAI ChatCompletionTool format for function calls
export function mcpToolsToOpenAI(tools: Tool[]): ChatCompletionTool[] {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description ?? "",
      parameters: (t.inputSchema ?? { type: "object", properties: {} }) as Record<string, unknown>,
    },
  }));
}

export async function executeToolCalls(
  mcp: McpClientHandle,
  toolCalls: ChatCompletionMessageToolCall[]
): Promise<ChatCompletionToolMessageParam[]> {
  const out: ChatCompletionToolMessageParam[] = [];
  for (const call of toolCalls) {
    out.push({ role: "tool", tool_call_id: call.id, content: await runOne(mcp, call) });
  }
  return out;
}

async function runOne(mcp: McpClientHandle, call: ChatCompletionMessageToolCall): Promise<string> {
  if (call.type !== "function") {
    return errResult(`unsupported tool call type: ${call.type}`);
  }
  let args: Record<string, unknown>;
  try {
    args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
  } catch (err) {
    return errResult(`invalid JSON arguments: ${String(err)}`);
  }
  try {
    const result = (await mcp.callTool(call.function.name, args)) as CallToolResult;
    const text = result.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("");
    return JSON.stringify({ ok: !result.isError, result: text });
  } catch (err) {
    return errResult(err instanceof Error ? err.message : String(err));
  }
}

function errResult(message: string): string {
  return JSON.stringify({ ok: false, error: message });
}
