import type { AzureOpenAI } from "openai";
import type { ChatCompletionMessageParam } from "openai/resources";
import { resolve, dirname } from "node:path";
import { readdir, mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { docxToMarkdown } from "../../core/markdown";
import { usageToCents } from "../../core/pricing";
import { requireEnv } from "../../core/env";
import {
  panelTurnSchema,
  type AgentResult,
  type PanelReport,
  type PanelTurn,
} from "../../core/types";

const MAX_COST_CENTS = 30;

export type PanelInput = {
  path: string;
  originalTask: string;
  client: AzureOpenAI;
  onTurn?: (turn: PanelTurn, index: number) => void;
};

export type PanelResult = AgentResult & {
  report?: PanelReport;
  parseErrors?: string[];
};

type Persona = { name: string; systemPrompt: string };

let cachedPersonas: Persona[] | null = null;

const PANEL_DIR = dirname(fileURLToPath(import.meta.url));
const PERSONAS_DIR = resolve(PANEL_DIR, "personas");

async function loadPersonas(): Promise<Persona[]> {
  if (cachedPersonas) return cachedPersonas;
  const files = (await readdir(PERSONAS_DIR)).filter((f) => f.endsWith(".md")).sort();
  const loaded: Persona[] = [];
  for (const f of files) {
    const text = await Bun.file(resolve(PERSONAS_DIR, f)).text();
    const nameMatch = text.match(/\*\*([^*]+)\*\*/);
    const name = nameMatch ? nameMatch[1].trim() : f.replace(/\.md$/, "");
    loaded.push({ name, systemPrompt: text });
  }
  cachedPersonas = loaded;
  return loaded;
}

function buildUserMessage(args: {
  docMarkdown: string;
  originalTask: string;
  priorTurns: PanelTurn[];
}): string {
  const priorBlock =
    args.priorTurns.length === 0
      ? "No prior panelists yet — you are speaking first."
      : args.priorTurns
          .map(
            (t, i) =>
              `### Panelist ${i + 1}: ${t.persona}\n` +
              `Take: ${t.take}\n` +
              (t.critiques.length === 0
                ? "Critiques: (none)"
                : `Critiques:\n${t.critiques
                    .map((c) => `- [${c.severity}] "${c.quote}" — ${c.issue}`)
                    .join("\n")}`) +
              (t.engages_with.length === 0 ? "" : `\nEngaged with: ${t.engages_with.join(", ")}`)
          )
          .join("\n\n");

  return [
    `Original user task:\n${args.originalTask}`,
    "",
    "## Document under review",
    "",
    args.docMarkdown || "(empty)",
    "",
    "## Prior panelists",
    "",
    priorBlock,
  ].join("\n");
}

function tryParseTurn(
  raw: string,
  expectedPersona: string
): { ok: true; turn: PanelTurn } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const validated = panelTurnSchema.safeParse(parsed);
  if (!validated.success) {
    const msg = validated.error.issues
      .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
      .join("; ");
    return { ok: false, error: msg };
  }
  const turn = validated.data;
  // Force the persona field to the expected name to defend against the model
  // re-labelling itself; everything else is its own.
  return { ok: true, turn: { ...turn, persona: expectedPersona } };
}

export async function runPanelAgent(input: PanelInput): Promise<PanelResult> {
  const model = process.env.AZURE_OPENAI_PANEL_MODEL || requireEnv("AZURE_OPENAI_MODEL");

  const absPath = resolve(input.path);
  let docMarkdown: string;
  try {
    docMarkdown = await docxToMarkdown(absPath);
  } catch (err) {
    return {
      summary: `failed to read ${absPath}: ${err instanceof Error ? err.message : String(err)}`,
      costCents: 0,
      stepsUsed: 0,
      exitReason: "error",
    };
  }

  const personas = await loadPersonas();

  const turns: PanelTurn[] = [];
  const parseErrors: string[] = [];
  let totalCostCents = 0;
  let stepsUsed = 0;

  for (const persona of personas) {
    if (totalCostCents >= MAX_COST_CENTS) {
      parseErrors.push(`hit budget cap (${MAX_COST_CENTS}¢) before ${persona.name}`);
      break;
    }
    const messages: ChatCompletionMessageParam[] = [
      { role: "system", content: persona.systemPrompt },
      {
        role: "user",
        content: buildUserMessage({
          docMarkdown,
          originalTask: input.originalTask,
          priorTurns: turns,
        }),
      },
    ];

    const completion = await input.client.chat.completions.create({
      model,
      messages,
      response_format: { type: "json_object" },
    });
    stepsUsed += 1;

    if (completion.usage) {
      totalCostCents += usageToCents(model, {
        promptTokens: completion.usage.prompt_tokens ?? 0,
        completionTokens: completion.usage.completion_tokens ?? 0,
        cachedTokens: completion.usage.prompt_tokens_details?.cached_tokens ?? 0,
      });
    }

    const raw = completion.choices[0]?.message?.content ?? "";
    const result = tryParseTurn(raw, persona.name);
    if (!result.ok) {
      parseErrors.push(`${persona.name}: ${result.error}`);
      continue;
    }
    const turnIndex = turns.length;
    turns.push(result.turn);
    if (input.onTurn) {
      try {
        input.onTurn(result.turn, turnIndex);
      } catch {
        // The callback is presentation-only; never let a UI bug abort the panel.
      }
    }
  }

  const report: PanelReport = { path: absPath, turns };

  let dumpPath: string | undefined;
  if (turns.length > 0) {
    try {
      await mkdir("eval", { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      dumpPath = resolve("eval", `panel-${stamp}.json`);
      await writeFile(dumpPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    } catch {
      dumpPath = undefined;
    }
  }

  const majors = turns.flatMap((t) =>
    t.critiques.filter((c) => c.severity === "major").map(() => t.persona)
  );
  const summary =
    turns.length === 0
      ? `panel produced no usable turns (${parseErrors.length} parse errors)`
      : `${turns.length} panelists weighed in; ${majors.length} major critique(s) total` +
        (majors.length > 0 ? ` from ${[...new Set(majors)].join(", ")}` : "") +
        (dumpPath ? ` · full report: ${dumpPath}` : "");

  return {
    summary,
    costCents: totalCostCents,
    stepsUsed,
    exitReason: totalCostCents >= MAX_COST_CENTS ? "budget_cap" : "no_tools",
    report,
    ...(parseErrors.length > 0 ? { parseErrors } : {}),
  };
}
