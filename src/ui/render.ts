import pc from "picocolors";

export function divider() {
  const width = process.stdout.columns ?? 80;
  console.log(pc.dim("─".repeat(width)));
}

export type MarkdownStream = {
  write(delta: string): string;
  flush(): string;
  reset(): void;
};

// Line-buffered markdown renderer for streamed assistant text. Inline tokens
// (bold/italic/code) that span a newline won't be rendered, but headings,
// lists, and same-line emphasis work — which covers the streaming case.
export function createMarkdownStream(): MarkdownStream {
  let buf = "";
  return {
    write(delta: string): string {
      buf += delta;
      let out = "";
      let idx = buf.indexOf("\n");
      while (idx !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        out += renderMarkdownLine(line) + "\n";
        idx = buf.indexOf("\n");
      }
      return out;
    },
    flush(): string {
      if (!buf) return "";
      const line = buf;
      buf = "";
      return renderMarkdownLine(line);
    },
    reset(): void {
      buf = "";
    },
  };
}

function renderMarkdownLine(line: string): string {
  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) {
    const level = heading[1].length;
    const text = renderInlineMarkdown(heading[2]);
    if (level === 1) return pc.bold(pc.cyan(text));
    if (level === 2) return pc.bold(pc.blue(text));
    return pc.bold(text);
  }
  const ul = /^(\s*)[-*+]\s+(.*)$/.exec(line);
  if (ul) return `${ul[1]}${pc.cyan("•")} ${renderInlineMarkdown(ul[2])}`;
  const ol = /^(\s*)(\d+)\.\s+(.*)$/.exec(line);
  if (ol) return `${ol[1]}${pc.cyan(`${ol[2]}.`)} ${renderInlineMarkdown(ol[3])}`;
  return renderInlineMarkdown(line);
}

function renderInlineMarkdown(text: string): string {
  let out = text.replace(/`([^`]+)`/g, (_, c: string) => pc.yellow(c));
  out = out.replace(/\*\*([^*\n]+)\*\*/g, (_, c: string) => pc.bold(c));
  out = out.replace(/__([^_\n]+)__/g, (_, c: string) => pc.bold(c));
  out = out.replace(/(?<![*\w])\*([^*\n]+)\*(?!\w)/g, (_, c: string) => pc.italic(c));
  out = out.replace(/(?<![_\w])_([^_\n]+)_(?!\w)/g, (_, c: string) => pc.italic(c));
  return out;
}

export function formatToolCall(name: string, rawArgs: string): string {
  let args: unknown;
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return `${name}(…)`;
  }
  if (name === "create_document" && isRecord(args)) {
    const path = typeof args.path === "string" ? args.path : "?";
    const kinds = summarizeSections(args.sections);
    return `${name}(path=${path}${kinds ? `, ${kinds}` : ""})`;
  }
  if (
    (name === "read_document" ||
      name === "list_sections" ||
      name === "get_section" ||
      name === "delegate_to_validator") &&
    isRecord(args)
  ) {
    const path = typeof args.path === "string" ? args.path : "?";
    const extra =
      typeof args.heading === "string" ? `, heading=${JSON.stringify(args.heading)}` : "";
    return `${name}(path=${path}${extra})`;
  }
  if (name === "delegate_to_web" && isRecord(args)) {
    const q = typeof args.query === "string" ? args.query : "?";
    const m = typeof args.maxResults === "number" ? `, max=${args.maxResults}` : "";
    const truncated = q.length > 60 ? `${q.slice(0, 57)}…` : q;
    return `${name}(query=${JSON.stringify(truncated)}${m})`;
  }
  if (name === "delegate_to_memory" && isRecord(args)) {
    const action = typeof args.action === "string" ? args.action : "?";
    const topic = typeof args.topic === "string" ? args.topic : undefined;
    const ctxLen = typeof args.context === "string" ? args.context.length : 0;
    const parts = [`action=${action}`];
    if (topic) {
      const t = topic.length > 60 ? `${topic.slice(0, 57)}…` : topic;
      parts.push(`topic=${JSON.stringify(t)}`);
    }
    if (ctxLen > 0) parts.push(`context=[${ctxLen} chars]`);
    return `${name}(${parts.join(", ")})`;
  }
  return `${name}(${compactArgs(args)})`;
}

export function formatToolResult(
  rawContent: string,
  toolName?: string
): { text: string; ok: boolean } {
  try {
    const parsed = JSON.parse(rawContent);
    if (isRecord(parsed)) {
      const ok = parsed.ok !== false;
      const text =
        typeof parsed.result === "string"
          ? parsed.result
          : typeof parsed.error === "string"
            ? parsed.error
            : rawContent;
      if (toolName === "delegate_to_validator" && ok && typeof parsed.result === "string") {
        const pretty = summarizeValidatorReport(parsed.result);
        if (pretty) return { text: pretty, ok };
      }
      if (toolName === "delegate_to_web" && ok && typeof parsed.result === "string") {
        const pretty = summarizeWebReport(parsed.result);
        if (pretty) return { text: pretty, ok };
      }
      return { text: text.length > 300 ? `${text.slice(0, 297)}…` : text, ok };
    }
  } catch {
    // fall through
  }
  return { text: rawContent, ok: true };
}

function summarizeValidatorReport(resultText: string): string | null {
  try {
    const inner = JSON.parse(resultText);
    if (!isRecord(inner)) return null;
    const verdict = typeof inner.verdict === "string" ? inner.verdict : "?";
    const summary = typeof inner.summary === "string" ? inner.summary : "";
    const steps = typeof inner.steps === "number" ? inner.steps : "?";
    const cost = typeof inner.cost === "string" ? inner.cost : "?";
    return `[${verdict}] ${summary} (${steps} steps, ${cost})`;
  } catch {
    return null;
  }
}

function summarizeWebReport(resultText: string): string | null {
  try {
    const inner = JSON.parse(resultText);
    if (!isRecord(inner)) return null;
    const summary = typeof inner.summary === "string" ? inner.summary : "";
    const sourceCount = Array.isArray(inner.sources) ? inner.sources.length : 0;
    const steps = typeof inner.steps === "number" ? inner.steps : "?";
    const cost = typeof inner.cost === "string" ? inner.cost : "?";
    const truncated = summary.length > 160 ? `${summary.slice(0, 157)}…` : summary;
    return `[${sourceCount} sources] ${truncated} (${steps} steps, ${cost})`;
  } catch {
    return null;
  }
}

function summarizeSections(sections: unknown): string {
  if (!Array.isArray(sections)) return "";
  const counts: Record<string, number> = {};
  for (const s of sections) {
    const k = isRecord(s) && typeof s.type === "string" ? s.type : "?";
    counts[k] = (counts[k] ?? 0) + 1;
  }
  const parts = Object.entries(counts).map(([k, v]) => `${v} ${k}`);
  return `${sections.length} sections (${parts.join(", ")})`;
}

function compactArgs(args: unknown): string {
  if (!isRecord(args)) return "";
  return Object.entries(args)
    .map(([k, v]) => `${k}=${compactValue(v)}`)
    .join(", ");
}

function compactValue(v: unknown): string {
  if (typeof v === "string") {
    return v.length > 40 ? `"${v.slice(0, 37)}…"` : JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.length}]`;
  if (v && typeof v === "object") return "{…}";
  return JSON.stringify(v);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
