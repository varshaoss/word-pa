# evals — public-benchmark harness for word-pa

Bun-native runners for two external benchmarks against the orchestrator: **FinanceBench** (local-doc QA over SEC 10-Ks) and **AssistantBench** (realistic web tasks). Each benchmark has a small validation split (5 cases) for fast iteration; full splits run after we're happy with validation. See `plans/plan-evals.md` for the design.

## Prerequisites

Set in `.env` (the project's existing config):

| Var | Used by |
|---|---|
| `AZURE_OPENAI_ENDPOINT` / `_API_KEY` / `_DEPLOYMENT` / `OPENAI_API_VERSION` | both runners |
| `AZURE_OPENAI_MODEL` | the agent under test |
| `TAVILY_API_KEY` | AssistantBench (web sub-agent) |
| `AZURE_OPENAI_JUDGE_MODEL` *(optional)* | FinanceBench LLM judge — falls back to `AZURE_OPENAI_MODEL` |

One-time setup (already done; rerun if you blow away `node_modules`):

```bash
bun install
bun run scripts/convert-financebench-pdfs.ts   # PDFs → markdown for files-MCP
```

## Running a validation pass

```bash
bun run evals/benchmarks/financebench/runner.ts
bun run evals/benchmarks/assistantbench/runner.ts
```

Each runner prints per-case progress and writes:

- `evals/runs/<benchmark>-<timestamp>/<caseId>.json` — full transcript per case (message history, tool calls, telemetry, grader output)
- `evals/runs/<benchmark>-<timestamp>/report.md` — aggregate markdown table (pass-rate, mean cost, p50/p90 latency, tool histogram)

Validation passes typically run in 3–8 minutes and cost ~3–5¢ per benchmark.

## Adding cases

### FinanceBench

Cases come from the public 150-case set at `evals/benchmarks/financebench/financebench_open_source.jsonl`. To add cases:

1. Pick `financebench_id` values you want from the JSONL.
2. For each new company, drop the corresponding 10-K PDF into `evals/benchmarks/financebench/docs/` (download from `github.com/patronus-ai/financebench/raw/main/pdfs/<doc_name>.pdf`).
3. Re-run `bun run scripts/convert-financebench-pdfs.ts` (idempotent — skips up-to-date `.md`).
4. Append to `cases.validation.json` using the same shape as existing entries.

The runner indexes the entire `docs/` directory once at the start of a run, so the agent's hybrid search will see all doc markdowns.

### AssistantBench

Cases come from the 33-row HuggingFace validation split. The full split is cached at `evals/benchmarks/assistantbench/_raw-validation.json`. To add cases:

1. Inspect `_raw-validation.json` for the IDs you want.
2. Append entries to `cases.validation.json` matching the existing shape: `id`, `task`, `goldAnswer`, `goldUrls`, `difficulty`, `expectedShape` (one of `string` / `number` / `list`).

`expectedShape` drives the grader's scoring rule (token-F1 for strings/lists, log-ratio for numbers). Get it right or scoring will misfire.

## Adding a new benchmark

Pattern to follow:

1. Create `evals/benchmarks/<name>/`.
2. Curate `cases.validation.json` with the fields your grader needs.
3. Implement `grader.ts` returning per-case `{ accuracy | correct, ... }`. If you need an LLM judge, copy the structure of `financebench/grader.ts`; if scoring is programmatic, copy `assistantbench/grader.ts`.
4. Implement `runner.ts` — it should:
   - Validate env vars via `requireEnv`
   - Load cases
   - Spawn docs-MCP via `spawnMcpClient`
   - Call `runOrchestratorOnce({ client, mcp, prompt, allowedTools, rootsToIndex? })` per case
   - Pass the candidate to your grader
   - Build a `CaseRecord` and call `writeTranscript`
   - At the end, call `buildMarkdown` from `evals/shared/report.ts`
5. Use `allowedTools` to scope the agent's tool surface to what the benchmark actually requires (e.g. `["delegate_to_files", "read_document"]` for doc QA, `["delegate_to_web"]` for web QA). This stops the agent from wandering into unrelated sub-agents.

## Phase 2 (full runs) — pending

When the validation split looks healthy:

- FinanceBench: pre-convert all `pdfs/*.pdf` (~360 docs) by dropping them into `docs/` and rerunning the convert script. Build `cases.full.json` from all 150 entries in `financebench_open_source.jsonl`. Re-use the same runner.
- AssistantBench: dev-only (33 cases) is the default. For the full 214 with leaderboard submission, run against the test split and post predictions to the HF Spaces portal.

Estimated cost per full pass: 150 + 33 ≈ $15–25; 150 + 214 ≈ $25–50.

## Known issues to iterate on

- **Bun stdout buffering on Windows**: long runs don't flush to redirected files until exit. Tail the `evals/runs/_latest-stdout.log` only after a Monitor event fires, or just read transcripts directly.
- **Agent forgets `submit_answer`**: rare but observed (Adobe case in the first FinanceBench run). The strengthened eval prompt in `src/orchestrator/runOnce.ts` (EVAL_PROMPT_SUFFIX) should pin this; if it recurs, consider adding a fallback that parses the last assistant text.
- **Format mismatch on financial ratios**: the AES case answered `-1.42%` (percentage) for a gold `-0.02` (decimal). The eval prompt now nudges format-matching, but financial-ratio convention may need a domain-specific hint.
- **Concurrent runs**: don't launch two runners at once — they'll race on the docs-MCP and files-MCP spawn. Wait for one to finish, or pick a different split.

## Layout

```
evals/
├── README.md                              ← this file
├── benchmarks/
│   ├── financebench/
│   │   ├── cases.validation.json
│   │   ├── financebench_open_source.jsonl ← upstream dataset
│   │   ├── docs/                          ← .pdf + .md (converted)
│   │   ├── runner.ts
│   │   └── grader.ts
│   └── assistantbench/
│       ├── cases.validation.json
│       ├── _raw-validation.json           ← upstream dump for cherry-picking
│       ├── validation.parquet             ← upstream parquet
│       ├── runner.ts
│       └── grader.ts
├── shared/
│   ├── transcript.ts                      ← per-case JSONL writer
│   └── report.ts                          ← markdown table writer
└── runs/
    └── <benchmark>-<timestamp>/           ← per-run output
        ├── <caseId>.json
        └── report.md
```
