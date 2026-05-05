import { AzureOpenAI } from "openai";
import { resolve } from "node:path";
import { mainAgentLoop } from "./orchestrator/orchestratorAgent";
import { spawnMcpClient, type McpClientHandle } from "./core/mcpClient";
import { disposeFilesMcp } from "./subagents/files/client";

const MCP_SPAWN_TIMEOUT_MS = 10_000;

async function spawnWithTimeout(
  label: string,
  command: string,
  args: string[]
): Promise<McpClientHandle> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `MCP server '${label}' did not start within ${MCP_SPAWN_TIMEOUT_MS}ms (command: ${command} ${args.join(" ")})`
          )
        ),
      MCP_SPAWN_TIMEOUT_MS
    );
  });
  try {
    return await Promise.race([spawnMcpClient(command, args), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function main() {
  const deployment = process.env.AZURE_OPENAI_DEPLOYMENT;
  const endpoint = process.env.AZURE_OPENAI_ENDPOINT;
  const apiKey = process.env.AZURE_OPENAI_API_KEY;
  const apiVersion = process.env.OPENAI_API_VERSION;
  const model = process.env.AZURE_OPENAI_MODEL;

  const missing = [
    ["AZURE_OPENAI_DEPLOYMENT", deployment],
    ["AZURE_OPENAI_ENDPOINT", endpoint],
    ["AZURE_OPENAI_API_KEY", apiKey],
    ["OPENAI_API_VERSION", apiVersion],
    ["AZURE_OPENAI_MODEL", model],
  ]
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length > 0) {
    console.error(
      `Missing settings in .env file: ${missing.join(", ")}. Copy .env.example to .env and fill in your values.`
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
  let docsClient: McpClientHandle;
  try {
    docsClient = await spawnWithTimeout("docs", "bun", ["run", "src/mcp-servers/docs/server.ts"]);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  try {
    await mainAgentLoop(client, docsClient, { primaryRoot });
  } finally {
    await Promise.all([docsClient.close(), disposeFilesMcp()]);
  }
}

main().catch((err) => {
  console.error("The application encountered an error:", err);
});
