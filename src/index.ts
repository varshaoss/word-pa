import { AzureOpenAI } from "openai";
import { runOrchestrator } from "./agents/orchestrator";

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

  const client = new AzureOpenAI({ endpoint, apiKey, deployment, apiVersion });
  await runOrchestrator(client);
}

main().catch((err) => {
  console.error("The application encountered an error:", err);
});
