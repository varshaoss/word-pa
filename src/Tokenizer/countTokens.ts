import { encodeChat } from "gpt-tokenizer";
import { encode } from "gpt-tokenizer/encoding/o200k_base"; // gpt-4o and gpt 5.x encoding
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";

type ChatMessage = Parameters<typeof encodeChat>[0][number];
type SupportedModel = Parameters<typeof encodeChat>[1];

export function countMessagesTokens(
  messages: ChatCompletionMessageParam[],
  model: SupportedModel = "gpt-4o"
): number {
  const chatMessages: ChatMessage[] = messages.map((m) => ({
    role: m.role as ChatMessage["role"],
    content: typeof m.content === "string" ? m.content : "",
    ...("name" in m && m.name ? { name: m.name } : {}),
  }));

  let tokens = encodeChat(chatMessages, model).length;

  for (const m of messages) {
    if ("tool_calls" in m && m.tool_calls) {
      for (const tc of m.tool_calls) {
        if (tc.type === "function") {
          tokens += encode(tc.function.name).length;
          tokens += encode(tc.function.arguments).length;
        } else if (tc.type === "custom") {
          tokens += encode(tc.custom.name).length;
          tokens += encode(tc.custom.input).length;
        }
      }
    }
  }

  return tokens;
}

export function countTokens(text: string): number {
  return encode(text).length;
}
