// Renders a Mermaid diagram to PNG bytes ready for embedding in a .docx.
//
// We did briefly emit SVG (vector, themeable, contains real text) — but Word's
// SVG renderer ignores <foreignObject>, which is exactly where Mermaid puts
// every node label. The result was diagrams with boxes but no labels in Word.
// mermaid.ink's `flowchart.htmlLabels:false` directive doesn't help either —
// it leaves empty <text> stubs while the real labels stay in <foreignObject>.
// PNG sidesteps the whole issue: mermaid.ink rasterizes server-side via a
// headless browser, so labels are baked into pixels and Word displays them
// regardless. The trade-off is loss of vector scaling and searchable label
// text inside the doc, but: (a) source preservation in the sidecar still
// makes diagrams editable end-to-end via list_diagrams + create_document,
// (b) alt text still carries the diagram's meaning to screen readers,
// (c) a local SVG-capable renderer can be added later behind MERMAID_RENDERER.
//
// v1 hits the public mermaid.ink service over HTTPS. Diagram source leaves the
// machine — fine for upskilling / public content, not appropriate for NDA or
// customer material. To swap to a local renderer (e.g. @mermaid-js/mermaid-cli)
// later, branch on MERMAID_RENDERER inside renderMermaid.

const MERMAID_INK_BASE = "https://mermaid.ink";

export type RenderedMermaid = {
  png: Buffer;
  width: number;
  height: number;
};

function base64Url(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

// Retry transient upstream failures (5xx, 429) and network errors with short
// backoff. Real parse failures (4xx) and malformed sources fail fast — no point
// retrying those.
const RETRY_DELAYS_MS = [250, 750];

function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

async function fetchAsBuffer(url: string, label: string): Promise<Buffer> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      const res = await fetch(url);
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      const body = await res.text().catch(() => "");
      const err = new Error(`mermaid.ink ${label} ${res.status}: ${body.slice(0, 200)}`);
      if (!isTransientStatus(res.status)) throw err;
      lastErr = err;
    } catch (err) {
      // fetch() throws for network-level errors (DNS, connection refused, etc.)
      // — also worth retrying. Re-throw immediately for non-Error / explicit
      // non-transient errors.
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("mermaid.ink") && !msg.match(/\b(429|5\d\d)\b/)) throw err;
    }
    const delay = RETRY_DELAYS_MS[attempt];
    if (delay !== undefined) await new Promise((r) => setTimeout(r, delay));
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// Natural pixel dimensions live in the PNG's IHDR chunk at a fixed offset.
function pngDimensions(buf: Buffer): { width: number; height: number } {
  if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50) {
    throw new Error("buffer is not a valid PNG");
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width === 0 || height === 0) throw new Error("invalid PNG dimensions");
  return { width, height };
}

async function renderViaMermaidInk(source: string): Promise<RenderedMermaid> {
  const encoded = base64Url(source);
  const pngBuf = await fetchAsBuffer(`${MERMAID_INK_BASE}/img/${encoded}?type=png`, "png");
  const { width, height } = pngDimensions(pngBuf);
  return { png: pngBuf, width, height };
}

export async function renderMermaid(source: string): Promise<RenderedMermaid> {
  const renderer = process.env.MERMAID_RENDERER ?? "mermaid.ink";
  try {
    if (renderer === "mermaid.ink") return await renderViaMermaidInk(source);
    throw new Error(`unsupported MERMAID_RENDERER=${renderer}`);
  } catch (err) {
    // Surface the exact source the LLM sent on every failure — without this,
    // diagnosing "the renderer rejected my Mermaid" is guesswork.
    console.error(
      `[mermaid] render failed via ${renderer}\n--- source (${source.length} chars) ---\n${source}\n--- error ---\n${err instanceof Error ? err.message : String(err)}\n---`
    );
    throw err;
  }
}
