// AssistantBench validation runner.
//
// Loads cases.validation.json, runs the orchestrator (with web sub-agent) per
// case, scores the candidate against the gold via the type-aware grader, and
// writes a per-case transcript plus an aggregate markdown report.
//
// Requires TAVILY_API_KEY in addition to AZURE_OPENAI_* — the web sub-agent
// won't function without it.
//
// Usage:
//   bun run evals/benchmarks/assistantbench/runner.ts

import { AzureOpenAI } from "openai";
import { resolve, join } from "node:path";
import { writeFile, mkdir } from "node:fs/promises";
import { spawnMcpClient, type McpClientHandle } from "../../../src/core/mcpClient";
import { disposeFilesMcp } from "../../../src/subagents/files/client";
import { runOrchestratorOnce } from "../../../src/orchestrator/runOnce";
import { requireEnv } from "../../../src/core/env";
import { gradeOne, type ExpectedShape } from "./grader";
import {
  newRunId,
  runDir,
  writeTranscript,
  summariseRunOnce,
  type CaseRecord,
} from "../../shared/transcript";
import { buildMarkdown } from "../../shared/report";

type AssistantBenchCase = {
  id: string;
  task: string;
  goldAnswer: string;
  goldUrls: string[];
  difficulty: string;
  expectedShape: ExpectedShape;
};

const CASES_PATH = resolve("evals/benchmarks/assistantbench/cases.validation.json");
const BENCHMARK = "assistantbench";
// Score >= this counts as "pass" in the headline pass-rate.
const PASS_THRESHOLD = 0.5;

async function main() {
  const endpoint = requireEnv("AZURE_OPENAI_ENDPOINT");
  const apiKey = requireEnv("AZURE_OPENAI_API_KEY");
  const deployment = requireEnv("AZURE_OPENAI_DEPLOYMENT");
  const apiVersion = requireEnv("OPENAI_API_VERSION");
  requireEnv("AZURE_OPENAI_MODEL");
  if (!process.env.TAVILY_API_KEY) {
    console.error("TAVILY_API_KEY not set — the web sub-agent will refuse all queries.");
    process.exit(1);
  }

  const client = new AzureOpenAI({ endpoint, apiKey, deployment, apiVersion });

  const cases = JSON.parse(await Bun.file(CASES_PATH).text()) as AssistantBenchCase[];
  if (cases.length === 0) throw new Error("no cases loaded from " + CASES_PATH);

  const runId = newRunId(BENCHMARK);
  console.log(`run id: ${runId}`);
  console.log(`cases: ${cases.length}`);

  const docsClient: McpClientHandle = await spawnMcpClient("bun", [
    "run",
    "src/mcp-servers/docs/server.ts",
  ]);

  const records: CaseRecord[] = [];
  try {
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      console.log(`\n[${i + 1}/${cases.length}] ${c.id.slice(0, 8)} — [${c.difficulty}|${c.expectedShape}]`);
      const result = await runOrchestratorOnce({
        client,
        mcp: docsClient,
        prompt: c.task,
        // Web-only benchmark: only the web sub-agent is in scope.
        allowedTools: ["delegate_to_web"],
      });
      const summary = summariseRunOnce(result);
      const grade = gradeOne({ shape: c.expectedShape, candidate: result.answer, gold: c.goldAnswer });

      const record: CaseRecord = {
        caseId: c.id,
        benchmark: BENCHMARK,
        question: c.task,
        goldAnswer: c.goldAnswer,
        candidate: summary.candidate,
        graderOutput: {
          accuracy: grade.accuracy,
          answered: grade.answered,
          detail: grade.detail,
          shape: c.expectedShape,
        },
        costCents: summary.costCents,
        stepsUsed: summary.stepsUsed,
        exitReason: summary.exitReason,
        durationMs: summary.durationMs,
        toolCalls: summary.toolCalls,
        messageHistory: result.messageHistory,
        errorMessage: summary.errorMessage,
      };
      records.push(record);
      const path = await writeTranscript(runId, record);
      console.log(
        `  candidate: ${JSON.stringify(summary.candidate)} | gold: ${c.goldAnswer.replace(/\n/g, " | ")} | acc: ${grade.accuracy.toFixed(2)} | ${summary.costCents.toFixed(2)}¢ | steps ${summary.stepsUsed} | ${summary.exitReason}`
      );
      console.log(`  transcript: ${path}`);
    }
  } finally {
    await Promise.all([docsClient.close(), disposeFilesMcp()]);
  }

  const report = buildMarkdown({
    benchmark: BENCHMARK,
    runId,
    cases: records,
    passPredicate: (r) => ((r.graderOutput as { accuracy: number }).accuracy ?? 0) >= PASS_THRESHOLD,
  });

  const reportPath = join(runDir(runId), "report.md");
  await mkdir(runDir(runId), { recursive: true });
  await writeFile(reportPath, report, "utf8");
  console.log(`\n${report}`);
  console.log(`\nreport: ${reportPath}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
