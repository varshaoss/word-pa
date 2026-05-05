import pc from "picocolors";
import type { PanelTurn } from "../core/types";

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
      if (toolName === "delegate_to_panel" && ok && typeof parsed.result === "string") {
        const pretty = summarizePanelReport(parsed.result);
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

function summarizePanelReport(resultText: string): string | null {
  try {
    const inner = JSON.parse(resultText);
    if (!isRecord(inner)) return null;
    const turnsRaw = inner.turns;
    if (!Array.isArray(turnsRaw) || turnsRaw.length === 0) {
      const summary = typeof inner.summary === "string" ? inner.summary : "";
      return summary || null;
    }
    const turns = turnsRaw as PanelTurn[];
    const board = renderPanelBoard(turns);
    const majors = turns.flatMap((t) => t.critiques.filter((c) => c.severity === "major"));
    const cost = typeof inner.cost === "string" ? inner.cost : "?";
    const steps = typeof inner.steps === "number" ? inner.steps : "?";
    const summaryLine = `${turns.length} panelists · ${majors.length} major critique(s) (${steps} steps, ${cost})`;
    return `${board}\n${pc.dim(summaryLine)}`;
  } catch {
    return null;
  }
}

export function renderPersonaBlock(turn: PanelTurn, index: number): string {
  const lines: string[] = [];
  lines.push(pc.bold(pc.cyan(`Panelist ${index + 1}: ${turn.persona}`)));
  lines.push("");
  lines.push(turn.take);
  if (turn.critiques.length > 0) {
    lines.push("");
    for (const c of turn.critiques) {
      const tag = c.severity === "major" ? pc.red("major") : pc.yellow("minor");
      const quote = c.quote.length > 100 ? `${c.quote.slice(0, 97)}…` : c.quote;
      lines.push(`  ${pc.dim("•")} [${tag}] ${pc.italic(`"${quote}"`)} — ${c.issue}`);
    }
  }
  if (turn.engages_with.length > 0) {
    lines.push("");
    lines.push(pc.dim(`  engaged with: ${turn.engages_with.join(", ")}`));
  }
  return lines.join("\n");
}

export function renderPanelBoard(turns: PanelTurn[]): string {
  if (turns.length === 0) return "";
  const totalWidth = process.stdout.columns ?? 100;
  const numCols = turns.length;
  // Want ≥18 chars of usable cell width before falling back to a single-row layout.
  const minTotalWidth = numCols * 18 + (numCols + 1);
  if (totalWidth < minTotalWidth) return renderPanelBoardCompact(turns);

  const cellWidth = Math.floor((totalWidth - (numCols + 1)) / numCols);
  const maxTakeLines = 4;

  type CellRow = { text: string; style: "header" | "rule" | "body" | "badge" };
  const cells: CellRow[][] = turns.map((t) => {
    const rows: CellRow[] = [];
    rows.push({ text: padCell(truncate(t.persona, cellWidth), cellWidth), style: "header" });
    rows.push({ text: "─".repeat(cellWidth), style: "rule" });
    const takeLines = wrapToWidth(t.take, cellWidth).slice(0, maxTakeLines);
    for (const l of takeLines) rows.push({ text: padCell(l, cellWidth), style: "body" });
    rows.push({ text: padCell("", cellWidth), style: "body" });
    const majors = t.critiques.filter((c) => c.severity === "major").length;
    const badge = `${t.critiques.length} crit · ${majors} major`;
    rows.push({ text: padCell(truncate(badge, cellWidth), cellWidth), style: "badge" });
    return rows;
  });

  const maxRows = Math.max(...cells.map((c) => c.length));
  for (const col of cells)
    while (col.length < maxRows) col.push({ text: " ".repeat(cellWidth), style: "body" });

  const top = `┌${cells.map(() => "─".repeat(cellWidth)).join("┬")}┐`;
  const bottom = `└${cells.map(() => "─".repeat(cellWidth)).join("┴")}┘`;

  const out: string[] = [pc.dim(top)];
  for (let r = 0; r < maxRows; r++) {
    let row = pc.dim("│");
    for (let c = 0; c < numCols; c++) {
      const { text, style } = cells[c][r];
      let coloured: string;
      if (style === "header") coloured = pc.bold(pc.cyan(text));
      else if (style === "rule") coloured = pc.dim(text);
      else if (style === "badge") {
        const majors = turns[c].critiques.filter((cc) => cc.severity === "major").length;
        coloured = majors > 0 ? pc.red(text) : pc.yellow(text);
      } else coloured = text;
      row += coloured + pc.dim("│");
    }
    out.push(row);
  }
  out.push(pc.dim(bottom));
  return out.join("\n");
}

function renderPanelBoardCompact(turns: PanelTurn[]): string {
  const out: string[] = [];
  out.push(pc.bold(pc.cyan("PANEL SUMMARY")));
  out.push(pc.dim("─".repeat(20)));
  turns.forEach((t, i) => {
    const majors = t.critiques.filter((c) => c.severity === "major").length;
    const badgeText = `${t.critiques.length} crit · ${majors} major`;
    const badge = majors > 0 ? pc.red(badgeText) : pc.yellow(badgeText);
    const take = t.take.length > 80 ? `${t.take.slice(0, 77)}…` : t.take;
    out.push(`${pc.bold(`${i + 1}. ${t.persona}`)} ${pc.dim("(")}${badge}${pc.dim(")")}`);
    out.push(`   ${pc.dim("→")} ${take}`);
  });
  return out.join("\n");
}

function wrapToWidth(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const word of words) {
    const tryNext = cur ? `${cur} ${word}` : word;
    if (tryNext.length <= width) {
      cur = tryNext;
      continue;
    }
    if (cur) out.push(cur);
    if (word.length > width) {
      let rest = word;
      while (rest.length > width) {
        out.push(rest.slice(0, width));
        rest = rest.slice(width);
      }
      cur = rest;
    } else {
      cur = word;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function padCell(text: string, width: number): string {
  if (text.length >= width) return text.slice(0, width);
  return text + " ".repeat(width - text.length);
}

function truncate(text: string, width: number): string {
  if (text.length <= width) return text;
  if (width <= 1) return text.slice(0, width);
  return `${text.slice(0, width - 1)}…`;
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
