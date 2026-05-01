import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const MEMORY_DIR = resolve(process.env.MEMORY_DIR ?? "./memory");
const INDEX_FILE = "MEMORY.md";

const TYPES = ["style", "source", "structure", "activity"] as const;
type MemoryType = (typeof TYPES)[number];

const memoryTypeSchema = z.enum(["style", "source", "structure", "activity"]);

const NAME_RE = /^[a-z0-9_-]+$/;

type Entry = {
  name: string;
  type: MemoryType;
  description: string;
  created: string;
  updated: string;
  body: string;
};

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errorResult(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

function validName(name: string): boolean {
  return NAME_RE.test(name);
}

async function ensureDir(): Promise<void> {
  await mkdir(MEMORY_DIR, { recursive: true });
}

function entryPath(name: string): string {
  return join(MEMORY_DIR, `${name}.md`);
}

function indexPath(): string {
  return join(MEMORY_DIR, INDEX_FILE);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function buildEntryFile(e: Entry): string {
  return [
    "---",
    `name: ${e.name}`,
    `description: ${e.description}`,
    `type: ${e.type}`,
    `created: ${e.created}`,
    `updated: ${e.updated}`,
    "---",
    "",
    e.body.trimEnd(),
    "",
  ].join("\n");
}

function parseEntryFile(text: string): Entry | null {
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("\n---", 4);
  if (end === -1) return null;
  const fmText = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\n/, "");
  const fm: Record<string, string> = {};
  for (const line of fmText.split("\n")) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k) fm[k] = v;
  }
  if (!fm.name || !fm.type || !TYPES.includes(fm.type as MemoryType)) return null;
  return {
    name: fm.name,
    type: fm.type as MemoryType,
    description: fm.description ?? "",
    created: fm.created ?? "",
    updated: fm.updated ?? "",
    body,
  };
}

async function readEntryFile(name: string): Promise<Entry | null> {
  try {
    const text = await readFile(entryPath(name), "utf8");
    return parseEntryFile(text);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function readIndex(): Promise<string> {
  try {
    return await readFile(indexPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw err;
  }
}

function indexLineMatch(name: string): RegExp {
  const escaped = name.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  return new RegExp(`\\(${escaped}\\.md\\)`);
}

function buildIndexLine(e: Entry): string {
  const linkText = e.description || e.name;
  return `- [${linkText}](${e.name}.md) [${e.type}]`;
}

async function upsertIndex(e: Entry): Promise<void> {
  const existing = await readIndex();
  const lines = existing ? existing.split("\n") : [];
  const newLine = buildIndexLine(e);
  const re = indexLineMatch(e.name);
  let replaced = false;
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) {
      lines[i] = newLine;
      replaced = true;
      break;
    }
  }
  if (!replaced) {
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    lines.push(newLine);
  }
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  await writeFile(indexPath(), lines.join("\n") + "\n", "utf8");
}

async function removeFromIndex(name: string): Promise<void> {
  const existing = await readIndex();
  if (!existing) return;
  const lines = existing.split("\n");
  const re = indexLineMatch(name);
  const filtered = lines.filter((l) => !re.test(l));
  if (filtered.length === lines.length) return;
  while (filtered.length && filtered[filtered.length - 1] === "") filtered.pop();
  await writeFile(indexPath(), filtered.length ? filtered.join("\n") + "\n" : "", "utf8");
}

const server = new McpServer({ name: "word-pa-memory", version: "0.1.0" });

server.registerTool(
  "list_memory",
  {
    description:
      "List the project's memory index (MEMORY.md). Optionally filter to a single type. Returns the raw index text — short pointers like `- [title](slug.md) [type]`.",
    inputSchema: {
      type: memoryTypeSchema
        .optional()
        .describe("Optional filter: style | source | structure | activity."),
    },
  },
  async ({ type }) => {
    try {
      const text = await readIndex();
      if (!text.trim()) return textResult("(no memory entries yet)");
      if (!type) return textResult(text);
      const filtered = text
        .split("\n")
        .filter((l) => l.includes(`[${type}]`))
        .join("\n");
      return textResult(filtered || `(no memory entries of type "${type}")`);
    } catch (err) {
      return errorResult(`list_memory failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
);

server.registerTool(
  "read_memory",
  {
    description:
      "Read a single memory entry by name. Returns the full file text including frontmatter and body.",
    inputSchema: {
      name: z.string().describe("Entry slug (filename without .md). Must match [a-z0-9_-]+."),
    },
  },
  async ({ name }) => {
    if (!validName(name)) return errorResult(`invalid name "${name}" — use [a-z0-9_-]+`);
    try {
      const text = await readFile(entryPath(name), "utf8").catch(() => null);
      if (text === null) return errorResult(`no memory entry named "${name}"`);
      return textResult(text);
    } catch (err) {
      return errorResult(`read_memory failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
);

server.registerTool(
  "write_memory",
  {
    description:
      "Create or overwrite a memory entry. type ∈ {style, source, structure, activity}. Updates the index. If an entry with the same name exists, body and description are replaced and `updated` is bumped (created is preserved).",
    inputSchema: {
      name: z
        .string()
        .describe("Entry slug; lowercase letters, digits, _ or -. Becomes the filename."),
      type: memoryTypeSchema,
      description: z.string().describe("One-line summary used as the index link text."),
      body: z.string().describe("The memory body in markdown."),
    },
  },
  async ({ name, type, description, body }) => {
    if (!validName(name)) return errorResult(`invalid name "${name}" — use [a-z0-9_-]+`);
    try {
      await ensureDir();
      const today = todayIso();
      const existing = await readEntryFile(name).catch(() => null);
      const entry: Entry = {
        name,
        type,
        description,
        created: existing?.created || today,
        updated: today,
        body,
      };
      await writeFile(entryPath(name), buildEntryFile(entry), "utf8");
      await upsertIndex(entry);
      return textResult(
        JSON.stringify({ ok: true, name, type, action: existing ? "updated" : "created" }, null, 2)
      );
    } catch (err) {
      return errorResult(
        `write_memory failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
);

server.registerTool(
  "delete_memory",
  {
    description: "Delete a memory entry and its index line.",
    inputSchema: {
      name: z.string(),
    },
  },
  async ({ name }) => {
    if (!validName(name)) return errorResult(`invalid name "${name}" — use [a-z0-9_-]+`);
    try {
      try {
        await unlink(entryPath(name));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          return errorResult(`no memory entry named "${name}"`);
        }
        throw err;
      }
      await removeFromIndex(name);
      return textResult(JSON.stringify({ ok: true, name, action: "deleted" }, null, 2));
    } catch (err) {
      return errorResult(
        `delete_memory failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
