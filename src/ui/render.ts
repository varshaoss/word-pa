import pc from "picocolors";

export function divider() {
  const width = process.stdout.columns ?? 80;
  console.log(pc.dim("─".repeat(width)));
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
  return `${name}(${compactArgs(args)})`;
}

export function formatToolResult(rawContent: string): { text: string; ok: boolean } {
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
      return { text, ok };
    }
  } catch {
    // fall through
  }
  return { text: rawContent, ok: true };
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
