// Markdown summary writer for benchmark runs.
//
// Takes a list of CaseRecord objects and emits a markdown table you can paste
// into a PR description or run notes. One per-case row plus an aggregate footer
// with mean cost, mean steps, p50/p90 latency, and overall pass-rate.

import type { CaseRecord } from "./transcript";

export type ReportInput = {
  benchmark: string;
  runId: string;
  cases: CaseRecord[];
  passPredicate: (record: CaseRecord) => boolean;
};

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

function trunc(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1) + "…";
}

export function buildMarkdown(input: ReportInput): string {
  const { benchmark, runId, cases, passPredicate } = input;
  const passes = cases.filter(passPredicate).length;
  const total = cases.length;
  const totalCost = cases.reduce((s, c) => s + c.costCents + (c.judgeCostCents ?? 0), 0);
  const meanCost = total > 0 ? totalCost / total : 0;
  const meanSteps = total > 0 ? cases.reduce((s, c) => s + c.stepsUsed, 0) / total : 0;
  const latencies = cases.map((c) => c.durationMs);
  const p50 = percentile(latencies, 0.5);
  const p90 = percentile(latencies, 0.9);

  const head = [
    `# ${benchmark} — run ${runId}`,
    "",
    `**Pass rate:** ${passes}/${total} (${total > 0 ? ((passes / total) * 100).toFixed(0) : 0}%)  `,
    `**Mean cost/case:** ${meanCost.toFixed(2)}¢ (total ${totalCost.toFixed(2)}¢)  `,
    `**Mean steps/case:** ${meanSteps.toFixed(1)}  `,
    `**Latency:** p50 ${(p50 / 1000).toFixed(1)}s · p90 ${(p90 / 1000).toFixed(1)}s`,
    "",
    "| Case | Pass | Candidate | Gold | Cost (¢) | Steps | Exit | Dur (s) | Tools |",
    "|---|---|---|---|---:|---:|---|---:|---|",
  ];

  const rows = cases.map((c) => {
    const cand = typeof c.candidate === "string" ? c.candidate : JSON.stringify(c.candidate);
    const gold = typeof c.goldAnswer === "string" ? c.goldAnswer : JSON.stringify(c.goldAnswer);
    const tools =
      c.toolCalls.length === 0
        ? "—"
        : Array.from(
            c.toolCalls.reduce((m, t) => m.set(t.name, (m.get(t.name) ?? 0) + 1), new Map<string, number>())
          )
            .map(([n, k]) => `${n}×${k}`)
            .join(" ");
    const totalCaseCost = c.costCents + (c.judgeCostCents ?? 0);
    return `| \`${c.caseId.slice(0, 14)}\` | ${passPredicate(c) ? "✓" : "✗"} | ${trunc(cand ?? "(none)", 40)} | ${trunc(gold, 28)} | ${totalCaseCost.toFixed(2)} | ${c.stepsUsed} | ${c.exitReason} | ${(c.durationMs / 1000).toFixed(1)} | ${tools} |`;
  });

  return [...head, ...rows, ""].join("\n");
}
