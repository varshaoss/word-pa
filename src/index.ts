import { AzureOpenAI } from "openai";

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

  const userMessage = prompt("You: ");

  if (!userMessage) {
    console.log("No input provided. Exiting.");
    process.exit(0);
  }

  // Select the model to use for the chat completion
  const modelName = process.env.AZURE_OPENAI_MODEL || "gpt-5.4-mini";

  // Send a chat completion request to the LLM with the user's message and the system prompt
  const response = await client.chat.completions.create({
    messages: [
      { role: "system", content: "You are a helpful personal assistant called Word-PA." },
      { role: "user", content: userMessage },
    ],
    max_completion_tokens: 16384,
    model: modelName,
  });

  if (response?.error !== undefined && response.status !== "200") {
    throw response.error;
  }

  const reply = response.choices[0]?.message?.content;
  console.log(`\nAssistant: ${reply ?? "(no response)"}`);
}

main().catch((err) => {
  console.error("The application encountered an error:", err);
});
