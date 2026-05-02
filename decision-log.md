# Decision Log

Condensed record of significant architectural changes and decisions. Newest entries on top. Each entry: what changed, why, and any follow-ups or trade-offs accepted.

## Format

```
## YYYY-MM-DD — Short title
**What:** one or two sentences on the change.
**Why:** the motivation / constraint / alternative rejected.
**Follow-ups:** optional — open questions, deferred work, things to revisit.
```

---

## Multi-persona review panel (`delegate_to_panel`)

**What:** New sub-agent under `src/subagents/panel/` that runs five personas — Devil's Advocate, Supportive Editor, Domain Expert, Confused Reader, Pedantic Grammarian — sequentially over a `.docx` and returns a structured `PanelReport`. Each persona is a separate `.md` system prompt under `src/subagents/panel/personas/` (numerically prefixed to encode speaking order; persona name extracted from the first `**bold**` token of the prompt). `panelAgent.ts` loads the doc once via `docxToMarkdown`, then for each persona builds a user message containing the original task, the doc, and a digest of all prior panelists' takes (persona name, take, severity-tagged critiques, who they engaged with), calls Azure OpenAI with `response_format: json_object`, validates the turn against `panelTurnSchema` in `src/core/types.ts`, and accumulates cost via `usageToCents`. Wired through `delegate_to_panel` in `src/orchestrator/delegates.ts`; the orchestrator prompt was updated with a one-paragraph hint about when to reach for it (user signals "panel" / "multiple perspectives" / "argue about this") and the ~5× cost over `delegate_to_validator`. Hard cost cap of 30¢ per panel run as a runaway-prevention measure.

**Why:** The validator gives a single critic's verdict; useful, but a single voice can't surface the kind of disagreements that come from people defending different *values* (technical accuracy vs. accessibility vs. authorial intent vs. sentence-level precision). The panel is structurally a multi-validator pattern, but the load-bearing design choice is in the persona prompts: each defends a distinct value and is told to push back against prior panelists rather than paper over disagreement, otherwise five voices collapse into one polite consensus and the feature is pointless. Sequential turns with shared transcript (vs. true concurrent group-chat) was deliberate — it produces emergent disagreement chains via context exposure without needing a moderator or worrying about interleaved-stream UX. Structured JSON output (vs. free-form prose) makes the panel comparable to the validator under the new eval harness — `panel-revised vs validator-revised` becomes a measurable claim. Wiring it as a delegate (not a slash command) keeps the orchestrator in charge of when it fires, so the model can decide based on user intent rather than forcing the user to learn another command.

**Follow-ups:**

- Per-turn streaming for live-demo feel — currently the panel returns one batched result, so the user waits ~15-30s and then sees all five turns at once. Streaming each turn as it lands (label + colour per persona) is the obvious next polish; would need an event channel from delegates back to the orchestrator's render layer.
- Eval-driven persona tuning: once we run `delegate_to_panel` followed by a revise pass, then compare panel-revised vs validator-revised through `npm run eval`, the verdicts will tell us whether the panel actually adds value. If it doesn't, that's a prompt-engineering problem (personas collapsing into the same voice) and the eval is exactly what'll surface it.
- Synthesizer / moderator persona that reads all five turns and produces a single "consensus + key disagreements + actionable critique list." Defer until we know the panel adds value at all — adding a sixth voice to mediate failures of the other five is premature.
- Persona prompts repeat scaffolding (engagement rules, output format) — if iteration becomes painful, factor a shared template + per-persona role section. Today the duplication is fine because each prompt is short and the differences are load-bearing.
- Consider switching the panel model to a cheaper tier (`gpt-5.4-nano`) to bring per-run cost from ~3¢ to ~0.5¢, and reserve the bigger model for the eval judge; the panel benefits more from many rounds of cheap argument than one round of expensive argument.

---

## Eval harness: blinded LLM-as-judge pairwise comparison

**What:** Added `src/eval/judge-prompt.md` (judge persona + 4-dimension rubric — clarity / accuracy / completeness / structure — and strict JSON output spec including a `"tie"` option) and `src/eval/runEval.ts` (CLI: takes two `.docx` paths plus optional `--task` context, renders both via `docxToMarkdown`, randomises which doc is labelled A vs B before sending to the judge, validates the response with Zod, un-blinds, and appends a JSONL record to `eval/results.jsonl` with timestamp, model, paths, blind mapping, scores, winner, reasoning, and cost in cents). Reuses `usageToCents` from `src/core/pricing.ts`. New npm script: `npm run eval -- <a.docx> <b.docx> [--task "..."]`. Judge model defaults to `AZURE_OPENAI_EVAL_MODEL → AZURE_OPENAI_MODEL → gpt-5.4-mini`. Smoke tested: invocation with no args prints usage and exits cleanly.

**Why:** With the validator critic loop and a planned multi-persona panel, "did the agent actually improve the doc?" was a question we couldn't answer except by eyeballing. Without an evaluator, prompt changes to the validator (or new sub-agents) get justified by vibes, and any future "panel beats single critic" claim is unfalsifiable. LLM-as-judge with blinded pairwise comparison is the smallest credible measurement: judges are noisy individually but produce stable signal when run over a batch, and blinding eliminates the obvious order-bias / "newer-must-be-better" failure mode. Picked pairwise over absolute scoring because pairs are cheaper, more reliable (humans and LLMs both rate comparisons more consistently than they rate absolutes), and map directly to the question we actually want answered ("did this revision help?"). Strict Zod validation on the judge output means schema drift surfaces as a parse error, not as silently-wrong stats. Logging every run to JSONL (rather than a SQLite table or a CSV) keeps the artifact append-only and grep-friendly while staying trivially upgradable later.

**Follow-ups:**

- Run the same A vs B pair multiple times with the assignment re-randomised — if the judge flips its verdict based on which doc is labelled A, that's position bias and we need to either average over both orderings or switch judge model. Add a `--repeat N` flag once we feel the bias.
- Aggregate over `eval/results.jsonl` — a tiny `summarise` script that prints win-rate, mean score deltas, and tie-rate. Trivial once we have ~10 rows.
- Compare validator-revised vs unrevised on the same starting doc to quantify the validator's actual lift; same harness will compare panel-revised vs validator-revised once the panel ships.
- The judge sees only the markdown round-trip, not the live `.docx`. Anything `docxToMarkdown` drops (custom styles, comments, images other than diagrams) is invisible to the judge. Acceptable for now — the judge's job is content quality, not formatting fidelity — but worth remembering when interpreting scores on doc pairs that differ mainly in visual polish.
- Consider switching the judge model to a different family than the writer (e.g. writer on `gpt-5.4-mini`, judge on `gpt-5.4`) to reduce shared-bias risk where both share the same blind spots.

