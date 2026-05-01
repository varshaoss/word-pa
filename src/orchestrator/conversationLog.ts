import { mkdir, appendFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ChatCompletionMessageParam } from "openai/resources";

export type ConversationLog = {
  path: string;
  append: (history: ChatCompletionMessageParam[]) => Promise<void>;
};

function isoStamp(d = new Date()): string {
  // 2026-05-01T14-23-11Z — Windows-safe (no colons), no fractional seconds.
  return d
    .toISOString()
    .replace(/:/g, "-")
    .replace(/\.\d+Z$/, "Z");
}

export async function createConversationLog(): Promise<ConversationLog> {
  const memoryDir = resolve(process.env.MEMORY_DIR ?? "./memory");
  const dir = join(memoryDir, "conversations");
  await mkdir(dir, { recursive: true });
  const path = join(dir, `session-${isoStamp()}.md`);
  await writeFile(path, `# Session ${new Date().toISOString()}\n`, "utf8");
  let lastWritten = 0;

  return {
    path,
    async append(history) {
      const fresh = history.slice(lastWritten);
      lastWritten = history.length;
      const out = fresh
        .map(formatMessage)
        .filter((s) => s.length > 0)
        .join("");
      if (out) await appendFile(path, out, "utf8");
    },
  };
}

function formatMessage(m: ChatCompletionMessageParam): string {
  if (m.role === "user") {
    const text = typeof m.content === "string" ? m.content.trim() : "";
    return text ? `\n## user\n\n${text}\n` : "";
  }
  if (m.role === "assistant") {
    const text = typeof m.content === "string" ? m.content.trim() : "";
    return text ? `\n## assistant\n\n${text}\n` : "";
  }
  // system / tool / function messages: skip — transcript is the human-readable conversation.
  return "";
}
