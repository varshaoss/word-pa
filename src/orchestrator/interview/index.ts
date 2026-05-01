import type { ChatCompletionMessageParam } from "openai/resources";
import type { InterviewSchema } from "./schemas";
import { getInterviewSchema, listInterviewTypes } from "./schemas";

export type InterviewState = {
  schema: InterviewSchema;
  originalSystemPrompt: string;
  startedAt: number;
};

export type EnterOutcome =
  | { ok: true; state: InterviewState; systemPrompt: string }
  | { ok: false; error: string };

export async function enterInterview(
  type: string,
  originalSystemPrompt: string
): Promise<EnterOutcome> {
  const schema = getInterviewSchema(type);
  if (!schema) {
    return {
      ok: false,
      error: `unknown interview type "${type}". Available: ${listInterviewTypes().join(", ")}`,
    };
  }
  const systemPrompt = await buildInterviewSystemPrompt(schema);
  return {
    ok: true,
    state: { schema, originalSystemPrompt, startedAt: Date.now() },
    systemPrompt,
  };
}

export async function buildInterviewSystemPrompt(schema: InterviewSchema): Promise<string> {
  const template = await Bun.file("src/orchestrator/interview/prompt.md").text();
  const fieldsBlock = schema.fields
    .map((f) => {
      const examples = f.exampleQuestions.map((q) => `    - "${q}"`).join("\n");
      return `- **${f.name}** — ${f.description}\n  Sample questions:\n${examples}`;
    })
    .join("\n\n");
  return template
    .replaceAll("{{docTitle}}", schema.docTitle)
    .replaceAll("{{type}}", schema.type)
    .replaceAll("{{fields}}", fieldsBlock);
}

/**
 * Walks messages added during the most recent turn and returns true if the
 * assistant successfully called `create_document` (ok: true tool result).
 * `sinceIndex` is the length of messageHistory before this turn started.
 */
export function detectGraduation(
  messages: ChatCompletionMessageParam[],
  sinceIndex: number
): boolean {
  const turnSlice = messages.slice(sinceIndex);
  const createDocCallIds = new Set<string>();
  for (const m of turnSlice) {
    if (m.role !== "assistant") continue;
    const calls = (m as { tool_calls?: Array<{ id: string; function?: { name?: string } }> })
      .tool_calls;
    if (!calls) continue;
    for (const c of calls) {
      if (c.function?.name === "create_document" && c.id) createDocCallIds.add(c.id);
    }
  }
  if (createDocCallIds.size === 0) return false;

  for (const m of turnSlice) {
    if (m.role !== "tool") continue;
    const tm = m as { tool_call_id?: string; content?: unknown };
    if (!tm.tool_call_id || !createDocCallIds.has(tm.tool_call_id)) continue;
    const content = typeof tm.content === "string" ? tm.content : "";
    try {
      const parsed = JSON.parse(content) as { ok?: boolean };
      if (parsed.ok === true) return true;
    } catch {
      // Non-JSON tool content: be conservative and treat as not-yet-graduated.
    }
  }
  return false;
}

export function formatInterviewTypeList(): string {
  return listInterviewTypes().join(", ");
}
