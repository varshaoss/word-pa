import pc from "picocolors";
import { spawnMcpClient } from "./mcpClient";

type Case = {
  label: string;
  args: Record<string, unknown>;
  expectError?: boolean;
};

const cases: Case[] = [
  {
    label: "minimal (heading + paragraph, plain text)",
    args: {
      path: "./out/smoke-minimal.docx",
      sections: [
        { type: "heading", level: 1, text: "Hello" },
        { type: "paragraph", text: "This is the simplest possible document." },
      ],
    },
  },
  {
    label: "styled runs (bold / italic / underline / strike)",
    args: {
      path: "./out/smoke-runs.docx",
      sections: [
        {
          type: "heading",
          level: 1,
          runs: [
            { text: "Profile: " },
            { text: "Varsha Rathod", bold: true },
          ],
        },
        {
          type: "paragraph",
          runs: [
            { text: "A " },
            { text: "software engineer", italic: true },
            { text: " based in " },
            { text: "Bengaluru", underline: true },
            { text: ". " },
            { text: "Previously at AcmeCo", strike: true },
            { text: "." },
          ],
        },
      ],
    },
  },
  {
    label: "bulleted list",
    args: {
      path: "./out/smoke-list-bulleted.docx",
      sections: [
        { type: "heading", level: 2, text: "Priorities" },
        { type: "list", items: ["Ship v1", "Gather feedback", "Plan v2"] },
      ],
    },
  },
  {
    label: "ordered list",
    args: {
      path: "./out/smoke-list-ordered.docx",
      sections: [
        { type: "heading", level: 2, text: "Release steps" },
        {
          type: "list",
          ordered: true,
          items: ["Write spec", "Prototype", "Test", "Release"],
        },
      ],
    },
  },
  {
    label: "table (3 columns)",
    args: {
      path: "./out/smoke-table.docx",
      sections: [
        { type: "heading", level: 1, text: "Cloud comparison" },
        {
          type: "table",
          rows: [
            ["Provider", "Free tier", "Headquarters"],
            ["AWS", "12 months", "Seattle"],
            ["Azure", "12 months", "Redmond"],
            ["GCP", "90 days", "Mountain View"],
          ],
        },
      ],
    },
  },
  {
    label: "mixed (all section types in one doc)",
    args: {
      path: "./out/smoke-mixed.docx",
      sections: [
        {
          type: "heading",
          level: 1,
          runs: [
            { text: "Project Proposal: " },
            { text: "PostgreSQL", bold: true },
            { text: " Migration" },
          ],
        },
        {
          type: "paragraph",
          runs: [
            { text: "A " },
            { text: "phased", italic: true },
            { text: " migration from MySQL to " },
            { text: "PostgreSQL", bold: true, underline: true },
            { text: "." },
          ],
        },
        { type: "heading", level: 2, text: "Goals" },
        { type: "list", items: ["Better query planner", "Lower ops toil"] },
        { type: "heading", level: 2, text: "Timeline" },
        {
          type: "table",
          rows: [
            ["Phase", "Weeks"],
            ["Schema port", "1-2"],
            ["Cutover", "5"],
          ],
        },
      ],
    },
  },
  {
    label: "invalid: missing `sections` (should fail gracefully)",
    args: {
      path: "./out/smoke-invalid.docx",
    },
    expectError: true,
  },
];

async function main() {
  const mcp = await spawnMcpClient("bun", ["run", "src/mcp-servers/word-writer/server.ts"]);

  try {
    const tools = await mcp.listTools();
    console.log(pc.cyan("tools:"));
    for (const t of tools) {
      console.log(`  - ${t.name}: ${t.description ?? ""}`);
    }

    console.log(pc.cyan("\ncases:"));
    let passed = 0;
    let failed = 0;

    for (const c of cases) {
      const result = await mcp.callTool("create_document", c.args);
      const text = result.content
        .map((x) => (x.type === "text" ? x.text : `[${x.type}]`))
        .join("");
      const actuallyErrored = !!result.isError;
      const ok = actuallyErrored === !!c.expectError;
      const tag = ok ? pc.green("ok ") : pc.red("FAIL");
      if (ok) passed++;
      else failed++;
      console.log(`  ${tag} ${c.label}`);
      console.log(pc.dim(`       → ${text}`));
    }

    console.log(pc.cyan(`\n${passed} passed, ${failed} failed`));
    if (failed > 0) process.exit(1);
  } finally {
    await mcp.close();
  }
}

main().catch((err) => {
  console.error("smoke test failed:", err);
  process.exit(1);
});
