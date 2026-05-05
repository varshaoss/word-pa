// FinanceBench validation runner.
//
// Loads cases.validation.json, indexes the pre-converted 10-K markdowns into
// files-MCP, runs the orchestrator once per case, calls the LLM-as-judge
// grader, and writes a per-case JSONL transcript plus an aggregate markdown
// report under evals/runs/<run-id>/.
//
// Usage:
//   AZURE_OPENAI_* set in .env, then:
//   bun run evals/benchmarks/financebench/runner.ts

import { AzureOpenAI } from "openai";
import { resolve, join } from "node:path";
import { writeFile, mkdir } from "node:fs/promises";
import { spawnMcpClient, type McpClientHandle } from "../../../src/core/mcpClient";
import { disposeFilesMcp } from "../../../src/subagents/files/client";
import { runOrchestratorOnce } from "../../../src/orchestrator/runOnce";
import { requireEnv } from "../../../src/core/env";
import { gradeFinanceBench } from "./grader";
import {
  newRunId,
  runDir,
  writeTranscript,
  summariseRunOnce,
  type CaseRecord,
} from "../../shared/transcript";
import { buildMarkdown } from "../../shared/report";

type FinanceBenchCase = {
  id: string;
  company: string;
  docName: string;
  question: string;
  goldAnswer: string;
  justification: string;
  evidencePages: number[];
};

const CASES_PATH = resolve("evals/benchmarks/financebench/cases.validation.json");
const DOCS_DIR = resolve("evals/benchmarks/financebench/docs");
const BENCHMARK = "financebench";

async function main() {
  const endpoint = requireEnv("AZURE_OPENAI_ENDPOINT");
  const apiKey = requireEnv("AZURE_OPENAI_API_KEY");
  const deployment = requireEnv("AZURE_OPENAI_DEPLOYMENT");
  const apiVersion = requireEnv("OPENAI_API_VERSION");
  // Force runOrchestratorOnce / sub-agents to read this same model
  requireEnv("AZURE_OPENAI_MODEL");

  const client = new AzureOpenAI({ endpoint, apiKey, deployment, apiVersion });

  const cases = JSON.parse(await Bun.file(CASES_PATH).text()) as FinanceBenchCase[];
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
      console.log(`\n[${i + 1}/${cases.length}] ${c.id} — ${c.company}`);
      const result = await runOrchestratorOnce({
        client,
        mcp: docsClient,
        prompt: c.question,
        rootsToIndex: i === 0 ? [DOCS_DIR] : [], // index once on the first case
        // Local-doc benchmark: deny web/validator/panel/memory and doc-mutating tools.
        allowedTools: ["delegate_to_files", "read_document", "list_sections", "get_section"],
      });
      const summary = summariseRunOnce(result);

      const grade = await gradeFinanceBench({
        client,
        question: c.question,
        goldAnswer: c.goldAnswer,
        candidate: result.answer,
      });

      const record: CaseRecord = {
        caseId: c.id,
        benchmark: BENCHMARK,
        question: c.question,
        goldAnswer: c.goldAnswer,
        candidate: summary.candidate,
        graderOutput: {
          correct: grade.correct,
          reasoning: grade.reasoning,
          judgeModel: grade.judgeModel,
          judgeError: grade.judgeError ?? false,
        },
        costCents: summary.costCents,
        judgeCostCents: grade.costCents,
        stepsUsed: summary.stepsUsed,
        exitReason: summary.exitReason,
        durationMs: summary.durationMs,
        toolCalls: summary.toolCalls,
        messageHistory: result.messageHistory,
        errorMessage: summary.errorMessage,
      };
      records.push(record);
      const path = await writeTranscript(runId, record);
      const mark = grade.judgeError ? "?" : grade.correct ? "✓" : "✗";
      console.log(
        `  candidate: ${JSON.stringify(summary.candidate)} | gold: ${c.goldAnswer} | grade: ${mark} | ${(summary.costCents + grade.costCents).toFixed(2)}¢ | steps ${summary.stepsUsed} | ${summary.exitReason}`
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
    passPredicate: (r) => Boolean((r.graderOutput as { correct?: boolean }).correct),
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
