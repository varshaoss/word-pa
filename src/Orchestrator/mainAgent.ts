import { AzureOpenAI } from "openai";
import { ChatCompletionMessageParam } from "openai/resources";
import * as prompt from "@clack/prompts";
import pc from "picocolors";
import { userMessageInput } from "../UI/inlineText";

type TokenStats = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  turns: number;
};
export async function mainAgentLoop(client: AzureOpenAI) {
  const modelName = process.env.AZURE_OPENAI_MODEL || "gpt-5.4-mini";
  const messageHistory: ChatCompletionMessageParam[] = [
    { role: "system", content: "You are a helpful personal assistant called Word-PA." },
  ];
  const stats: TokenStats = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, turns: 0 };

  prompt.intro(pc.bgCyan(pc.black("\n \n Word-PA \n ")));

  //   agent loop
  while (true) {
    // input
    const userMessage = await userMessageInput();

    if (prompt.isCancel(userMessage) || isExitCommand(userMessage)) {
      break;
    }
    // process message
    messageHistory.push({ role: "user", content: userMessage });

    const spinner = drawSpinner();
    let reply: string | null | undefined;
    try {
      const response = await client.chat.completions.create({
        messages: messageHistory,
        max_completion_tokens: 16384,
        model: modelName,
      });

      reply = response.choices[0]?.message?.content;
      updateStats(stats, response);

      spinner.stop(pc.cyan("Word-PA"));
    } catch (err) {
      spinner.stop(pc.red("error"));
      prompt.log.error(err instanceof Error ? err.message : String(err));
      continue;
    }
    // Update the message history
    messageHistory.push({ role: "assistant", content: reply ?? "" });

    // Render response and stats
    prompt.log.message(reply ?? pc.dim("(no response)"));
    drawStats(stats);
  }

  prompt.outro(
    pc.dim(`${stats.turns} turns · ${stats.promptTokens + stats.completionTokens} total tokens`)
  );
}

function isExitCommand(message: string): boolean {
  const exitCommands = ["/exit", "/q", "/quit"];
  return exitCommands.includes(message.toLowerCase());
}

function drawSpinner() {
  const spinner = prompt.spinner();
  spinner.start("thinking");
  return spinner;
}

function updateStats(stats: TokenStats, response: any) {
  stats.promptTokens += response.usage?.prompt_tokens ?? 0;
  stats.completionTokens += response.usage?.completion_tokens ?? 0;
  stats.cachedTokens += response.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  stats.turns += 1;
}

function drawStats(stats: TokenStats) {
  prompt.log.info(
    pc.dim(
      `prompt ${stats.promptTokens} (cached ${stats.cachedTokens}) · ` +
        `completion ${stats.completionTokens} · turn ${stats.turns}`
    )
  );
}
