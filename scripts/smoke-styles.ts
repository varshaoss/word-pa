// One-off smoke fixture for the styled .docx output.
//
// Spawns the docs MCP server, calls create_document with a fixture covering
// every section type (H1/H2/H3, paragraph, ordered + unordered list, table,
// mermaid + caption), and writes ./eval/smoke-styles.docx. Open it in Word
// to verify accent colors, paragraph spacing, header-row shading, and that
// ordered list numbers come from Word's numbering system rather than literal
// strings.
//
// Run:  bun run scripts/smoke-styles.ts
//
// Mermaid rendering hits the live mermaid.ink service. Skip diagrams with
// MERMAID=0 if offline.

import { spawnMcpClient } from "../src/core/mcpClient";
import { resolve } from "node:path";

const includeMermaid = process.env.MERMAID !== "0";

const sections: unknown[] = [
  { type: "heading", level: 1, text: "Demo Polish Smoke Test" },
  {
    type: "paragraph",
    text: "This document exercises every section type in the docs MCP server. Open it in Word and confirm visual styling matches plan-demo-polish.md: accent colors on headings, header-row shading on tables, ordered list numbers from the numbering system, captions in the named Caption style.",
  },
  { type: "heading", level: 2, text: "Lists" },
  { type: "heading", level: 3, text: "Unordered" },
  { type: "list", items: ["alpha", "beta", "gamma"] },
  { type: "heading", level: 3, text: "Ordered" },
  { type: "list", ordered: true, items: ["first step", "second step", "third step"] },
  { type: "heading", level: 2, text: "Table" },
  {
    type: "table",
    rows: [
      ["Element", "Setting"],
      ["Body font", "Aptos / Calibri"],
      ["Accent", "#2F5496"],
      ["Margin", "1 inch"],
    ],
  },
];

if (includeMermaid) {
  sections.push(
    { type: "heading", level: 2, text: "Mermaid Diagram" },
    {
      type: "mermaid",
      source: "flowchart TD\n  A[User] --> B[Orchestrator]\n  B --> C[Docs MCP]\n  B --> D[Sub-agents]",
      caption: "Figure 1. Orchestrator boundary in the smoke fixture.",
    }
  );
}

async function main() {
  const out = resolve("eval", "smoke-styles.docx");
  const docs = await spawnMcpClient("bun", ["run", "src/mcp-servers/docs/server.ts"], "smoke-styles");
  try {
    const result = await docs.callTool("create_document", { path: out, sections });
    const text = result.content
      .map((c: { type: string; text?: string }) => (c.type === "text" ? (c.text ?? "") : ""))
      .join("");
    if (result.isError) {
      console.error("create_document failed:", text);
      process.exit(1);
    }
    console.log(text);
    console.log(`\nopen ${out} in Word to verify styling.`);
  } finally {
    await docs.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
