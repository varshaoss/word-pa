# plan-demo-polish — final week before recording

## Context

Recorded walkthrough demo. Two headline stories: (1) interview mode → `.docx` with a mermaid diagram, (2) research via local files + web with citations. Internet is reliable. Recording bar means visual polish on the `.docx` jumps in priority.

**Decision:** lock the feature set, polish what works. P1 docs sub-agent, eval harness, panel-review polish, memory storyline, and offline fallbacks are all out of scope.

## Approach

Three streams over five days: reliability → styling → rehearsal.

### Stream A — reliability fixes (Day 1)

Note: while reading code, two items from the original plan turned out to already be done:
- Mermaid renderer **already retries** transient failures (250ms + 750ms backoffs in `src/mcp-servers/docs/mermaidRenderer.ts:40`).
- `maybeCompact` **already catches** the empty-summary throw and surfaces "compaction skipped" — not a crash bug, just less elegant than retrying. Deferred.
- Compaction threshold is **already env-overridable** (`COMPACTION_THRESHOLD_TOKENS` at `src/orchestrator/orchestratorAgent.ts:36`).

Remaining demo-blocking fixes:

1. **MCP startup timeout** — `src/index.ts:33`. Wrap `spawnMcpClient` in `Promise.race` with a 10s timeout. Print actionable error and `process.exit(1)` on miss.
2. **Drop hardcoded model fallbacks** — `src/orchestrator/orchestratorAgent.ts:44-46` and `src/subagents/panel/panelAgent.ts:109`. Replace `|| "gpt-5.4-mini"` with required-env reads. Validate at startup in `src/index.ts` so the failure surfaces at boot, not on first sub-agent call.
3. **Output path visibility on Windows** — `src/mcp-servers/docs/server.ts:381-388`. Add a `process.stderr.write("[docs] wrote " + absPath)` line at write-time, and reformat the LLM-facing text using `file:///${absPath.replace(/\\/g, '/')}` so backslashes don't garble.

### Stream B — visual polish, Option 1 from `initial-spec/formatting.md` (Day 2)

Justification for Option 1: `formatting.md` claims it fixes "80% of the problem with a day of work" with zero LLM-facing surface change. Themes (Option 2) and templates (Option 3) need prompt tuning and rehearsal across variants — wrong risk profile for week-of-demo.

**New file `src/mcp-servers/docs/styles.ts`** exports `DOC_STYLES`, `DOC_NUMBERING`, `TABLE_BORDERS`, `TABLE_HEADER_SHADING`. Uses `docx` lib's existing `IStylesOptions` — no new deps.

Hard-coded Office "modern report" defaults:

| Element | Setting |
|---|---|
| Body | Aptos → Calibri fallback, 11pt, line spacing 276 (~1.15), 8pt after |
| Heading font | Aptos Display → Calibri, accent `#2F5496` |
| H1 | 28pt bold, 24pt before / 6pt after |
| H2 | 18pt bold, color `2F5496`, 12pt / 4pt |
| H3 | 13pt bold, color `1F3864`, 8pt / 2pt |
| Caption | named style — italic 9pt centered, color `595959` |
| Tables | 0.5pt borders all edges, header shading `D9E2F3`, header bold |
| Lists | proper `numbering` reference for ordered (replaces `${idx+1}.` string hack) |
| Page margin | 1 inch, explicit |

**Edits in `src/mcp-servers/docs/server.ts`:**
- `:361-363` — pass `styles` + `numbering` + explicit page margins to `new Document(...)`.
- `:212-220` — split ordered/unordered list rendering; ordered uses `numbering: { reference: "ordered-default", level: 0 }`; drop the `${idx+1}.` concat.
- `:222-231` — thread `borders` into `Table`, `shading` into header `TableCell`s, bold header runs.
- `:254-258` and `:282-286` — replace ad-hoc italic caption `TextRun`s with the named "Caption" paragraph style.

Token impact: zero. The schema visible to the LLM is unchanged.

### Stream C — rehearsal (Days 3–5)

- **Day 3 — interview story.** 6–8 dry runs. Tune the interview seed mermaid example to ≤8 nodes, ≤10 edges, no subgraphs, no `<br/>`. Pick a topic the user knows cold for natural reactions on camera.
- **Day 4 — research story.** Curate `roots/` (~6–10 files, single coherent topic, mix `.md` + `.docx`). Run 6–8 times. Verify citations land in output.
- **Day 5 — buffer.** Both stories back-to-back. **No new code.**

## Pre-recording checklist

- Word 2024+ on recording machine (else Aptos silently falls back to Calibri — fine, but confirm).
- `COMPACTION_THRESHOLD_TOKENS=999999` in the recording shell.
- Warm each story once 30 min before recording (files-MCP index; Azure prompt cache TTL is too short to matter).
- If recording shows the output folder, move `<doc>.diagrams.json` sidecars to a hidden cache or rename — cosmetic clutter only if visible.
- Have a fallback Azure deployment configured in env in case of regional capacity wobble.

## Critical files

- `src/mcp-servers/docs/styles.ts` (**new**)
- `src/mcp-servers/docs/server.ts` (edit — styling wiring + path echo)
- `src/index.ts` (edit — spawn timeout, env validation)
- `src/orchestrator/orchestratorAgent.ts`, `src/subagents/panel/panelAgent.ts` (edit — drop hardcoded model fallback)

## Reuse / patterns

- `Promise.allSettled` graceful-degrade pattern at `server.ts:185`.
- Env-validation block at `src/index.ts:13-18` — extend in place.
- `docx` lib's `IStylesOptions` already in scope via `server.ts` imports.

## Verification

Manual smoke after each stream — no automated tests (eval harness deferred):

1. **Reliability.** Bad `AZURE_OPENAI_DEPLOYMENT` → immediate clear error, not a hang. Missing `AZURE_OPENAI_MODEL` → boot-time refusal, not first-tool-call surprise.
2. **Styling.** Generate one fixture doc covering every section type (H1/H2/H3, paragraph, ordered + unordered list, table, mermaid + caption). Open in Word; check accent color, paragraph spacing, header-row shading, ordered list numbers from Word's numbering not strings.
3. **Stories.** One full take of each. If a story needs >2 retries, treat the seed prompt as the bug, not the recording.
