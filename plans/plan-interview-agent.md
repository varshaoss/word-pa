# Interview agent — plan

A new orchestrator **mode** that turns Word-PA into a structured interviewer. The user types `/interview prd` (or another type), and the agent asks one question at a time until it has enough to write the document, then calls `create_document` to graduate.

## Why a mode, not a sub-agent

Sub-agents in this project run closed loops and return a summary — they don't talk to the user mid-execution. An interviewer is fundamentally a multi-turn dialogue with the user. The right home is the orchestrator's REPL, gated by a slash command that swaps the system prompt for the duration of the interview.

## User flow

```
> /interview prd

Word-PA: Starting PRD interview. I'll ask 5–8 questions, then draft the doc.
         Q1: Who's the primary user — end users, internal teams, partners?

> end users, mostly self-serve

Word-PA: Q2: What problem does this solve for them today?

> ... 4–6 more turns ...

Word-PA: Got enough. I'll draft a PRD with these sections:
         • Audience  • Problem  • Success metrics  • Scope (in/out)  • Risks
         Ship it?

> yes

Word-PA: [calls create_document → ./out/prd-data-export.docx]
         Draft saved to ./out/prd-data-export.docx
```

Exit conditions:
- Model calls `create_document` successfully → exit interview mode, return to normal Word-PA.
- User types `/interview cancel` → exit without writing.
- User types `/exit` → exit the whole REPL (existing behavior).

## File layout

```
src/orchestrator/interview/
  index.ts                  # enter/exit, mode state, prompt builder
  prompt.md                 # interviewer persona template (uses {{schema}} placeholder)
  schemas/
    prd.ts                  # PRD schema (first type)
    index.ts                # registry: type-name → schema
```

No changes to `core/`, no new MCP servers, no new sub-agents.

## Schema shape

A schema is a typed list of required fields. Each field has a name, a one-line description, and 1–2 example questions to anchor the model's tone.

```ts
export type FieldSpec = {
  name: string;            // e.g. "audience"
  description: string;     // for the model: what info this field holds
  exampleQuestions: string[]; // 1–2 sample questions the model can adapt
};

export type InterviewSchema = {
  type: string;            // "prd"
  docTitle: string;        // "Product Requirements Document"
  fields: FieldSpec[];
  outlineTemplate: string; // a markdown outline shown to the user before graduation
};
```

PRD fields (first cut): `audience`, `problem`, `success_metrics`, `scope`, `risks`. Five fields keeps the interview to ~6 turns including the confirm-and-ship step.

## Interviewer prompt (skeleton)

`src/orchestrator/interview/prompt.md` — rendered with the schema substituted in:

```
You are Word-PA in interview mode. You are gathering information from the user to draft a {{docTitle}}.

Required fields:
{{fields-as-bullet-list-with-descriptions}}

Rules:
- Ask ONE question at a time. Short, conversational.
- Adapt follow-ups to the previous answer. Do not read from a script.
- Internally track which fields are filled; do not restate them back unless useful.
- Aim for 5–8 questions total. If a field is genuinely unknowable, note it and proceed.
- Before writing, summarise the outline you intend to produce and ask the user to confirm. If they say yes / ship it / go, immediately call `create_document` with sections derived from collected info; do not ask again.
- If the user gives a vague answer, ask one clarifier — do not stack three.

Output document:
- Use heading level 1 for the title, level 2 for each major section.
- Section order should match the field order above.
- Keep paragraphs short and scannable. Use bullet lists for enumerable content (scope items, risks).
- Save the .docx to ./out/{{type}}-{{slug-of-topic}}.docx unless the user requests another path.
```

The prompt is the heavy lifter. Most quality issues will be fixed here, not in code.

## Mode state

A small piece of state in `mainAgentLoop`:

```ts
type InterviewState = {
  schema: InterviewSchema;
  originalSystemPrompt: string;  // restored on exit
  startedAt: number;
};
let interview: InterviewState | null = null;
```

When `interview` is non-null:
- `messageHistory[0]` (system) is the interviewer prompt.
- After each turn, check the assistant's tool calls: if any was `create_document` and its result was `ok: true`, exit interview mode (restore `originalSystemPrompt`, log a green "interview complete" line, set `interview = null`).
- Other tool calls (e.g. `delegate_to_files`, `delegate_to_memory`) remain available — interviewing on top of context is useful.

## Slash command surface

Extend `parseSlashCommand` in `orchestratorAgent.ts`:

| Command | Effect |
|---|---|
| `/interview` | List available types (just `prd` in v1). |
| `/interview prd` | Enter PRD interview mode. Errors if already in interview mode. |
| `/interview cancel` | Exit interview mode. No-op if not in one. |

## Graduation detection

After each `runOrchestratorTurn`, walk the **last assistant message** in `messageHistory`. If it has `tool_calls`, find the matching `tool` role messages that follow. If a tool call named `create_document` has a tool result with no `error`, treat it as graduation.

Add this check at the top of the existing `if (turnOk)` block. Keep it small — don't overfit; if the heuristic gets it wrong, the user can `/interview cancel`.

## Confirmation step (the "ship it?" turn)

The prompt already instructs the model to summarise the outline and ask before writing. **Do not** add code-side confirmation gates — let the prompt drive it. If the model skips it, fix the prompt, not the code.

## What this does NOT include (deferred)

- Multiple doc types beyond PRD. (Add post-mortem, design-doc later — same shape.)
- Critic loop after graduation (the validator sub-agent already exists; orchestrator can be told to call it post-write in a later iteration).
- Resuming an abandoned interview from transcript.
- Schema-driven rendering helper (the model derives sections directly from gathered info).
- A "you missed asking about X" guardrail. The prompt's "list fields up front" approach handles this in practice.

## First-PR scope (concrete)

1. `src/orchestrator/interview/schemas/prd.ts` — PRD schema with 5 fields.
2. `src/orchestrator/interview/schemas/index.ts` — registry: `Record<string, InterviewSchema>`.
3. `src/orchestrator/interview/prompt.md` — template with `{{docTitle}}`, `{{fields}}`, `{{type}}` placeholders.
4. `src/orchestrator/interview/index.ts` — `enterInterview(type)`, `exitInterview()`, `buildInterviewSystemPrompt(schema)`, `detectGraduation(messageHistory)`.
5. Edits in `src/orchestrator/orchestratorAgent.ts`:
   - Add `interview` state variable.
   - Extend `parseSlashCommand` and `SlashCommand` for `/interview` variants.
   - Branch: when entering interview, swap `messageHistory[0]` system prompt; when exiting, restore.
   - After each turn, run `detectGraduation` — if true, exit mode.

Estimated diff: ~150–200 lines net new, mostly in the new `interview/` folder. ~20 lines edited in `orchestratorAgent.ts`.

## How to test (manual)

1. `npm start`
2. `/interview prd`
3. Walk through a fake feature ("data export for end users").
4. Confirm at the outline step.
5. Verify `./out/prd-*.docx` is created and opens cleanly.
6. Verify `/interview cancel` mid-flow restores normal mode.
7. Verify normal Word-PA still works after an interview ends.

No automated tests in this PR — the project doesn't yet have a test runner wired up.

## Decision-log entry (to write after the PR lands)

```
## Interview agent
Added a new orchestrator mode (not a sub-agent) for structured doc interviews.
Driven by per-type schemas and a swapped system prompt. Graduation = the
model calls `create_document` successfully. Picked a mode over a sub-agent
because sub-agents return summaries — they can't hold a multi-turn dialogue
with the user.
```
