// Per-case transcript logging.
//
// Writes one JSON file per case under evals/runs/<run-id>/<case-id>.json
// containing the full message history, tool-call trace, telemetry, and
// grader output. Bracketed at the run level so we can diff or replay later
// without re-running the agent.

import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import type { ChatCompletionMessageParam } from "openai/resources";
import type { ToolCallTrace, RunOnceResult } from "../../src/orchestrator/runOnce";

export type CaseRecord = {
  caseId: string;
  benchmark: string;
  question: string;
  goldAnswer: unknown;
  candidate: unknown;
  graderOutput: Record<string, unknown>;
  costCents: number;
  judgeCostCents?: number;
  stepsUsed: number;
  exitReason: string;
  durationMs: number;
  toolCalls: ToolCallTrace[];
  messageHistory: ChatCompletionMessageParam[];
  errorMessage?: string;
};

export function newRunId(benchmark: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${benchmark}-${stamp}`;
}

export function runDir(runId: string): string {
  return resolve("evals", "runs", runId);
}

export async function writeTranscript(runId: string, record: CaseRecord): Promise<string> {
  const dir = runDir(runId);
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${record.caseId.replace(/[^A-Za-z0-9_.-]/g, "_")}.json`);
  await writeFile(path, JSON.stringify(record, null, 2), "utf8");
  return path;
}

export function summariseRunOnce(r: RunOnceResult): {
  candidate: unknown;
  costCents: number;
  stepsUsed: number;
  exitReason: string;
  durationMs: number;
  toolCalls: ToolCallTrace[];
  errorMessage?: string;
} {
  return {
    candidate: r.answer,
    costCents: r.costCents,
    stepsUsed: r.stepsUsed,
    exitReason: r.exitReason,
    durationMs: r.durationMs,
    toolCalls: r.toolCalls,
    errorMessage: r.errorMessage,
  };
}
