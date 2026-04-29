import { AzureOpenAI } from "openai";
import { resolve } from "node:path";
import { mainAgentLoop } from "./orchestrator/orchestratorAgent";
import { spawnMcpClient } from "./core/mcpClient";
import { disposeFilesMcp } from "./subagents/files/client";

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

  // The files sub-agent owns its MCP lifecycle internally — it spawns lazily on
  // first use and caches the model-loaded process for the rest of the session.
  // We export the primary root via env var so the sub-agent's MCP server (when
  // it spawns) writes index.db to the right place.
  const primaryRoot = resolve(process.cwd());
  process.env.WORD_PA_PRIMARY_ROOT = primaryRoot;

  // The orchestrator only holds the docs MCP. Files-search is reached through
  // delegate_to_files (sub-agent owns its MCP); validator and web sub-agents
  // spawn their own MCPs on demand as before.
  const docsClient = await spawnMcpClient("bun", ["run", "src/mcp-servers/docs/server.ts"]);
  try {
    await mainAgentLoop(client, docsClient, { primaryRoot });
  } finally {
    await Promise.all([docsClient.close(), disposeFilesMcp()]);
  }
}

main().catch((err) => {
  console.error("The application encountered an error:", err);
});
