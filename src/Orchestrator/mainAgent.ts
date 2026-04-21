import { AzureOpenAI } from "openai";
import { ChatCompletionMessageParam } from "openai/resources";

export async function mainAgentLoop(client: AzureOpenAI) {
  const modelName = process.env.AZURE_OPENAI_MODEL || "gpt-5.4-mini";
  const messageHistory: ChatCompletionMessageParam[] = [
    { role: "system", content: "You are a helpful personal assistant called Word-PA." },
  ];

  while (true) {
    // prompt / perceive

    const userMessage = prompt("You: ");

    // exit conditions
    if (!userMessage || isExitCommand(userMessage)) {
      console.log("Bye!");
      process.exit(0);
    }

    messageHistory.push({ role: "user", content: userMessage });
    // plan

    // Send a chat completion request to the LLM with the user's message and the system prompt
    const response = await client.chat.completions.create({
      messages: messageHistory,
      max_completion_tokens: 16384,
      model: modelName,
    });

    // act?

    // respond
    const reply = response.choices[0]?.message?.content;
    messageHistory.push({ role: "assistant", content: reply ?? "" });
    console.log(`\nWord-PA: ${reply ?? "(no response)"}`);

    console.log("\n---\n");
    // actual tokens used ( precise accounting for billing, not just an estimate based on input length )
    console.log("prompt_tokens used:", response.usage?.prompt_tokens);
    console.log("completion_tokens used:", response.usage?.completion_tokens);
    console.log("total_tokens used:", response.usage?.total_tokens); // prompt_tokens + completion_tokens
    console.log("cached_tokens used:", response.usage?.prompt_tokens_details?.cached_tokens);
    console.log("\n---\n");

    // reflect?
  }
}

function isExitCommand(message: string): boolean {
  const exitCommands = ["/exit", "/q", "/quit"];
  return exitCommands.includes(message.toLowerCase());
}
