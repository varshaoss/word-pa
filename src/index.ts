import { AzureOpenAI } from "openai";
import { runOrchestrator } from "./orchestrator.js";
import { runMcpOrchestrator } from "./mcp/mcpOrchestrator.js";

async function main() {
  const deployment = process.env.AZURE_OPENAI_DEPLOYMENT;
  const endpoint = process.env.AZURE_OPENAI_ENDPOINT;
  const apiKey = process.env.AZURE_OPENAI_API_KEY;
  const apiVersion = process.env.OPENAI_API_VERSION;

  if (!deployment || !endpoint || !apiKey || !apiVersion) {
    console.error("Missing settings in .env file. Fill in your Azure OpenAI credentials.");
    process.exit(1);
  }

  const client = new AzureOpenAI({ endpoint, apiKey, deployment, apiVersion });
  const model = process.env.AZURE_OPENAI_MODEL || deployment;

  // Check for --mcp flag to choose which mode to run
  const useMcp = process.argv.includes("--mcp");

  if (useMcp) {
    console.log("🔌 Running in MCP mode (tools served via MCP protocol)\n");
  } else {
    console.log("⚡ Running in direct mode (hardcoded tools)\n");
  }

  const userMessage = prompt("You: ");
  if (!userMessage) {
    console.log("No input provided. Exiting.");
    process.exit(0);
  }

  const reply = useMcp
    ? await runMcpOrchestrator({ client, model, userMessage })
    : await runOrchestrator({ client, model, userMessage });

  console.log(`\nAssistant: ${reply}`);
}

main().catch((err) => {
  console.error("The application encountered an error:", err);
});
