import type { AzureOpenAI } from "openai";
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from "openai/resources/chat/completions";

export type ToolExecutor = (
  name: string,
  args: Record<string, unknown>,
) => Promise<string> | string;

export interface AgentLoopOptions {
  client: AzureOpenAI;
  model: string;
  messages: ChatCompletionMessageParam[];
  tools: ChatCompletionTool[];
  executeTool: ToolExecutor;
  maxSteps?: number;
  agentName?: string;
}

export async function runAgentLoop(opts: AgentLoopOptions): Promise<string> {
  const {
    client,
    model,
    messages,
    tools,
    executeTool,
    maxSteps = 10,
    agentName = "agent",
  } = opts;

  for (let step = 0; step < maxSteps; step++) {
    const response = await client.chat.completions.create({
      model,
      messages,
      tools,
      max_completion_tokens: 4096,
    });

    const choice = response.choices[0];

    if (choice.finish_reason === "stop") {
      return choice.message.content ?? "(no response)";
    }

    if (choice.finish_reason === "tool_calls" && choice.message.tool_calls) {
      messages.push(choice.message);

      for (const toolCall of choice.message.tool_calls) {
        if (toolCall.type !== "function") {
          messages.push({
            role: "tool",
            tool_call_id: toolCall.id,
            content: `Error: unsupported tool call type '${toolCall.type}'.`,
          });
          continue;
        }

        let args: Record<string, unknown>;
        try {
          args = JSON.parse(toolCall.function.arguments) as Record<string, unknown>;
        } catch (err) {
          const result = `Error: could not parse tool arguments as JSON: ${(err as Error).message}`;
          messages.push({ role: "tool", tool_call_id: toolCall.id, content: result });
          continue;
        }

        console.log(
          `\n[${agentName}] tool call: ${toolCall.function.name}(${JSON.stringify(args)})`,
        );

        let result: string;
        try {
          result = await executeTool(toolCall.function.name, args);
        } catch (err) {
          result = `Error executing ${toolCall.function.name}: ${(err as Error).message}`;
        }

        console.log(`[${agentName}] tool result: ${result}`);

        messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: result,
        });
      }

      continue;
    }

    break;
  }

  return `(${agentName} loop ended without a final response after ${maxSteps} steps)`;
}
