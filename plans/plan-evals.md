# plan-evals — public-benchmark eval harness

## Context

Two external benchmarks chosen, one for each retrieval half of the agent:

- **FinanceBench** (Patronus, 150 open-source cases) — local-doc QA over real SEC 10-Ks. Stresses the **files sub-agent**.
- **AssistantBench** (Yoran et al., 214 web tasks; 33 in the public dev split) — realistic web tasks with structured answers. Stresses the **web sub-agent**.

**Staged delivery (per user direction):**
1. **Phase 1 — Validation harness, 5 + 5 cases.** Quick loop for iterating on agent prompts/tools without burning cost. Targets ~$3 per full pass.
2. **Phase 2 — Full run (deferred).** Triggered only after Phase 1 pass-rate is acceptable. 150 + 33 (or + 214 with HF leaderboard submission — open).

**Why staged:** running 364 cases per debugging cycle is wasteful; a 10-case validation set catches harness bugs and obvious agent regressions for cents. Decision to run the full set is gated on a healthy validation score.

**Architectural call:** custom Bun adapters under `evals/`, no Inspect AI. Inspect ships AssistantBench scoring but not FinanceBench (no published harness for that one), so adopting Inspect saves us half a benchmark at the cost of a Python subprocess boundary. Reimplement AssistantBench's scoring in Bun (it's documented; see §Phase 1 grader notes).

## Phase 1 — Validation harness (in scope now)

### Prerequisites (must land before any case runs)

1. **Non-interactive `runOnce(prompt)` entry point.** Today `mainAgentLoop` (`src/orchestrator/orchestratorAgent.ts:39`) blocks on stdin in a `while(true)` REPL. Extract:
   - `setupOrchestrator(client, mcp, opts)` — tools, message history, stats, returns a `runTurn(userMessage)` closure.
   - `mainAgentLoop` — REPL that calls `runTurn` per stdin line.
   - `runOnce(prompt, opts)` — thin wrapper: `setupOrchestrator` → `runTurn(prompt)` → return `{ answer, transcript, stats, exitReason }`.

2. **`submit_answer` tool.** The agent emits its final answer through a structured tool call rather than parsed prose. Implemented as a local delegate in the orchestrator (no MCP needed): the agent calls `submit_answer({ answer: string | number | string[] | object })`, the harness captures it via a hook, the agent loop terminates. Same pattern as existing `delegate_to_*` functions in `src/orchestrator/delegates.ts`.

3. **PDF → markdown for the 5 FinanceBench docs.** Hand-convert just the 5 PDFs needed for the validation cases. Use `pdf-parse` (pure-JS, Bun-compatible, no system dep). Stored under `evals/benchmarks/financebench/docs/`. Indexed via the existing files-MCP root mechanism.

### Case selection

**FinanceBench (5 cases).** Pick `question_type: "metrics-generated"` cases — single-doc, single-fact, dollar/numeric answers. Confirmed example schema:
```json
{
  "financebench_id": "financebench_id_03029",
  "company": "3M",
  "doc_name": "3M_2018_10K",
  "question": "What is the FY2018 capital expenditure amount (in USD millions) for 3M?",
  "answer": "$1577.00",
  "evidence": [{ "evidence_text": "...", "evidence_page_num": 59, "doc_name": "3M_2018_10K" }]
}
```
Selection criteria: 5 distinct companies, all single-doc lookup, mix of cash-flow / income-statement / balance-sheet line items.

**AssistantBench (5 cases).** From the 33 public dev cases. Confirmed example schema:
```json
{
  "id": "b36ef2d8...",
  "task": "Which gyms near Tompkins Square Park (<200m) have fitness classes before 7am?",
  "answer": "CrossFit East River Avea Pilates",
  "gold_url": "https://beastriver.com/schedule https://aveapilates.com/book-now-ev/",
  "difficulty": "Hard"
}
```
Selection criteria: 3 Medium + 2 Hard, varied answer shapes (one number, one string, one list, one JSON-ish, one short answer). Bias toward tasks Tavily can plausibly resolve in 1–2 search hops.

### Layout

```
evals/
├── benchmarks/
│   ├── financebench/
│   │   ├── cases.validation.json     # 5 cases, ours
│   │   ├── docs/                     # 5 pre-converted .md from PDFs
│   │   ├── runner.ts                 # case loop + per-case orchestrator invocation
│   │   ├── grader.ts                 # LLM-as-judge, numerical-equivalence aware
│   │   └── README.md
│   └── assistantbench/
│       ├── cases.validation.json     # 5 of the 33 dev cases
│       ├── runner.ts
│       ├── grader.ts                 # F1 / log-ratio / list / JSON, ported from inspect_evals
│       └── README.md
├── shared/
│   ├── runOnce.ts                    # the new orchestrator entry, re-export
│   ├── transcript.ts                 # per-case JSONL log
│   └── report.ts                     # markdown summary writer
└── README.md
```

