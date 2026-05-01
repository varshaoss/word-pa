export type Usage = {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
};

type Rate = { inputPer1M: number; cachedPer1M: number; outputPer1M: number };

const DEFAULT_RATE: Rate = { inputPer1M: 15, cachedPer1M: 1.5, outputPer1M: 60 };

// value in cents
const RATES: Record<string, Rate> = {
  "gpt-5.4-mini": { inputPer1M: 75, cachedPer1M: 8, outputPer1M: 450 },
  "gpt-5.4-nano": { inputPer1M: 20, cachedPer1M: 2, outputPer1M: 125 },
  "gpt-5.4": { inputPer1M: 250, cachedPer1M: 25, outputPer1M: 1500 },
  "kimi-k2.6": { inputPer1M: 95, cachedPer1M: 95, outputPer1M: 400 },
};

function rateFor(model: string): Rate {
  const key = model.toLowerCase();
  for (const [name, r] of Object.entries(RATES)) {
    if (key.startsWith(name.toLowerCase())) return r;
  }
  return DEFAULT_RATE;
}

export function usageToCents(model: string, usage: Usage): number {
  const r = rateFor(model);
  const uncachedPrompt = Math.max(0, usage.promptTokens - usage.cachedTokens);
  const dollars =
    (uncachedPrompt / 1_000_000) * (r.inputPer1M / 100) +
    (usage.cachedTokens / 1_000_000) * (r.cachedPer1M / 100) +
    (usage.completionTokens / 1_000_000) * (r.outputPer1M / 100);
  return dollars * 100;
}