---

##  Mermaid embed reverted to PNG-only; SVG path abandoned for Word compatibility

**What:** `RenderedMermaid` is back to `{ png, width, height }` — `svg` field removed. `renderViaMermaidInk` does a single PNG fetch from mermaid.ink (no parallel SVG fetch). The `withWordSafeDefaults` / `WORD_SAFE_INIT` helpers are deleted. `sectionsToChildren` in `src/mcp-servers/docs/server.ts` builds `ImageRun({ type: "png", data: png, transformation, altText })` — no `fallback`, no SVG. The retry layer, `Promise.allSettled` per-diagram fallback, sidecar source preservation, alt-text wiring, `list_diagrams` MCP tool, and code-block fallback for failed renders are all unchanged.

**Why:** The SVG embed produced diagrams with empty boxes in Word — every node label invisible. Investigation: Mermaid v9+ renders node labels as HTML inside `<foreignObject>` SVG elements, and Word's SVG renderer ignores `<foreignObject>` outright. mermaid.ink's `flowchart.htmlLabels:false` directive (which I tried before reverting) does add `<text>` elements but leaves them as empty `<tspan class="text-outer-tspan"/>` stubs while the real labels remain in `<foreignObject>` — confirmed by inspecting the rendered SVG content directly. Whatever Mermaid version mermaid.ink runs doesn't honor that config the way the docs claim, and the structural problem (Word ignoring foreignObject) remains regardless. PNG sidesteps the entire issue: mermaid.ink rasterizes the diagram server-side via headless Chromium, so labels are baked into pixels and Word displays the rendered output regardless of which SVG features it does or doesn't support. Trade-off accepted: lose vector scaling (PNG pixelates on zoom), lose searchable label text in Word's Find, lose theme-time CSS recoloring. Keep: source preservation in sidecar (the *real* round-trippability — agent can `list_diagrams` → modify source → regenerate), alt text for screen readers, retry/fallback resilience. The architectural pattern from the previous SVG entry — "keep the most editable representation as long as possible" — still holds end-to-end because the source lives in the sidecar; only the in-doc render is now raster.

**Follow-ups:**

- A local renderer (`MERMAID_RENDERER=mmdc` via `@mermaid-js/mermaid-cli`) could emit Word-compatible SVG if its `htmlLabels:false` honoring is correct (different Mermaid version than mermaid.ink runs). Defer until offline / privacy is the blocker, since the PNG path is now solid.
- Post-processing to lift foreignObject content into `<text>` elements is feasible but fragile — Mermaid's foreignObject content is HTML with inline styles, and converting it to SVG-native text means picking sizing/positioning from CSS. Not worth it for the upskilling project.
- If we ever want vector for non-Word consumers (web preview, print), bring SVG back as a *parallel* output that Word doesn't see — store it next to the PNG in the sidecar or a sibling file. The current API is single-output for simplicity.
- The IHDR-offset PNG dimension reader stays in place; it's the only piece that needed PNG specifically and it's the one piece that survived the SVG round-trip cleanly.

---

## Mermaid renderer prepends `htmlLabels:false` init for Word-compatible SVG

**What:** `renderViaMermaidInk` in `src/mcp-servers/docs/mermaidRenderer.ts` now prepends `%%{init: {"flowchart": {"htmlLabels": false}}}%%\n` to the source before encoding (helper `withWordSafeDefaults`). If the source already starts with its own `%%{init` directive, the helper passes it through unchanged. End-to-end smoke test on a 9-node flowchart: SVG goes from 0 `<text>` elements + 5 `<foreignObject>` elements (label-less in Word) to 9 `<text>` + 8 `<foreignObject>` (every node label now in a Word-renderable element).

**Why:** Generated docs opened in Word with the diagram's box structure intact but every node label missing — visually, empty boxes connected by arrows. Mermaid v9+ defaults to rendering node labels as HTML inside `<foreignObject>` SVG elements, which Word's SVG renderer ignores. Word can render plain `<text>` elements, so flipping Mermaid's `htmlLabels: false` flag forces the cross-renderer-compatible representation. Putting the directive in the renderer rather than asking the agent (or the user) to know about it keeps the abstraction intact: callers describe a Mermaid diagram, the renderer produces Word-compatible bytes, the embed Just Works. The init directive is a Mermaid-native mechanism (not a mermaid.ink URL parameter) so it'll keep working if we ever swap to a local renderer like `mmdc`. Trade-off accepted: HTML labels would have allowed inline markdown formatting in node labels (bold, italics inside the label text) — losing that for label *visibility* is an obvious win for a Word-targeted use case.

**Follow-ups:**

- Some `<foreignObject>` elements remain in the SVG (likely edge labels and decorations) — those still won't render in Word. Defer until a real diagram needs styled edge labels in Word; the fix would be a more aggressive init config or a post-processing step that rewrites residual `<foreignObject>` to `<text>`.
- If we ever want HTML labels back for a non-Word renderer (e.g. an HTML preview pane), gate the init injection on a `WORD_SAFE_MERMAID=1` env var or a per-call flag. Today we always-on it because every consumer is a docx embed.
- The init directive lives client-side. If mermaid.ink ever exposes a `?config=` URL parameter for the same purpose, consider switching — keeps the user-supplied source byte-identical to what's stored in the sidecar, which makes round-tripping cleaner.
- Document the gotcha in a code comment in `server.ts`'s mermaid section description so future contributors don't strip the init thinking it's redundant.

---

## 2026-05-02 — Mermaid SVG must be passed to docx as a Buffer, not a string

**What:** `RenderedMermaid.svg` in `src/mcp-servers/docs/mermaidRenderer.ts` is now `Buffer` (was `string`). `renderViaMermaidInk` no longer calls `.toString("utf8")` on the SVG buffer — it returns the raw bytes from `fetch`. No consumer change required: `ImageRun({ type: "svg", data })` already accepted `Buffer | string | Uint8Array | ArrayBuffer`, so `src/mcp-servers/docs/server.ts` works unchanged.

