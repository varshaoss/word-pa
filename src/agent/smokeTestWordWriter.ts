import pc from "picocolors";
import { spawnMcpClient } from "./mcpClient";

async function main() {
  const mcp = await spawnMcpClient("bun", ["run", "src/mcp-servers/word-writer/server.ts"]);

  try {
    const tools = await mcp.listTools();
    console.log(pc.cyan("tools:"));
    for (const t of tools) {
      console.log(`  - ${t.name}: ${t.description ?? ""}`);
    }

    const sampleSections = [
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
          { text: "This proposal outlines a " },
          { text: "phased", italic: true },
          { text: " migration of our primary transactional workload from " },
          { text: "MySQL", bold: true },
          { text: " to " },
          { text: "PostgreSQL", bold: true, underline: true },
          { text: "." },
        ],
      },
      { type: "heading", level: 2, text: "Goals" },
      {
        type: "list",
        items: [
          "Improve query planner quality for analytical reads",
          "Consolidate on a single extensible database",
          "Reduce operational toil around replication",
        ],
      },
      { type: "heading", level: 2, text: "Timeline" },
      {
        type: "table",
        rows: [
          ["Phase", "Weeks", "Owner"],
          ["Schema port", "1-2", "Platform team"],
          ["Dual-write", "3-4", "Platform + App"],
          ["Cutover", "5", "Platform team"],
        ],
      },
      { type: "heading", level: 2, text: "Next steps" },
      {
        type: "list",
        ordered: true,
        items: ["Approve proposal", "Stand up staging cluster", "Port schemas"],
      },
    ];

    console.log(pc.cyan("\ncalls:"));
    const result = await mcp.callTool("create_document", {
      path: "./out/smoke-test.docx",
      sections: sampleSections,
    });
    const text = result.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("");
    const tag = result.isError ? pc.red("err") : pc.green("ok ");
    console.log(`  ${tag} create_document => ${text}`);
  } finally {
    await mcp.close();
  }
}

main().catch((err) => {
  console.error("smoke test failed:", err);
  process.exit(1);
});
