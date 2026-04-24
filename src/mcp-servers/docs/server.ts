import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
} from "docx";
import mammoth from "mammoth";
import { writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const runSchema = z.object({
  text: z.string(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strike: z.boolean().optional(),
});

type Run = z.infer<typeof runSchema>;

const headingSchema = z.object({
  type: z.literal("heading"),
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  text: z.string().optional(),
  runs: z.array(runSchema).optional().describe("Use instead of `text` for inline styling."),
});

const paragraphSchema = z.object({
  type: z.literal("paragraph"),
  text: z.string().optional(),
  runs: z.array(runSchema).optional().describe("Use instead of `text` for inline styling."),
});

const listSchema = z.object({
  type: z.literal("list"),
  items: z.array(z.string()).min(1),
  ordered: z.boolean().optional(),
});

const tableSchema = z.object({
  type: z.literal("table"),
  rows: z.array(z.array(z.string())).min(1),
});

const sectionSchema = z.discriminatedUnion("type", [
  headingSchema,
  paragraphSchema,
  listSchema,
  tableSchema,
]);

type Section = z.infer<typeof sectionSchema>;

const createDocInput = {
  path: z.string().describe("Destination file path for the .docx, e.g. ./out/proposal.docx"),
  sections: z
    .array(sectionSchema)
    .min(1)
    .describe("Ordered content blocks that make up the document"),
};

const readDocInput = {
  path: z.string().describe("Path to an existing .docx file to read"),
};

const listSectionsInput = {
  path: z.string().describe("Path to an existing .docx file"),
};

const getSectionInput = {
  path: z.string().describe("Path to an existing .docx file"),
  heading: z.string().describe("Heading text to retrieve. Case-insensitive exact match."),
};

const headingLevelMap: Record<1 | 2 | 3, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
};

function runsToTextRuns(runs: Run[] | undefined, fallbackText: string | undefined): TextRun[] {
  if (runs && runs.length > 0) {
    return runs.map(
      (r) =>
        new TextRun({
          text: r.text,
          bold: r.bold,
          italics: r.italic,
          underline: r.underline ? {} : undefined,
          strike: r.strike,
        })
    );
  }
  return [new TextRun(fallbackText ?? "")];
}

function sectionsToChildren(sections: Section[]): Array<Paragraph | Table> {
  const out: Array<Paragraph | Table> = [];
  for (const s of sections) {
    if (s.type === "heading") {
      out.push(
        new Paragraph({
          children: runsToTextRuns(s.runs, s.text),
          heading: headingLevelMap[s.level],
        })
      );
    } else if (s.type === "paragraph") {
      out.push(new Paragraph({ children: runsToTextRuns(s.runs, s.text) }));
    } else if (s.type === "list") {
      s.items.forEach((item, i) => {
        const text = s.ordered ? `${i + 1}. ${item}` : item;
        out.push(
          new Paragraph({
            text,
            bullet: s.ordered ? undefined : { level: 0 },
          })
        );
      });
    } else if (s.type === "table") {
      out.push(
        new Table({
          rows: s.rows.map(
            (row) =>
              new TableRow({
                children: row.map((cell) => new TableCell({ children: [new Paragraph(cell)] })),
              })
          ),
        })
      );
    }
  }
  return out;
}

type ParsedSection = { level: number; heading: string; body: string };

async function docxToMarkdown(path: string): Promise<string> {
  const { value: html } = await mammoth.convertToHtml({ path: resolve(path) });
  return htmlToMarkdown(html);
}

function htmlToMarkdown(html: string): string {
  let out = html;
  for (let lvl = 6; lvl >= 1; lvl--) {
    out = out.replace(
      new RegExp(`<h${lvl}[^>]*>([\\s\\S]*?)</h${lvl}>`, "g"),
      (_m, inner) => `\n\n${"#".repeat(lvl)} ${inner}\n`
    );
  }
  out = out
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/g, "\n$1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/g, "- $1\n")
    .replace(/<\/?(ul|ol)[^>]*>/g, "\n")
    .replace(/<strong>([\s\S]*?)<\/strong>/g, "**$1**")
    .replace(/<em>([\s\S]*?)<\/em>/g, "*$1*")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<table[^>]*>/g, "\n")
    .replace(/<\/table>/g, "\n")
    .replace(/<tr[^>]*>/g, "")
    .replace(/<\/tr>/g, "\n")
    .replace(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g, " | $1")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return out;
}