### Graders

- **AssistantBench grader (Bun port of `inspect_evals` scoring).** Type-aware over `string | number | string[] | object`:
  - String → token-F1 against gold.
  - Number → `max(0, 1 − log(max(A, A′) / min(A, A′)))`.
  - List → per-item string-F1, mean.
  - JSON → per-key match; missing key = 0.
  Returns `{ accuracy: 0..1, answered: boolean }`. Aggregate metrics: mean accuracy + answer rate.

- **FinanceBench grader (LLM-as-judge).** No official grader exists. Use a fresh judge call with strict instructions: "Is the candidate answer numerically equivalent to the gold answer? '$1,577 million', '1577.0M', '$1.577 billion' all match '$1577.00'. Return `{ correct: boolean, reasoning: string }`." Use a separate model env (`AZURE_OPENAI_JUDGE_MODEL`) so we don't self-grade with the agent's own model. Falls back to `AZURE_OPENAI_MODEL` if unset.

### Per-case telemetry

For each case the runner records: agent answer, gold answer, grader output, `exitReason`, `stepsUsed`, `costCents`, latency, tool-call count + names, transcript path. Aggregated to a markdown table you can paste into a PR or doc.

### Cost estimate

10 cases × mean ~30¢ per case agent cost + ~5¢ per case judge cost = **~$3.50 per full validation pass**. A 5-case-only smoke (one benchmark) is ~$2.

### Iteration target

Run validation, watch failures, iterate orchestrator prompt / sub-agent prompts / tool seeding until **≥7/10** pass on validation. That gates Phase 2.

## Phase 2 — Full run (deferred)

Triggered only after Phase 1 plateaus. Adds:

- **All 150 FinanceBench cases.** Pre-convert the full `/pdfs/` set (~360 PDFs) one time into `evals/benchmarks/financebench/docs/`, index in files-MCP. Re-uses Phase 1 runner unchanged.
- **AssistantBench: 33 dev OR 214 + leaderboard submission (open decision).** 33 dev gives an internal number for free. 214 + leaderboard requires HF Spaces submission and gets a public score. Default to 33; promote to 214 only if external numbers are wanted.
- **Cost-cap regression gate (optional).** Fail the run if mean cost-per-pass increases >20% vs the previous archived run.

Estimated cost: 150 + 33 ≈ $15–25 per pass. With full 214: $25–50.

### Open questions for Phase 2 (don't block Phase 1)

1. AssistantBench: dev-only (33) vs full + leaderboard (214)?
2. PDF conversion quality on the full set — does `pdf-parse` hold up on tabular 10-K pages? Fallback to LibreOffice headless if not.
3. Should the FinanceBench LLM judge be a different *family* than the agent (e.g., judge with a different deployment), to avoid same-model bias?

## Critical files

- `src/orchestrator/orchestratorAgent.ts` — extract `setupOrchestrator` + `runTurn`; export `runOnce`.
- `src/orchestrator/delegates.ts` — add `submit_answer` delegate (Phase 1 only — eval-mode tool, registered conditionally).
- `evals/shared/runOnce.ts` — re-export + harness wrapper.
- `evals/benchmarks/financebench/{runner,grader}.ts` (new).
- `evals/benchmarks/assistantbench/{runner,grader}.ts` (new).

## Reuse / patterns to follow

- `usageToCents` (`src/core/pricing.ts`) — already centralised cost accounting.
- `AgentResult.exitReason` (`src/core/types.ts`) — already discriminates `clean | step_cap | budget_cap | error | no_tools`; surface as a categorical telemetry column.
- `agentLoop` event hooks (`src/core/agentLoop.ts`) — emit `step`, `toolCall`, `toolResult`; the runner hangs telemetry off these rather than parsing transcripts.
- Existing `runEval.ts` blinded pairwise judge (`src/eval/runEval.ts`) — keep as-is; complementary, not replaced. Different question.

## Verification

Phase 1 is "done" when:

1. `bun run evals/benchmarks/financebench/runner.ts --split validation` runs end-to-end, no manual intervention.
2. `bun run evals/benchmarks/assistantbench/runner.ts --split validation` ditto.
3. Output is a markdown table: per-case row + aggregate footer.
4. Re-running the same suite gives stable pass-count ±1 case (confirms suite isn't itself flaky).
5. The orchestrator REPL still works exactly as before (regression check on the `mainAgentLoop` extract).

Phase 2 is "done" when:

1. Full benchmark cost per pass is documented and within budget.
2. A baseline run is archived (results + transcripts) so future runs can diff against it.