**Why:** `create_document` was throwing "The string contains invalid characters" from inside the docx → JSZip pack step on every doc that contained a mermaid section. The error message was JSZip's signature for "I was handed a string but I'm trying to byte-encode it as Latin-1 and it has codepoints > 0xFF." mermaid.ink's SVG output regularly contains non-ASCII characters (em-dashes, smart quotes, Unicode arrows, fancy bullets) even when the Mermaid source is plain ASCII — the renderer styles the output with them. Decoding the SVG bytes to a JS string and then handing that string to docx round-tripped UTF-8 → JS string → Latin-1, and the Latin-1 step is where it died. Buffer skips the round-trip: docx writes the bytes straight into the zip with no re-encoding. Smoke-tested end-to-end: render the agent's exact failing flowchart → SVG/PNG bundle → `Packer.toBuffer(...)` produced a 32 KB .docx with no errors.

**Follow-ups:**

- The retry + graceful-fallback layer added an hour earlier was masking this as "renderer flaky" — the agent's `[diagram failed to render]` fallback was triggering for the wrong reason. Worth re-examining the user-facing message phrasing now: it currently leaks the JSZip error verbatim, which isn't actionable for an end user. Consider mapping known internal errors to friendlier surface text.
- This is a class of bug — "any string handed to docx may get Latin-1-encoded by JSZip" — that could bite the table, paragraph, and run paths too if those ever get fed UTF-8 content directly. Today they go through `TextRun(text)` which docx encodes correctly itself; only the binary `data` fields on image/SVG runs hit this. Add a code comment in those paths if a future contributor is tempted to "convert the buffer to a string for clarity."
- Type `svg: Buffer` is Node-specific. If we ever target a runtime where Buffer isn't available (browser, Cloudflare Workers), switch to `Uint8Array` — docx accepts both, and Buffer is a Uint8Array subclass so callers wouldn't need to change.

---

## 2026-05-02 — Mermaid renderer: retry transient failures + graceful per-diagram fallback

**What:** Two changes in the docs MCP. (1) `fetchAsBuffer` in `src/mcp-servers/docs/mermaidRenderer.ts` now retries on transient upstream errors — 3 attempts total, 250ms / 750ms backoff, retryable on HTTP 429, 5xx, and network-level fetch rejections; 4xx (real parse failures) fail fast. The verbose stderr log added earlier still fires on terminal failure. (2) `sectionsToChildren` in `src/mcp-servers/docs/server.ts` switched from `Promise.all` to `Promise.allSettled` over the per-diagram render promises, with a new `RenderOutcome` discriminated union (`{ ok: true, render } | { ok: false, error }`). On per-diagram render failure the section now embeds the Mermaid source as a Consolas monospace code block prefaced with an italic `[diagram failed to render: <reason> — source below]` note (truncated at 120 chars). Caption still renders if provided. Sidecar still gets written with the source so the agent can retry on the next turn.

**Why:** A single mermaid.ink 503 was sinking entire `create_document` calls — observed mid-session: agent tried three diagram variants, all failed against a flaky upstream, doc shipped diagram-less with no recoverable artifact. Source itself was perfectly valid; only the network was bad. Retry handles the bursty failure mode (mermaid.ink has minutes-long blips behind nginx). Fallback handles the harder case where retries are exhausted: instead of "feature absent" we get "feature degraded" — the diagram is still represented in the doc, in a form (the source) that the user can paste into mermaid.live or fix and rerun. Same UX-resilience principle real Word would apply: a content block must always degrade to *some* visible content, never an empty hole. Picked `Promise.allSettled` over `Promise.all` because per-diagram independence lets one bad diagram fail without dragging down the others — important when a doc has multiple diagrams. Picked the inline code-block fallback over an SVG-of-the-error or a placeholder image because the source is the most useful artifact: copy-pastable, debuggable in mermaid.live, identical to what the agent originally tried. 4xx not retried because parse failures are deterministic; retrying them just wastes budget.

**Follow-ups:**

