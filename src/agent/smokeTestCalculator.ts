import pc from "picocolors";
import { spawnMcpClient } from "./mcpClient";

async function main() {
  const mcp = await spawnMcpClient("bun", ["run", "src/mcp-servers/calculator/server.ts"]);

  try {
    const tools = await mcp.listTools();
    console.log(pc.cyan("tools:"));
    for (const t of tools) {
      console.log(`  - ${t.name}: ${t.description ?? ""}`);
    }

    const cases: Array<[string, Record<string, unknown>]> = [
      ["add", { a: 2, b: 3 }],
      ["subtract", { a: 10, b: 4 }],
      ["multiply", { a: 6, b: 7 }],
      ["divide", { a: 20, b: 5 }],
      ["divide", { a: 1, b: 0 }],
    ];

    console.log(pc.cyan("\ncalls:"));
    for (const [name, args] of cases) {
      const result = await mcp.callTool(name, args);
      const text = result.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("");
      const tag = result.isError ? pc.red("err") : pc.green("ok ");
      console.log(`  ${tag} ${name}(${JSON.stringify(args)}) => ${text}`);
    }
  } finally {
    await mcp.close();
  }
}

main().catch((err) => {
  console.error("smoke test failed:", err);
  process.exit(1);
});
