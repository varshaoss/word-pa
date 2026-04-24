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
  sections: z.array(sectionSchema).min(1).describe("Ordered content blocks that make up the document"),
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
                children: row.map(
                  (cell) => new TableCell({ children: [new Paragraph(cell)] })
                ),
              })
          ),
        })
      );
    }
  }
  return out;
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

const transport = new StdioServerTransport();
await server.connect(transport);