- Promote retry to a small shared helper in `core/` once a second sub-agent needs it (web sub-agent's Tavily calls would be the next candidate).
- Honor `Retry-After` headers on 429 — currently flat 250/750ms regardless of what the server suggests.
- Track a "fallback rate" metric — if fallback ever fires for >~5% of renders, that's the signal to stand up a local renderer (`MERMAID_RENDERER=mmdc`).
- The fallback's italic note tells the user but the agent only sees `create_document`'s text result, which doesn't enumerate per-diagram fallbacks. Returning a structured note like "2 diagrams rendered, 1 fell back to source" would let the agent retry on the next turn.
- Don't yet retry mid-render if only PNG fails but SVG succeeded — both halves are fetched independently and one transient 503 currently fails the whole render even though the other half might be fine. Defer until it shows up as a real problem.

---

## Per-mode model routing for interview mode

**What:** Added `AZURE_OPENAI_INTERVIEW_MODEL` env var, read in `src/orchestrator/orchestratorAgent.ts` next to the existing `AZURE_OPENAI_MODEL` and `AZURE_OPENAI_COMPACTION_MODEL`, and falling back to the default. Each REPL turn now picks `turnModel = interview ? interviewModel : modelName` before calling `runOrchestratorTurn`, so an active interview runs on a different deployment than normal Word-PA without any other code paths changing. Startup log surfaces all three configured models when they differ from the default; the "entering interview mode" log line now prints which model the interview will use. `.env.example` updated with a comment block.

**Why:** Mirrors the per-sub-agent routing pattern already used for the validator and web sub-agents (`AZURE_OPENAI_VALIDATOR_MODEL`, `AZURE_OPENAI_WEB_MODEL`) and matches how Claude Code itself routes — a primary model with overrides per sub-agent / mode, no per-prompt classifier. Picked option A (static per-mode) over option B (a tiny router LLM that classifies each user turn) because (a) the routing-classifier latency typically eats the savings outside of high-volume production, (b) the criteria-design problem ("what counts as complex?") is the actual hard part and not where this project's learning value lives, and (c) Anthropic's own product takes the same shape, so it's the pattern most worth knowing. Plumbed through a per-turn variable rather than mutating `modelName` because keeping the default name stable makes the conditional easy to read and keeps cost-attribution simple if/when stats grow a per-mode breakdown.

**Follow-ups:**

- Per-mode cost tracking — `stats.costCents` is currently a single counter; splitting it into `default` / `interview` buckets would let us see whether the interview model is actually cheaper in practice.
- Same shape for any future modes (`/critique`, `/draft`, etc.) — the routing pattern is `mode → env var`, drop-in.
- A `--model <name>` flag on `/interview <type>` for ad-hoc overrides during testing without restarting the REPL.
- If we ever add real per-prompt routing (option B), the cheap classifier should itself live behind an env var (`AZURE_OPENAI_ROUTER_MODEL`) so we don't accidentally pay capable-tier prices on every turn.

---

## Edit existing docs via read-modify-rewrite (prompt-only)

**What:** Added a paragraph to `src/orchestrator/prompt.md` describing how to edit an existing `.docx`: load with `read_document` (or `list_sections` + `get_section` for large docs; `list_diagrams` for embedded Mermaid sources), rebuild the full ordered section list with edits applied, and call `create_document` with the same path to overwrite. The paragraph also enumerates what the markdown round-trip drops (non-diagram images, tracked changes, comments, custom styles, headers/footers, ordered-vs-unordered list distinction) and tells the model to warn before overwriting if the user may have formatting at risk. No code changes — `read_document`, `list_sections`, `get_section`, `list_diagrams`, and `create_document` (which already overwrites) were sufficient.

**Why:** The first line of the orchestrator prompt has long claimed Word-PA "creates and edits" documents, but there was no edit affordance — every "edit" required the model to invent the workflow from tool descriptions, and the failure mode (forgetting to recover diagram sources from the sidecar) was easy to hit. Closing the gap in the prompt rather than adding surgical edit tools (`update_section`, `insert_section`, etc.) trades fidelity for cost: targeted edits would need OOXML parsing or a new dependency (the `docx` lib is write-only) and ~1–2 days of work, while this delivers ~80% of the user-visible benefit in one paragraph. The known formatting losses are acceptable for now because docs in this project are model-authored and don't carry tracked changes/comments; if a real edit-fidelity pain point appears, that's the trigger to layer on Path 2 (surgical tools).

**Follow-ups:**

- Watch for the round-trip dropping something the user cared about (most likely: ordered list numbering, since `htmlToMarkdown` collapses both `<ul>` and `<ol>` to `- ` bullets). If it bites, fix the markdown converter before adding new tools.
- Consider adding a `save_as` path argument convention so edits can branch off without overwriting (e.g., `proposal.docx` → `proposal.v2.docx`).
- If/when surgical edits become worth it, the natural shape is `update_section(path, heading, sections)` / `insert_section(path, afterHeading, sections)` / `delete_section(path, heading)` in `src/mcp-servers/docs/server.ts`, backed by a real OOXML parser.

---

## Critic loop in interview mode (write → validate → revise once)

**What:** Prompt-only change to `src/orchestrator/interview/prompt.md`. After a successful `create_document` at the end of an interview, the agent is now instructed to call `delegate_to_validator` once with the same path and a one-sentence `originalTask`, then act on the verdict: on `pass` say one sentence and stop; on `revise` with at least one `severity: "major"` critique, call `create_document` exactly once more with the same path and updated sections that address each major entry; on `revise` with only minor critiques, surface them but do not auto-revise. The "What you are not" section was updated to drop the (now-stale) line saying the interviewer is not a validator. No code changes — the validator sub-agent and `delegate_to_validator` tool already existed; only the behavior contract changed.

**Why:** The plumbing for self-validation was complete (validator sub-agent, delegate function, tool description hinting at self-check use) but the orchestrator's prompt never told the model to call the validator post-write, much less to feed the critique back into a second `create_document`. So in practice docs were written and shipped without a quality gate. Closing the loop in the prompt rather than in code keeps the principle from the previous interview-mode entry — prompt failures should be fixed in the prompt — and avoids new state machinery in `orchestratorAgent.ts`. The "at most once" cap is the load-bearing constraint: without it, a stubborn validator could trigger an unbounded revise chain and burn budget. The major-only revise rule trades thoroughness for latency: a typical revise round adds ~25–45s and ~10¢, so reserving it for material issues keeps the happy-path cost reasonable. Scoped to interview mode (not the main `src/orchestrator/prompt.md`) so the blast radius is small while we observe behavior; promotion to the main prompt is a future call.

**Follow-ups:**

- Promote the loop to `src/orchestrator/prompt.md` once we trust it in interview mode for a handful of real runs.
- Stream the saved-path message to the user *before* the validator runs ("saved to X — checking it now…") so they can open the doc while validation happens; cuts perceived latency a lot, real latency unchanged.
- Consider a hard code-side cap on `create_document` calls per turn as defense-in-depth against runaway loops if a future prompt edit weakens the "at most once" rule.
- Add an opt-out flag (`/interview prd --no-critique`) for fast iteration when polish doesn't matter.

---

## Mermaid source preserved in sidecar + alt text on embedded images

**What:** `mermaidSchema` in `src/mcp-servers/docs/server.ts` gains an optional `alt` field (short human description, NOT the Mermaid source) which is wired through to `ImageRun`'s `altText: { name, description }`. New types `DiagramRecord` / `DiagramSidecar` and helpers `buildDiagramRecords` / `diagramSidecarPath`. After every successful `create_document` that contains at least one mermaid section, the server writes `<absDocPath>.diagrams.json` carrying `{ docPath, generatedAt, diagrams: [{ id, source, alt?, caption?, widthPx? }] }` (ids are sequential `diagram-0`, `diagram-1`, … among mermaid sections). New MCP tool `list_diagrams({ path })` reads the sidecar back as JSON; missing-sidecar surfaces as `isError: true`.

**Why:** Without source preservation, a generated diagram is a one-way door — to edit any single diagram the user has to regenerate the entire doc from scratch via the orchestrator. With the sidecar in place, the agent can `list_diagrams(path)` → modify one `source` entry → call `create_document` again with the updated sections list. Same architectural pattern Claude Artifacts uses (source is the truth, render is the view) and same pattern Word's native charts use (chart data preserved on the embed). Picked a sidecar JSON file over a real OOXML `customXmlPart` because (a) `docx` exposes no API for custom XML parts, so the alternative was post-write zip-manipulation with a new dependency for a learning-project artifact; (b) the public surface — `list_diagrams` reads source records — is identical to what a customXmlPart-backed implementation would expose, so swapping later is a single-file change. Picked a separate `alt` field over reusing `caption` because alt text is read aloud by screen readers and should be a *description* of the diagram ("Flowchart showing request flow…"), while caption is a visible label beneath it ("Figure 1") — different semantics, both useful. Stuffing the Mermaid source itself into alt text was rejected as bad accessibility (screen readers would dictate Mermaid syntax) and bad data hygiene (alt text in Word can be silently truncated).

**Follow-ups:**

- **In-place diagram replacement.** Today's "edit one diagram" workflow regenerates the whole .docx. A `replace_diagram(path, id, newSource)` tool that surgically swaps the embedded image inside the existing zip would close this gap — requires a zip-manipulation dependency (`jszip` or `node:fflate` style) and OOXML relationship-id editing.
- **Real `customXmlPart`** as the storage backend, replacing the sidecar. Same `list_diagrams` API; the file just becomes a part inside the .docx zip rather than a sibling on disk.
- **Stable ids by source hash** instead of sequential. Sequential ids drift if the sections list is reordered; hashing `source` is stable across reorders but collides on identical diagrams in the same doc. Defer until a real reorder/edit workflow forces the choice.
- **Sidecar GC.** Re-creating a doc with no diagrams currently leaves a stale sidecar from a previous run on disk. Cheap fix when it shows up: delete the sidecar in the no-diagrams branch.

---

## Mermaid embed switched from PNG-only to SVG primary + PNG fallback

**What:** `renderMermaid` (in `src/mcp-servers/docs/mermaidRenderer.ts`) now fetches both `https://mermaid.ink/svg/<encoded>` and `https://mermaid.ink/img/<encoded>?type=png` in parallel and returns `{ svg, png, width, height }` (`RenderedMermaid` type). Dimensions still come from the PNG's IHDR chunk; `pngDimensions` is now an internal helper, no longer exported. `sectionsToChildren` in `src/mcp-servers/docs/server.ts` builds `ImageRun({ type: "svg", data: svg, fallback: { type: "png", data: png }, transformation })` — the SVG is the primary representation that newer Word readers display, the PNG is required by the docx schema as a fallback for older readers. Renamed `pngByIndex` → `renderedByIndex` since it now holds full bundles, not just PNG buffers.

**Why:** PNG-only embed was a one-way door — the diagram baked into pixels, lost the source intent, blurred on zoom, couldn't be searched/translated/themed/screen-read. SVG keeps the diagram as text-with-shapes: vector at any zoom, real text inside (so Word's Find works on diagram labels and screen readers can read them), themeable via CSS. This is the same shape modern AI products use (Claude Artifacts, GitHub's Mermaid rendering, ChatGPT inline render) — keep the most editable representation as long as possible. The PNG fallback is non-optional in `docx`'s SVG embed type — accepted the doubled network round-trip per diagram (still parallel via `Promise.all`) rather than installing a local PNG converter (sharp / canvas) for a fallback that's purely defensive.

**Follow-ups:**

- **Source preservation as `customXmlPart`** — the natural next step: stash the original Mermaid source on the doc so a future "edit the second diagram" command can re-render without rebuilding everything. Not done in this change to keep it focused.
- **Local renderer (`MERMAID_RENDERER=mmdc`)** — the bundle-shape (`{ svg, png, width, height }`) is unchanged so a local renderer drop-in is still a one-file change.
- **Long-source URL limit** — mermaid.ink is bounded by URL length (~8KB encoded). Very large diagrams will fail with a 414. Defer until it shows up; the right fix at that point is the local renderer anyway.
- **Theme pass-through** — mermaid.ink supports `?theme=dark` etc. Wire through the section schema once a real use case asks for it.

---

## Mermaid diagrams in generated .docx files

**What:** New `mermaid` section type on the docs MCP server (`src/mcp-servers/docs/server.ts`), backed by `src/mcp-servers/docs/mermaidRenderer.ts`. The schema accepts `{ source, caption?, widthPx? }`; `sectionsToChildren` now async, kicks off all mermaid renders up front via `Promise.all`, then walks sections sequentially and embeds each PNG via `docx`'s `ImageRun`. Natural PNG dimensions are read from the IHDR chunk (offset 16–23) so the embed preserves aspect ratio when scaled to `widthPx` (default 600). Captions render as a follow-up italic paragraph. Renderer goes through mermaid.ink (HTTPS GET on a base64url-encoded source); render failures bubble up as `errorResult(...)` so the model can recover. Renderer choice is gated by `MERMAID_RENDERER` env (default `mermaid.ink`) so a future local-render branch (mmdc / Kroki self-host) is one file to add.

**Why:** Docs were text-only — useful for prose, weak for explaining architecture, flows, or relationships where a diagram is worth more than a paragraph. Mermaid is the obvious fit: the LLM already writes Mermaid fluently, `docx` already supports `ImageRun`, so the missing piece was just rendering. Picked mermaid.ink over `@mermaid-js/mermaid-cli` for v1 because mmdc pulls Chromium via Puppeteer (~200 MB, flaky on Windows) and the user is on Windows + Bun — getting to a working demo today beats a 30-minute Puppeteer fight. Tradeoff accepted: diagram source leaves the machine, fine for upskilling / public content, called out in the env-var description for when it isn't. Kept diagrams inside the docs MCP rather than carving out a separate `diagrams` server — one round-trip per `create_document`, single discriminated union, easy to extract later if a use case ever needs diagrams outside a doc. `Promise.all` upfront fail-fast pattern instead of awaiting per-section because (a) it's the cleanest way to avoid unhandled-rejection warnings on multi-diagram failure and (b) the network round-trips parallelize. See `plans/plan-diagrams.md`.

**Follow-ups:**

- Local renderer branch (`MERMAID_RENDERER=mmdc`) for offline / NDA content. Drop-in behind the existing function.
- Generic `image` section type for user-supplied PNGs / URLs and (eventually) AI-generated images. Same `ImageRun` plumbing.
- Caching rendered PNGs by `sha256(source)` — only worth it if the same diagram gets re-rendered across regenerations of the same doc.
- Pass-through Mermaid theme/background config (`?theme=dark` etc.) when the model asks for it.
- Round-tripping diagrams through `read_document` is unsupported — mammoth drops images. Acceptable for now since reads are mostly for prose review.

---

## Interview mode (orchestrator-level)

**What:** New `src/orchestrator/interview/` module with a per-doc-type schema registry (PRD only in v1), an interviewer system prompt template, and graduation detection. New REPL slash commands: `/interview` (list types), `/interview <type>` (enter mode), `/interview cancel` (exit without writing). On enter, `messageHistory[0]` is swapped to a schema-rendered interviewer prompt and a synthetic "Begin the interview." user message is appended so the model produces the first question on the next turn. Each turn snapshots `messageHistory.length` before running and, after running, scans the appended messages for a successful `create_document` tool result; if found, the original system prompt is restored and interview state is cleared.

**Why:** Interviewing the user multi-turn is a dialogue with the human, not a closed sub-agent loop, so the natural home is the orchestrator's REPL — not a new sub-agent (which return summaries and can't speak to the user mid-execution). Schemas anchor the model to a checklist (audience, problem, metrics, scope, risks for PRD) so it doesn't graduate too early or ramble forever. The graduation tool is the existing `create_document` MCP tool — no new MCP work, no new sub-agents, no `core/` changes. Confirmation ("ship it?") is prompt-driven rather than a code-side gate, on the principle that prompt failures should be fixed in the prompt.

