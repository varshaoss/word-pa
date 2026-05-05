import { AzureOpenAI } from "openai";
import { resolve } from "node:path";
import { mkdir, appendFile, stat } from "node:fs/promises";
import { z } from "zod";
import { docxToMarkdown } from "../core/markdown";
import { usageToCents } from "../core/pricing";
import { requireEnv as requireEnvVar } from "../core/env";

const dimensionScores = z.object({
  clarity: z.number().int().min(1).max(5),
  accuracy: z.number().int().min(1).max(5),
  completeness: z.number().int().min(1).max(5),
  structure: z.number().int().min(1).max(5),
});

const judgeOutputSchema = z.object({
  scores: z.object({ A: dimensionScores, B: dimensionScores }),
  winner: z.enum(["A", "B", "tie"]),
  reasoning: z.string().min(1),
});

type JudgeOutput = z.infer<typeof judgeOutputSchema>;
type BlindLabel = "A" | "B";
type Side = "left" | "right";

type EvalRecord = {
  timestamp: string;
  model: string;
  paths: { left: string; right: string };
  blindMapping: Record<BlindLabel, Side>;
  task?: string;
  result: JudgeOutput;
  resolvedWinner: Side | "tie";
  costCents?: number;
};

type CliArgs = { left: string; right: string; task?: string };

function parseArgs(argv: string[]): CliArgs {
  const positional: string[] = [];
  let task: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--task") {
      task = argv[++i];
    } else {
      positional.push(argv[i]);
    }
  }
  if (positional.length !== 2) {
    console.error(
      "usage: bun run src/eval/runEval.ts <docA.docx> <docB.docx> [--task '<original task>']"
    );
    process.exit(1);
  }
  return { left: resolve(positional[0]), right: resolve(positional[1]), task };
}

function requireEnv(): {
  endpoint: string;
  apiKey: string;
  deployment: string;
  apiVersion: string;
  model: string;
} {
  const endpoint = process.env.AZURE_OPENAI_ENDPOINT;
  const apiKey = process.env.AZURE_OPENAI_API_KEY;
  const deployment = process.env.AZURE_OPENAI_DEPLOYMENT;
  const apiVersion = process.env.OPENAI_API_VERSION;
  if (!endpoint || !apiKey || !deployment || !apiVersion) {
    console.error("missing Azure OpenAI env vars — copy .env.example to .env and fill in");
    process.exit(1);
  }
  const model = process.env.AZURE_OPENAI_EVAL_MODEL || requireEnvVar("AZURE_OPENAI_MODEL");
  return { endpoint, apiKey, deployment, apiVersion, model };
}

async function ensureFile(path: string): Promise<void> {
  try {
    const s = await stat(path);
    if (!s.isFile()) {
      console.error(`not a file: ${path}`);
      process.exit(1);
    }
  } catch {
    console.error(`file not found: ${path}`);
    process.exit(1);
  }
}

function buildBlindMapping(): {
  mapping: Record<BlindLabel, Side>;
  pickDoc: (label: BlindLabel, leftMd: string, rightMd: string) => string;
} {
  const leftIsA = Math.random() < 0.5;
  const mapping: Record<BlindLabel, Side> = leftIsA
    ? { A: "left", B: "right" }
    : { A: "right", B: "left" };
  const pickDoc = (label: BlindLabel, leftMd: string, rightMd: string) =>
    mapping[label] === "left" ? leftMd : rightMd;
  return { mapping, pickDoc };
}

function parseJudgeOutput(raw: string): JudgeOutput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error(
      `failed to parse judge output as JSON: ${err instanceof Error ? err.message : String(err)}`
    );
    console.error(`raw output:\n${raw}`);
    process.exit(1);
  }
  const validated = judgeOutputSchema.safeParse(parsed);
  if (!validated.success) {
    console.error("judge output failed schema validation:");
    for (const issue of validated.error.issues) {
      console.error(`  ${issue.path.join(".") || "<root>"}: ${issue.message}`);
    }
    console.error(`raw output:\n${raw}`);
    process.exit(1);
  }
  return validated.data;
}

function summarise(record: EvalRecord): string {
  const { result, paths, blindMapping, resolvedWinner } = record;
  const winnerLine =
    resolvedWinner === "tie"
      ? "winner: TIE"
      : `winner: ${resolvedWinner === "left" ? paths.left : paths.right}`;
  const score = (s: {
    clarity: number;
    accuracy: number;
    completeness: number;
    structure: number;
  }) =>
    `clarity=${s.clarity} accuracy=${s.accuracy} completeness=${s.completeness} structure=${s.structure}`;
  const cost = record.costCents !== undefined ? `\ncost: ${record.costCents.toFixed(2)}¢` : "";
  return [
    "",
    "=== eval result ===",
    `left:  ${paths.left}`,
    `right: ${paths.right}`,
    winnerLine,
    `scores (A=${blindMapping.A}, B=${blindMapping.B}):`,
    `  A: ${score(result.scores.A)}`,
    `  B: ${score(result.scores.B)}`,
    "",
    `reasoning: ${result.reasoning}${cost}`,
    "",
    "logged to eval/results.jsonl",
  ].join("\n");
}

async function main() {
  const { left, right, task } = parseArgs(process.argv.slice(2));
  const env = requireEnv();
  await Promise.all([ensureFile(left), ensureFile(right)]);

  const [leftMd, rightMd] = await Promise.all([docxToMarkdown(left), docxToMarkdown(right)]);

  const { mapping, pickDoc } = buildBlindMapping();
  const docA = pickDoc("A", leftMd, rightMd);
  const docB = pickDoc("B", leftMd, rightMd);

  const systemPrompt = await Bun.file("src/eval/judge-prompt.md").text();
  const userContent = [
    task ? `Original task context:\n${task}\n` : "",
    "## Document A\n",
    docA || "(empty)",
    "\n\n## Document B\n",
    docB || "(empty)",
  ].join("\n");

  const client = new AzureOpenAI({
    endpoint: env.endpoint,
    apiKey: env.apiKey,
    deployment: env.deployment,
    apiVersion: env.apiVersion,
  });

  const completion = await client.chat.completions.create({
    model: env.model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userContent },
    ],
    response_format: { type: "json_object" },
  });

  const raw = completion.choices[0]?.message?.content ?? "";
  if (!raw.trim()) {
    console.error("judge returned empty content");
    process.exit(1);
  }
  const result = parseJudgeOutput(raw);

  const resolvedWinner: Side | "tie" = result.winner === "tie" ? "tie" : mapping[result.winner];

  let costCents: number | undefined;
  if (completion.usage) {
    costCents = usageToCents(env.model, {
      promptTokens: completion.usage.prompt_tokens ?? 0,
      completionTokens: completion.usage.completion_tokens ?? 0,
      cachedTokens: completion.usage.prompt_tokens_details?.cached_tokens ?? 0,
    });
  }

  const record: EvalRecord = {
    timestamp: new Date().toISOString(),
    model: env.model,
    paths: { left, right },
    blindMapping: mapping,
    task,
    result,
    resolvedWinner,
    costCents,
  };

  await mkdir("eval", { recursive: true });
  await appendFile("eval/results.jsonl", `${JSON.stringify(record)}\n`, "utf8");

  console.log(summarise(record));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
