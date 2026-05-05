// LLM-as-judge grader for FinanceBench.
//
// Patronus's open-source release ships no grader and the paper used manual
// human review. Numerical answers in the dataset come pre-formatted as strings
// like "$1577.00", "0.66", "-0.02", "24.26" — we want a judge that recognises
// "$1.577B", "1577 million", "0.66x", "-2%", "24.26" all as equivalent to the
// gold value, while rejecting wrong-by-magnitude or wrong-sign answers.
//
// One Azure OpenAI call per case. Picks AZURE_OPENAI_JUDGE_MODEL if set,
// otherwise falls back to AZURE_OPENAI_MODEL — same default the rest of the
// project uses.

import { AzureOpenAI } from "openai";
import { z } from "zod";
import { usageToCents } from "../../../src/core/pricing";
import { requireEnv } from "../../../src/core/env";

const judgeOutputSchema = z.object({
  correct: z.boolean(),
  reasoning: z.string().min(1),
});

export type FinanceBenchGraderResult = {
  correct: boolean;
  reasoning: string;
  costCents: number;
  judgeModel: string;
  /** True when we matched without invoking the LLM (cheap, deterministic). */
  numericFastPath?: boolean;
  /** True when the judge model failed to return parseable JSON after retries — distinguish from a real "incorrect". */
  judgeError?: boolean;
};

// Strip $/€/£/¥ symbols, commas, percent signs, parens-as-negative, and
// magnitude suffixes (M/MM/B/T) before parsing as a number. Returns null when
// the string clearly isn't a single number.
const MAGNITUDE: Record<string, number> = {
  "": 1,
  k: 1e3,
  m: 1e6,
  mm: 1e6,
  b: 1e9,
  bn: 1e9,
  t: 1e12,
};
function coerceFinancial(x: unknown): number | null {
  if (typeof x === "number") return Number.isFinite(x) ? x : null;
  if (typeof x !== "string") return null;
  let s = x.trim();
  if (s === "") return null;
  // Parens around the value mean negative in accounting form: ($1,234) → -1234
  let sign = 1;
  if (/^\(.*\)$/.test(s)) {
    sign = -1;
    s = s.slice(1, -1);
  }
  // Strip currency symbols, spaces, commas, percent
  s = s.replace(/[$€£¥\s,%]/g, "");
  if (s === "") return null;
  // Pull off a magnitude suffix
  const m = s.match(/^(-?\d+(?:\.\d+)?)([a-zA-Z]+)?$/);
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const mag = MAGNITUDE[(m[2] ?? "").toLowerCase()];
  if (mag === undefined) return null;
  return sign * base * mag;
}

// Tolerant numeric equality. Treats values within 0.5% relative or 0.005
// absolute (whichever is larger) as equal. Sign-mismatch is never a match.
function numericMatch(a: number, b: number): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (a === 0 && b === 0) return true;
  if (Math.sign(a) !== Math.sign(b)) return false;
  const tol = Math.max(Math.abs(b) * 0.005, 0.005);
  return Math.abs(a - b) <= tol;
}

const SYSTEM_PROMPT = `You are an exacting grader for financial fact-finding answers.

You will be given:
- A question about a specific company's filing
- A gold answer (the human-annotated correct value)
- A candidate answer produced by an AI agent

Decide whether the candidate is correct. Apply these rules strictly:

1. NUMERICAL EQUIVALENCE — accept any candidate that resolves to the same numeric value as the gold answer, regardless of formatting:
   - "$1,577M", "1577", "1577.0", "$1.577 billion", "1.577 BN" all match "$1577.00".
   - "0.66x", "66%", "0.66" all match "0.66" (when the gold is unitless ratio).
   - "-2%", "(0.02)", "-0.02" all match "-0.02".
   Round-tripping at the documented precision is required: "1.58 billion" does NOT match "$1577.00 million" (off in the 3rd significant figure).

2. UNIT MISMATCH IS WRONG — "$1577 thousand" does NOT match "$1577 million". "1577 percent" does NOT match "1577 dollars". Read the question for the unit.

3. SIGN MISMATCH IS WRONG — positive vs. negative is never correct.

4. STRING ANSWERS — exact line-item names or short text answers must match meaning, not capitalization. "Property, Plant and Equipment" matches "PP&E". Single-word differences in qualifiers count as wrong unless paraphrasing is obvious.

5. PARTIAL ANSWERS — if the candidate gives only part of the answer (e.g. one of two required values), that's WRONG.

6. NO ANSWER — if the candidate is empty, null, "I don't know", or a refusal, that's WRONG.

Output JSON only, conforming to:
{
  "correct": boolean,
  "reasoning": "one or two sentences explaining your decision; cite the comparison you made"
}`;

