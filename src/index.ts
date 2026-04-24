import { AzureOpenAI } from "openai";
import { mainAgentLoop } from "./orchestrator";
import { spawnMcpClient } from "./core/mcpClient";

export async function main() {
  const deployment = process.env.AZURE_OPENAI_DEPLOYMENT;
  const endpoint = process.env.AZURE_OPENAI_ENDPOINT;
  const apiKey = process.env.AZURE_OPENAI_API_KEY;
  const apiVersion = process.env.OPENAI_API_VERSION;

  if (!deployment || !endpoint || !apiKey || !apiVersion) {
    console.error(
      "Missing settings in .env file. Copy .env.example to .env and fill in your values."
    );
    process.exit(1);
  }
  const options = { endpoint, apiKey, deployment, apiVersion };

  const client = new AzureOpenAI(options);

  // Orchestrator holds the docs MCP client. Sub-agents (e.g. validator) spawn their own on demand.
  const mcp = await spawnMcpClient("bun", ["run", "src/mcp-servers/docs/server.ts"]);
  try {
    await mainAgentLoop(client, mcp);
  } finally {
    await mcp.close();
  }
}

main().catch((err) => {
  console.error("The application encountered an error:", err);
});