**Follow-ups:**

- Add more schema types: post-mortem, design-doc, weekly-review. Same shape; ~30 lines per type.
- Wire the validator sub-agent in post-graduation as an optional critic loop (write → validate → revise once if `verdict === "revise"`).
- Resume an abandoned interview from the conversation transcript (currently a `/interview cancel` is terminal).
- Decide whether interview mode should restrict the available tool surface (currently keeps all delegates; the prompt asks the model to use them sparingly).

---

## 2026-05-01 — Orchestrator context compaction

**What:** New `src/core/compaction.ts` (`shouldCompact`, `compactHistory`) plus `src/core/compaction.prompt.md`. Wired into `src/orchestrator/orchestratorAgent.ts`: after each successful turn, if the last observed `usage.promptTokens` ≥ `COMPACTION_THRESHOLD_TOKENS` (default 90 000) and there are at least `COMPACTION_KEEP_LAST_TURNS + 2` user turns in history, the slice between the system prompt and the last K turns is summarized by a (possibly cheaper) model and replaced with a single `user` message tagged "Prior conversation summary". The summarization cost is rolled into session `stats.costCents`. Compaction failure logs a warning and leaves history intact. New env vars: `AZURE_OPENAI_COMPACTION_MODEL` (falls back to `AZURE_OPENAI_MODEL`), `COMPACTION_THRESHOLD_TOKENS`, `COMPACTION_KEEP_LAST_TURNS`.

