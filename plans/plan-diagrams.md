# Plan — Diagrams in Word docs (Mermaid → PNG → embed)

## Context

The docs MCP server (`src/mcp-servers/docs/server.ts`) generates `.docx` files from a discriminated union of section types: `heading | paragraph | list | table`. Useful, but text-only. The user wants the agent to be able to put diagrams (flowcharts, sequence diagrams, system sketches) into the documents it produces.

Mermaid is the obvious vehicle: the LLM is fluent at writing Mermaid source, and the `docx` library already supports PNG embedding via `ImageRun`. The missing piece is a renderer that turns Mermaid text into PNG bytes.

**Decisions locked in:**

- Add a new `mermaid` section type to the existing docs MCP server. Keep diagrams inside the docs server (one server, one `create_document` round-trip) rather than carving out a separate `diagrams` MCP server. Easy to extract later if a use case ever needs diagrams outside a doc.
- Render via **mermaid.ink** (HTTPS GET, free public service). Zero install, ~50 lines of code, works on Windows + Bun out of the box.
- Renderer hidden behind a single `renderMermaid(source): Promise<Buffer>` function in its own module so swapping to a local renderer (mmdc / Kroki self-host) later is a one-file change. Backed by an env var `MERMAID_RENDERER` (default `mermaid.ink`) for forward compatibility.
- No separate `image` section type yet. We'll add one if/when a real use case shows up (user-supplied PNGs, AI-generated images, screenshots from the file-search agent).

**Tradeoff accepted:** Mermaid source leaves the machine and hits a third-party server. Acceptable for an upskilling project with throwaway content; not acceptable for NDA / customer material. Documented in the env var description so the choice is visible.

## Out of scope

- Local rendering (`@mermaid-js/mermaid-cli` / Puppeteer / Chromium). Deferred behind the `MERMAID_RENDERER` switch — drop-in replacement when needed.
- Generic image embedding (user-supplied file path or URL). Separate `image` section type if a use case arrives.
- AI-generated images (DALL·E / Imagen). Would be its own MCP server, not a docs concern.
- SVG embedding. `docx` supports it but Word's SVG rendering is uneven; PNG is the safe default.
- `read_document` understanding embedded images. Mammoth's docx → markdown path drops images today; round-tripping diagrams isn't a current need.

## Files to create / modify

**New**

- `src/mcp-servers/docs/mermaidRenderer.ts` — `renderMermaid(source: string): Promise<Buffer>`. Reads `MERMAID_RENDERER` env (default `mermaid.ink`). Throws with a clear message on non-2xx. URL-safe base64 of the source (mermaid.ink's expected encoding).

**Modified**

- `src/mcp-servers/docs/server.ts`
  - Import `ImageRun` from `docx` and `renderMermaid` from `./mermaidRenderer`.
  - Add `mermaidSchema` and include it in the `sectionSchema` discriminated union.
  - Make `sectionsToChildren` async (returns `Promise<Array<Paragraph | Table>>`); render Mermaid sections in parallel via `Promise.all` so multiple diagrams in one doc don't serialize the network round-trips.
  - `mermaid` branch: render → push a `Paragraph` with an `ImageRun({ type: "png", data: buffer, transformation: { width, height } })`. If `caption` set, push a follow-up italic `Paragraph`.
  - `create_document` handler awaits the now-async children builder. On render failure, return `errorResult(...)` (the existing helper at `server.ts:182`) so `toolBridge` marks the result `ok: false`.
- `decision-log.md` — append entry on landing.

## `mermaid` section schema

```ts
const mermaidSchema = z.object({
  type: z.literal("mermaid"),
  source: z
    .string()
    .min(1)
    .describe(
      "Mermaid diagram source — e.g. 'flowchart TD\\n  A --> B'. " +
        "Supports flowchart, sequenceDiagram, classDiagram, stateDiagram, erDiagram, gantt, pie, etc.",
    ),
  caption: z
    .string()
    .optional()
    .describe("Italic caption rendered as a paragraph beneath the diagram."),
  widthPx: z
    .number()
    .int()
    .positive()
    .max(1200)
    .optional()
    .describe("Display width in pixels. Defaults to 600. Height auto-derived from the rendered PNG aspect ratio."),
});
```

## Renderer contract

```ts
// src/mcp-servers/docs/mermaidRenderer.ts
export async function renderMermaid(source: string): Promise<Buffer>;
```

- v1 implementation hits `https://mermaid.ink/img/<base64url(source)>?type=png`.
- `base64url` = standard base64 with `+` → `-`, `/` → `_`, padding stripped — what mermaid.ink expects.
- Non-2xx → throw `Error("mermaid.ink ${status}: ${body.slice(0, 200)}")`. Caller in `server.ts` translates to `errorResult`.
- Image dimensions: parse the PNG IHDR chunk (bytes 16–23) on the returned buffer to read the natural width/height, then scale to `widthPx` keeping the aspect ratio. No image library needed — IHDR is at a fixed offset for valid PNGs.

## Errors-as-results

Already the convention in `server.ts:182` (`errorResult`) and `core/toolBridge.ts`. The `create_document` handler wraps the `sectionsToChildren` await in a try/catch and returns `errorResult(...)` on render failure so the model sees the error and can retry / drop the diagram / adjust the source.

## Verification

1. `npm start`, prompt: *"create a one-pager at `./out/architecture.docx` explaining the orchestrator → sub-agent → MCP layering, with a flowchart showing the request flow."*
   - Expected: doc contains the prose + an embedded flowchart PNG, opens cleanly in Word.
2. `npx @modelcontextprotocol/inspector bun src/mcp-servers/docs/server.ts` — call `create_document` with a single mermaid section. Confirm the file is produced and renders.
3. Targeted error case: pass intentionally broken Mermaid source. mermaid.ink returns 400; the tool result comes back as `isError: true` with the status surfaced.
4. Multi-diagram case: 3 mermaid sections in one document — confirm they render in parallel (total wall time ≈ 1× round-trip, not 3×).
5. `npm run lint && npm run format:check` clean.

## Implementation order

1. `mermaidRenderer.ts` — write + sanity-check against the public endpoint with one canned source string.
2. Schema + discriminated union edit; make `sectionsToChildren` async; await in the handler.
3. PNG dimension parsing (IHDR offset 16–23) for aspect-ratio-preserving scaling.
4. Caption paragraph.
5. Decision-log entry.

## Follow-ups (deferred)

- `MERMAID_RENDERER=mmdc` local-renderer branch (`@mermaid-js/mermaid-cli`) for offline / privacy-sensitive use.
- Generic `image` section type for user-supplied PNGs or URLs. Same `ImageRun` plumbing.
- A separate `diagrams` MCP server if diagrams ever need to live outside a doc (e.g. shown in the REPL, embedded in markdown emails).
- Caching rendered PNGs by `sha256(source)` so re-runs don't re-fetch identical diagrams. Only worth it if it shows up as a real cost in usage.
- Mermaid `theme` / `background` config — pass through `?theme=dark` etc. once the model asks for it.
