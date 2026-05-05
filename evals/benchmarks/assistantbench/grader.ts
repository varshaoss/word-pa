// Grader for AssistantBench-style structured answers.
//
// Ports the type-aware scoring from UKGovernmentBEIS/inspect_evals/assistant_bench
// into Bun. Three shapes covered:
//
//   - string  → token-F1 (lowercased, punctuation-stripped) over the whitespace split
//   - number  → max(0, 1 - log10(max(p, g) / min(p, g))); 0 vs nonzero scores 0
//   - list    → flatten with single spaces and run token-F1
//
// JSON-shaped answers are not in our 5-case validation set; we'll add the
// per-key dispatch when Phase 2 needs it.

export type ExpectedShape = "string" | "number" | "list";

export type GraderInput = {
  shape: ExpectedShape;
  candidate: string | number | string[] | Record<string, unknown> | null;
  gold: string;
};

export type GraderOutput = {
  accuracy: number; // 0..1
  answered: boolean;
  detail: string;
};

const PUNCT = /[.,!?:;\"'`(){}[\]<>\\/|*_~#@\$&+=\-]/g;

function normaliseTokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(PUNCT, " ")
    .split(/\s+/)
    .filter(Boolean);
}

export function tokenF1(predRaw: string, goldRaw: string): number {
  const pred = normaliseTokens(predRaw);
  const gold = normaliseTokens(goldRaw);
  if (pred.length === 0 && gold.length === 0) return 1;
  if (pred.length === 0 || gold.length === 0) return 0;
  const goldCounts = new Map<string, number>();
  for (const t of gold) goldCounts.set(t, (goldCounts.get(t) ?? 0) + 1);
  let overlap = 0;
  for (const t of pred) {
    const c = goldCounts.get(t) ?? 0;
    if (c > 0) {
      overlap += 1;
      goldCounts.set(t, c - 1);
    }
  }
  if (overlap === 0) return 0;
  const precision = overlap / pred.length;
  const recall = overlap / gold.length;
  return (2 * precision * recall) / (precision + recall);
}

export function numberScore(pred: number, gold: number): number {
  if (!Number.isFinite(pred) || !Number.isFinite(gold)) return 0;
  if (pred === gold) return 1;
  if (pred === 0 || gold === 0) return 0;
  // sign mismatch → no credit
  if (Math.sign(pred) !== Math.sign(gold)) return 0;
  const a = Math.abs(pred);
  const b = Math.abs(gold);
  const ratio = Math.max(a, b) / Math.min(a, b);
  return Math.max(0, 1 - Math.log10(ratio));
}

function coerceToNumber(x: unknown): number | null {
  if (typeof x === "number") return x;
  if (typeof x !== "string") return null;
  // Strip currency symbols, commas, percent, surrounding whitespace
  const cleaned = x.replace(/[$,€£¥%]/g, "").trim();
  if (cleaned === "") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function flattenToString(x: unknown): string {
  if (Array.isArray(x)) return x.map(flattenToString).join(" ");
  if (x === null || x === undefined) return "";
  if (typeof x === "object") return Object.values(x as Record<string, unknown>).map(flattenToString).join(" ");
  return String(x);
}

export function gradeOne(input: GraderInput): GraderOutput {
  const { shape, candidate, gold } = input;
  if (candidate === null || candidate === undefined) {
    return { accuracy: 0, answered: false, detail: "no answer submitted" };
  }
  if (shape === "number") {
    const p = coerceToNumber(candidate);
    const g = coerceToNumber(gold);
    if (p === null || g === null) {
      return {
        accuracy: 0,
        answered: true,
        detail: `could not coerce to numbers: pred=${JSON.stringify(candidate)} gold=${JSON.stringify(gold)}`,
      };
    }
    const score = numberScore(p, g);
    return { accuracy: score, answered: true, detail: `numberScore(${p}, ${g}) = ${score.toFixed(4)}` };
  }
  // string + list both fold to whitespace-flattened token-F1
  const predStr = flattenToString(candidate);
  const goldStr = gold;
  const score = tokenF1(predStr, goldStr);
  return {
    accuracy: score,
    answered: true,
    detail: `tokenF1(\`${predStr.slice(0, 80)}\`, \`${goldStr.slice(0, 80)}\`) = ${score.toFixed(4)}`,
  };
}