function parseSections(markdown: string): ParsedSection[] {
  const lines = markdown.split("\n");
  const sections: ParsedSection[] = [];
  let current: { level: number; heading: string; bodyLines: string[] } | null = null;
  const preamble: string[] = [];

  for (const line of lines) {
    const m = line.match(/^(#{1,6})\s+(.+)$/);
    if (m) {
      if (current) {
        sections.push({
          level: current.level,
          heading: current.heading,
          body: current.bodyLines.join("\n").trim(),
        });
      }
      current = { level: m[1].length, heading: m[2].trim(), bodyLines: [] };
    } else if (current) {
      current.bodyLines.push(line);
    } else {
      preamble.push(line);
    }
  }
  if (current) {
    sections.push({
      level: current.level,
      heading: current.heading,
      body: current.bodyLines.join("\n").trim(),
    });
  }

  const preambleText = preamble.join("\n").trim();
  if (preambleText) {
    sections.unshift({ level: 0, heading: "(preamble)", body: preambleText });
  }
  return sections;
}

function errorResult(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

const server = new McpServer({ name: "word-writer", version: "0.1.0" });

server.registerTool(
  "create_document",
  {
    description:
      "Create a new .docx file from an ordered list of sections (heading, paragraph, list, table). Paragraphs and headings accept either `text` (plain) or `runs` (styled fragments with bold/italic/underline/strike). Overwrites the file if it already exists.",
    inputSchema: createDocInput,
  },
  async ({ path, sections }) => {
    const absPath = resolve(path);
    await mkdir(dirname(absPath), { recursive: true });

    const doc = new Document({
      sections: [{ properties: {}, children: sectionsToChildren(sections) }],
    });

    const buffer = await Packer.toBuffer(doc);
    await writeFile(absPath, buffer);

    return {
      content: [
        {
          type: "text",
          text: `created .docx at ${absPath} (${sections.length} sections, ${buffer.length} bytes)`,
        },
      ],
    };
  }
);

server.registerTool(
  "read_document",
  {
    description:
      "Read an existing .docx file and return its full contents as markdown (headings preserved as #, ##, ###; lists as -; bold/italic preserved). Use this to inspect a document's contents.",
    inputSchema: readDocInput,
  },
  async ({ path }) => {
    try {
      const markdown = await docxToMarkdown(path);
      const sectionCount = parseSections(markdown).length;
      const wordCount = markdown.split(/\s+/).filter(Boolean).length;
      return {
        content: [
          {
            type: "text",
            text: `path: ${resolve(path)}\nsections: ${sectionCount}\nwords: ${wordCount}\n\n---\n\n${markdown}`,
          },
        ],
      };
    } catch (err) {
      return errorResult(
        `failed to read ${path}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
);

server.registerTool(
  "list_sections",
  {
    description:
      "List the heading structure of a .docx file. Returns a JSON array of { level, heading } for every heading found. Useful for navigating a large document before fetching individual sections.",
    inputSchema: listSectionsInput,
  },
  async ({ path }) => {
    try {
      const markdown = await docxToMarkdown(path);
      const sections = parseSections(markdown).map((s) => ({ level: s.level, heading: s.heading }));
      return {
        content: [{ type: "text", text: JSON.stringify({ sections }, null, 2) }],
      };
    } catch (err) {
      return errorResult(
        `failed to read ${path}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
);

server.registerTool(
  "get_section",
  {
    description:
      "Fetch the body text of a single section by heading (case-insensitive exact match). Use `list_sections` first to discover available headings. Returns an error if the heading is not found.",
    inputSchema: getSectionInput,
  },
  async ({ path, heading }) => {
    try {
      const markdown = await docxToMarkdown(path);
      const sections = parseSections(markdown);
      const match = sections.find((s) => s.heading.toLowerCase() === heading.toLowerCase());
      if (!match) {
        return errorResult(
          `heading "${heading}" not found. available: ${sections.map((s) => s.heading).join(", ")}`
        );
      }
      return {
        content: [
          {
            type: "text",
            text: `# ${match.heading}\n(level ${match.level})\n\n${match.body || "(empty)"}`,
          },
        ],
      };
    } catch (err) {
      return errorResult(
        `failed to read ${path}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