**Why:** `messageHistory` was unbounded across REPL turns — long sessions would eventually exceed the model's effective context window, re-bill the same tokens turn after turn, and fragment prompt caching. Sub-agents already isolate their context per call, so the orchestrator REPL is the only surface that grew. Cutting at user-turn boundaries (rather than mid-turn inside `agentLoop`) avoids orphaned `tool_calls ↔ tool` pairings that would 400 from the API. Token-based trigger uses the actual `promptTokens` Azure billed for the last step — no separate tokenizer needed and it adapts to tool-result bloat. Mid-loop compaction inside `agentLoop` (P7's original framing in `plans/plan.md`) is deferred: the budget caps already bound any single sub-agent's context, and the win-to-complexity ratio is better at the orchestrator layer.

**Follow-ups:**

- Mid-loop compaction in `agentLoop` if a real sub-agent run ever blows context inside its step cap (none observed yet).
- A `/compact` slash command for explicit user-triggered compaction; v1 is automatic-only.
- Per-tool result size cap as a cheaper, complementary lever — would shrink history without an LLM round-trip and is orthogonal to summarization.
- The summary message uses `role: "user"` to stay clear of strict tool-call-pairing rules; revisit if a multi-summary sequence ever needs to coexist with the system prompt convention.

---

## 2026-05-01 — Conversation transcripts auto-saved per session

**What:** New `src/orchestrator/conversationLog.ts` opens `memory/conversations/session-<ISO>.md` at REPL startup and appends new messages after every turn. System messages, tool messages, and tool-call-only assistant turns are filtered out — the transcript is human-readable conversation only (`## user` / `## assistant` blocks). Path resolves under `MEMORY_DIR ?? "./memory"`. Filename is Windows-safe (colons replaced with hyphens). Wired into `mainAgentLoop` in `orchestrator/orchestratorAgent.ts`: log opened once, appended after each `runOrchestratorTurn` (success or error), failures warn but don't abort the session.

**Why:** Per-session transcripts give the user a durable, grep-able record of what the agent did — separately from the `style|source|structure|activity` memory entries written by `delegate_to_memory`. Per-turn append (rather than save-on-exit) survives crashes and process kills. No recall path yet — write-only by design; a future feature can read these files for session-resume or summarization. Stored under `memory/conversations/` so it shares the project-memory home; the sub-directory keeps it outside the memory MCP's view (which only scans top-level `memory/<name>.md`).

**Follow-ups:**

- Consider redacting / size-capping if transcripts ever ingest sensitive content. v1 stores everything verbatim.
- No rotation / cleanup. Sessions accumulate; user manages disk.
- `delegate_to_memory({ action: "consolidate" })` could optionally read the latest transcript for context — defer until consolidation proves to need it.

---

## 2026-05-01 — Memory sub-agent (P4)

**What:** Shipped the P4 memory sub-agent. New: `src/mcp-servers/memory/server.ts` (MCP server with `list_memory`, `read_memory`, `write_memory`, `delete_memory`; YAML frontmatter + body in plain markdown; `MEMORY.md` index; path resolves from `MEMORY_DIR ?? "./memory"`), `src/subagents/memory/{memoryAgent.ts,prompt.md}` (`runMemoryAgent({ action, topic?, context? })` — two action modes `read` / `consolidate`; budget `maxSteps=8 / maxCostCents=10`), `memory/.gitkeep`, `mcp:memory` script in `package.json`. Modified: `src/orchestrator/delegates.ts` adds `delegate_to_memory`; `src/orchestrator/prompt.md` documents when to call each action; `MEMORY_DIR` is forwarded explicitly to the child MCP because `StdioClientTransport` only forwards a small allowlist by default. The sub-agent's final assistant message _is_ the result — no Zod report schema (unlike validator/web/files); `read` returns recalled bodies, `consolidate` returns a short bullet list of changes.

**Why:** P4 in `plans/plan.md` calls for project-level memory persisted across CLI sessions. The user refined the type taxonomy from plan.md's generic `user | feedback | project | reference` to four work-product-shaped types: `style` (formatting/voice), `source` (research references actually used), `structure` (document/section templates), `activity` (log of completed work). Markdown files over a vector store keeps things local-first, transparent, and editable by hand — matches the `default local over cloud` preference and Claude Code's own auto-memory pattern. On-demand consolidate (no auto-trigger on token/turn thresholds) keeps memory writes intentional; auto-trigger is deferred to v2 if recall accuracy proves to be the bottleneck. No Zod schema because the sub-agent's job for `read` is to _be_ the recall channel — wrapping bodies in JSON would only force a parse-and-unwrap step in the orchestrator. See `plans/plan-memory.md`.