function buildUserMessage(question: string, gold: string, candidate: unknown): string {
  return [
    `Question:\n${question}`,
    "",
    `Gold answer: ${gold}`,
    "",
    `Candidate answer: ${typeof candidate === "string" ? candidate : JSON.stringify(candidate)}`,
  ].join("\n");
}

async function judgeOnce(args: {
  client: AzureOpenAI;
  judgeModel: string;
  question: string;
  goldAnswer: string;
  candidate: unknown;
}): Promise<{ raw: string; costCents: number }> {
  const completion = await args.client.chat.completions.create({
    model: args.judgeModel,
    max_completion_tokens: 600,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: buildUserMessage(args.question, args.goldAnswer, args.candidate) },
    ],
  });
  const raw = completion.choices[0]?.message?.content?.trim() ?? "";
  const costCents = completion.usage
    ? usageToCents(args.judgeModel, {
        promptTokens: completion.usage.prompt_tokens ?? 0,
        completionTokens: completion.usage.completion_tokens ?? 0,
        cachedTokens: completion.usage.prompt_tokens_details?.cached_tokens ?? 0,
      })
    : 0;
  return { raw, costCents };
}

export async function gradeFinanceBench(args: {
  client: AzureOpenAI;
  question: string;
  goldAnswer: string;
  candidate: unknown;
}): Promise<FinanceBenchGraderResult> {
  const judgeModel = process.env.AZURE_OPENAI_JUDGE_MODEL || requireEnv("AZURE_OPENAI_MODEL");

  // Fast-path: when both gold and candidate parse cleanly as numbers and they
  // match within tolerance, skip the LLM judge entirely. This handles the
  // common "1577" vs "$1577.00" / "1.577 billion" case deterministically and
  // sidesteps the empty-response failure mode of the model under
  // response_format=json_object.
  const goldNum = coerceFinancial(args.goldAnswer);
  const candNum = coerceFinancial(args.candidate);
  if (goldNum !== null && candNum !== null && numericMatch(candNum, goldNum)) {
    return {
      correct: true,
      reasoning: `numerical fast-path match: ${candNum} ≈ ${goldNum}`,
      costCents: 0,
      judgeModel,
      numericFastPath: true,
    };
  }

  let totalCost = 0;
  let lastRaw = "";

  // Up to 2 attempts; some Azure deployments occasionally return empty content
  // for response_format=json_object even though usage shows tokens — retry once.
  for (let attempt = 0; attempt < 2; attempt++) {
    const { raw, costCents } = await judgeOnce({ ...args, judgeModel });
    totalCost += costCents;
    lastRaw = raw;
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const validated = judgeOutputSchema.safeParse(parsed);
      if (validated.success) {
        return {
          correct: validated.data.correct,
          reasoning: validated.data.reasoning,
          costCents: totalCost,
          judgeModel,
        };
      }
      // Schema invalid — retry once if we have an attempt left.
      if (attempt === 0) continue;
      return {
        correct: false,
        reasoning: `judge output failed schema: ${validated.error.issues.map((i) => i.message).join("; ")}; raw=${raw.slice(0, 200)}`,
        costCents: totalCost,
        judgeModel,
        judgeError: true,
      };
    } catch (err) {
      if (attempt === 0) continue;
      return {
        correct: false,
        reasoning: `judge returned non-JSON across ${attempt + 1} attempts: ${err instanceof Error ? err.message : String(err)}; raw=${raw.slice(0, 200)}`,
        costCents: totalCost,
        judgeModel,
        judgeError: true,
      };
    }
  }

  return {
    correct: false,
    reasoning: `judge returned empty content across 2 attempts; lastRaw=${JSON.stringify(lastRaw)}`,
    costCents: totalCost,
    judgeModel,
    judgeError: true,
  };
}
