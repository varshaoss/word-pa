export type Chunk = { text: string; start: number; end: number };

const MAX_CHARS = 2000;
const OVERLAP = 200;

function slidingWindow(text: string, regionStart: number, regionEnd: number, out: Chunk[]) {
  const len = regionEnd - regionStart;
  if (len <= 0) return;
  if (len <= MAX_CHARS) {
    const t = text.slice(regionStart, regionEnd).trim();
    if (t) out.push({ text: t, start: regionStart, end: regionEnd });
    return;
  }
  let p = regionStart;
  while (p < regionEnd) {
    const e = Math.min(p + MAX_CHARS, regionEnd);
    const t = text.slice(p, e).trim();
    if (t) out.push({ text: t, start: p, end: e });
    if (e === regionEnd) break;
    p = e - OVERLAP;
  }
}

export function chunkMarkdown(text: string): Chunk[] {
  const chunks: Chunk[] = [];
  const headingRegex = /^#{1,2}\s+.*/gm;
  const boundaries: number[] = [0];
  for (const m of text.matchAll(headingRegex)) {
    if (m.index !== undefined && m.index > 0) boundaries.push(m.index);
  }
  boundaries.push(text.length);
  for (let i = 0; i < boundaries.length - 1; i++) {
    slidingWindow(text, boundaries[i], boundaries[i + 1], chunks);
  }
  return chunks;
}

export function chunkPlainText(text: string): Chunk[] {
  const chunks: Chunk[] = [];
  slidingWindow(text, 0, text.length, chunks);
  return chunks;
}