**Follow-ups:**

- Out of scope this round: vector recall layer (add only if `read_memory` falls short on real workloads); cross-project memory; auto-consolidation on a turn/token threshold; embedded provenance links from `source` entries to the docs they grounded (the docs sub-agent in P1 will weave `delegate_to_web`'s `sources[]` directly anyway).
- Whether `memory/<entry>.md` files are committed to git is left to the user — `.gitkeep` only ensures the directory exists. Consider a project decision once the first non-trivial entries land.
- No `formatToolCall` / `summarizeMemoryReport` branch in `src/ui/render.ts` yet — the current generic tool render is fine for v1; revisit if the trace becomes hard to scan.
- Schema-version concern: if the type taxonomy changes (e.g. add a `decision` type), existing entries with the old set of types will fail `parseEntryFile`. Current strategy: just add the new type to `TYPES` and old entries continue to validate. Removing a type would force a one-shot rename pass — defer until needed.

---

## 2026-04-29 — Files MCP + file-search sub-agent (hybrid local search)

**What:** Shipped a standalone `mcp-servers/files/` server with hybrid lexical + semantic search over the user's project files, plus the file-search sub-agent that owns the MCP lifecycle. Storage is one SQLite DB at `<primary-root>/.word-pa/index.db` with `fts5` (porter+unicode61 tokenizer) for lexical and `vec0` (from `sqlite-vec`) for vectors. Embeddings are local — `@xenova/transformers` running ONNX `Xenova/bge-small-en-v1.5` (384-d, quantized, cached under `.word-pa/models/`). Indexer walks roots respecting `.gitignore` via the `ignore` package, skips `node_modules`/`.git`/`.word-pa`/etc., handles `.md|.markdown|.txt|.docx`, chunks markdown by H1/H2 with sliding-window overlap, embeds in batch, transactionally upserts files + chunks + fts + vec. Server tools: `add_root`, `list_roots`, `lexical_search` (FTS5 BM25), `semantic_search` (vec KNN), `hybrid_search` (RRF k=60, fused in JS not SQL), `list_files` (glob over indexed paths), `read_file` (markdown for `.docx` via shared `core/markdown.ts`), `index_status` (counts + sqlite-vec version + stale count), `reindex`. The orchestrator's LLM never sees these tools directly — only `delegate_to_files({ query })` is exposed; the sub-agent runs an LLM loop scoped to the search-side tools and returns `{ summary, sources: [{ path, snippet?, score? }] }` parsed via `filesReportSchema`. The MCP client is held in `subagents/files/client.ts` as a lazy session-scoped singleton (one process per session, one model load); the same module exports `addRoot()` for the `/add-dir` REPL slash command (no LLM round-trip). New: `src/mcp-servers/files/{server,db,indexer,chunker,search,embedder}.ts`, `src/core/markdown.ts` (extracted from docs server), `src/orchestrator/state.ts` (in-memory roots registry), `src/subagents/files/{fileSearchAgent.ts,client.ts,prompt.md}`, `src/orchestrator/prompt.md` (orchestrator system prompt extracted from inline). Renamed: `orchestrator/index.ts` → `orchestrator/orchestratorAgent.ts`; sub-agent `agent.ts` → `validatorAgent.ts` / `webAgent.ts` / `fileSearchAgent.ts`. Modified: `src/orchestrator/orchestratorAgent.ts` adds `parseSlashCommand` with `/add-dir`, `/roots`, `/exit` (replaces `isExitCommand`); `src/orchestrator/delegates.ts` adds `delegate_to_files`; `src/index.ts` spawns only the docs MCP, sets `WORD_PA_PRIMARY_ROOT` env, calls `disposeFilesMcp()` at shutdown. `.env.example` adds `EMBEDDING_MODEL`, `FILES_INDEX_MAX_MB`, optional `AZURE_OPENAI_FILES_MODEL`. `.gitignore` excludes `.word-pa/`. New `mcp:files` script.

**Why:** `plans/plan.md` had a stub `search_files` tool under the docs MCP, but search is heavy enough (sqlite-vec extension, ONNX model, indexer state) to deserve its own server — and other sub-agents (validator, future memory) can reuse it without inheriting docs-write tools. Pulled `htmlToMarkdown` + `docxToMarkdown` into `core/markdown.ts` so the docs MCP and the files MCP share the same .docx → md conversion. Picked SQLite over LanceDB/Chroma/Qdrant: one file, one process, FTS5 + vec0 in the same DB, hybrid in one SQL or one JS fuse. Picked transformers.js over Ollama or Azure embeddings: zero external service requirement, matches "local first" preference, ~130 MB cold-download amortized across the project's lifetime. Hybrid via RRF is fused in JS rather than a single SQL with two CTEs — the JS path is clearer to read, easier to debug, and the perf delta on N≤500 results is irrelevant. F0 explicitly verified `sqlite-vec` loads under `bun:sqlite` on Windows before further work; the Windows x64 binary ships in the npm package's optional deps and `vec_version()` returned cleanly. Porter stemming on FTS5 was added after F3 smoke tests showed `cookie` not matching `cookies`. The files MCP was originally held by the orchestrator with a `combineMcpClients` helper; pulled into the sub-agent module (and helper deleted) after it became clear the orchestrator shouldn't know about it at all — matches plan.md "skinny orchestrator" intent. The lazy-singleton pattern (rather than per-call spawn like validator/web) is the pragmatic deviation: a fresh spawn per `delegate_to_files` would re-pay the ~5 s ONNX model load each call. See `plans/plan-files.md` for the phased plan.

**Follow-ups:**

- Out of scope this round: PDF and source-code chunking; file watcher; persistence of `/add-dir` roots across sessions; cross-encoder reranker on top of RRF; nested `.gitignore` (currently only the root one is read).
- Schema migrations: changing the embedding model or FTS tokenizer requires nuking `.word-pa/index.db`. Add a `schema_version` row + auto-rebuild when a v1.1 model swap is on the table.
- First-run model download (~130 MB) is logged to stderr at 10% buckets. Consider a one-shot `prefetch-model` command so the first user query doesn't pay the download tax.
- Docs sub-agent (P1) still open. When it ships, move the docs MCP spawn out of `src/index.ts` into the sub-agent (mirroring what we did for files), and plumb roots from `orchestrator/state.ts` into its delegate args.

---

## 2026-04-29 — Web sub-agent (P3)

**What:** Shipped the P3 web research sub-agent. New: `src/subagents/web/{agent.ts,prompt.md}` (`runWebAgent({ query, maxResults? })` — spawns Tavily MCP via `npx -y tavily-mcp@latest`, runs `agentLoop`, parses strict JSON `{ summary, sources: [{ url, title }] }`), `src/core/jsonExtract.ts` (lifted `extractJson` + `lastAssistantText` out of validator so both sub-agents share one parser), `webReportSchema` + `WebReport` in `src/core/types.ts`. Modified: `src/orchestrator/delegates.ts` adds `delegate_to_web`; `src/ui/render.ts` adds `formatToolCall` + `summarizeWebReport` branches; `.env.example` adds `TAVILY_API_KEY` and optional `AZURE_OPENAI_WEB_MODEL`. Budget: `maxSteps=8`, `maxCostCents=15` (higher than validator's 6/10 because `tavily-extract` returns can dominate token cost). Hard caps in the prompt: 3 searches, 2 fetches.

**Why:** P3 in `plans/plan.md` calls for off-the-shelf search + fetch MCP, no custom server. Picked Tavily over Brave because it's agent-tuned (relevance-scored summarized results) and bundles `tavily-extract`, which collapses search+fetch into one MCP server — no second child process needed in v1. Cloud is justified here despite the user's "default local" rule because there is no viable local web index; local-over-cloud is preserved everywhere else. Pre-flight `TAVILY_API_KEY` check returns a clean error result before spawning the MCP. Errors-as-results throughout: missing key, MCP spawn failure, parse failures, and budget cap all surface as tool results, not exceptions. Output schema `{ summary, sources }` is fixed now so the docs sub-agent (P1) can consume `sources[]` directly into a References section without API churn. See `plans/plan-web.md`.

**Follow-ups:**

- Citation pass-through: when the docs sub-agent (P1) ships, it should accept `sources[]` and emit a "References" section so web-derived documents preserve provenance.
- Add a separate fetch MCP (e.g. `@kazuph/mcp-fetch`) only if `tavily-extract` proves insufficient for paywalled / JS-heavy pages.
- Rate-limit handling: detect Tavily 429s in the MCP error result and surface a friendlier `exitReason`.
- First run pays an `npx` cold-start to download `tavily-mcp`; subsequent runs are cached. Document in README when one exists.

---

## 2026-04-24 — Validator sub-agent (P2) + agentLoop primitive

**What:** Shipped the P2 validator sub-agent as the first sub-agent in the new architecture, plus the minimum scaffolding it forced into existence. New: `src/core/agentLoop.ts` (generic think/act/observe with cost budget + event hooks), `src/core/types.ts` (`Tool`, `AgentResult`, `ValidatorReport` + Zod schema), `src/core/pricing.ts` (per-model cents/token table), `src/subagents/validator/{agent.ts,prompt.md}` (LLM-as-judge with strict JSON output), `src/orchestrator/delegates.ts` (`delegate_to_validator` local tool), read tools on the docs MCP server (`read_document`, `list_sections`, `get_section`). `toolBridge.ts` now dispatches both MCP and local tools from one unified tool list. Orchestrator was refactored to consume `agentLoop` via event callbacks; UI behavior is unchanged. Added `mammoth` dep for .docx → HTML parsing; fixed the pre-existing `CustomToolCall` tsc error in the orchestrator while touching the file.

**Why:** P2 in `plans/plan.md` called for an LLM-as-judge validator but implementing it cleanly required deciding what "sub-agent" means in this codebase. Rather than building the full docs sub-agent (P1) first, we shipped only the minimum primitives the validator needs and wired it as a standalone `delegate_to_validator` from the orchestrator. Strict JSON output (rubric scores + verdict + structured critique) so the same prompt can power the offline eval judge in P6. Errors-as-results throughout: parse failures, bad paths, and budget cap all surface to the caller as tool results rather than exceptions. See `plans/plan-validator.md` for the full design.

**Follow-ups:**

- Docs sub-agent (P1) still open; once built, it should embed a write → validate → revise loop that calls the validator internally.
- Model tiering: validator currently falls back to orchestrator's model. Plug a dedicated cheap mini deployment into `AZURE_OPENAI_VALIDATOR_MODEL`.
- Eval harness (P6): the validator prompt file + Zod schema are designed to drop into `evals/judge.ts`.
- Docs server mammoth-based HTML parsing is regex-driven (good enough for v1); revisit if complex layouts or tables appear in real documents.

---

## 2026-04-24 — Structure refactor: core/, orchestrator/, ui/, docs/

**What:** Executed `plans/plan.md` P0 plus UI reshape and word-writer rename in one pass. Moves: `src/agent/*` → `src/core/`; `Orchestrator/mainAgent.ts` → `orchestrator/index.ts`; `UI/inlineText.ts` → `ui/cli.ts`; merged `UI/divider.ts` + `UI/formatToolCall.ts` → `ui/render.ts`; `mcp-servers/word-writer/` → `mcp-servers/docs/`. Deleted: `Tokenizer/countTokens.ts`, both smoke tests, `calculator/server.ts`, `gpt-tokenizer` dep, stale `mcp:calc` / `mcp:smoke` / `mcp:writer-smoke` scripts; `mcp:writer` renamed to `mcp:docs`.
**Why:** Target layout in `plans/plan.md` gives cleaner boundaries (core primitives, skinny orchestrator, ui, per-domain MCP servers). Bundling UI reshape and docs rename with P0 avoids a second churn pass later — the renames are mechanical and don't block future phases.
**Follow-ups:**

- Pre-existing tsc errors at `orchestrator/index.ts:152` — OpenAI SDK now types tool calls as `FunctionToolCall | CustomToolCall` union; `call.function` needs narrowing. Confirmed pre-existing on prior HEAD; left out of scope.
- Docs MCP server currently only has `create_document`; P1 extends with `search_files`, `read_document`, `list_sections`, etc.
- Windows case-only dir renames required two-step `mv` (e.g. `Orchestrator → orchestrator_tmp → orchestrator`) because NTFS is case-insensitive but git is case-sensitive — noting here in case future renames hit the same issue.
