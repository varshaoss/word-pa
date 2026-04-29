import { Glob } from "bun";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { docxToMarkdown } from "../../core/markdown";
import type { DB } from "./db";
import { embedQuery } from "./embedder";

export type Hit = {
  path: string;
  relpath: string;
  rootPath: string;
  chunkIdx: number;
  score: number;
  snippet: string;
  startOffset: number;
  endOffset: number;
};

function snippet(text: string, max = 280): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= max ? collapsed : collapsed.slice(0, max - 1) + "…";
}

function escapeFts5(query: string): string {
  // FTS5 MATCH expects users to write a query expression. To make the API
  // forgiving we wrap each whitespace-separated token as a quoted phrase,
  // which treats user input as plain keywords (AND-joined by default).
  return query
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => `"${tok.replaceAll('"', '""')}"`)
    .join(" ");
}

export function lexicalSearch(db: DB, query: string, k: number, rootFilter?: string): Hit[] {
  const ftsQuery = escapeFts5(query);
  if (!ftsQuery) return [];
  const sql = `
    SELECT
      r.path  AS rootPath,
      f.relpath AS relpath,
      c.chunk_idx AS chunkIdx,
      c.text AS text,
      c.start_offset AS startOffset,
      c.end_offset AS endOffset,
      bm25(chunks_fts) AS score
    FROM chunks_fts
    JOIN chunks c ON c.id = chunks_fts.rowid
    JOIN files f ON f.id = c.file_id
    JOIN roots r ON r.id = f.root_id
    WHERE chunks_fts MATCH ?
      ${rootFilter ? "AND r.path = ?" : ""}
    ORDER BY score
    LIMIT ?
  `;
  const params: (string | number)[] = rootFilter ? [ftsQuery, rootFilter, k] : [ftsQuery, k];
  const rows = db.query(sql).all(...params) as Array<{
    rootPath: string;
    relpath: string;
    chunkIdx: number;
    text: string;
    startOffset: number;
    endOffset: number;
    score: number;
  }>;
  return rows.map((r) => ({
    path: join(r.rootPath, r.relpath),
    relpath: r.relpath,
    rootPath: r.rootPath,
    chunkIdx: r.chunkIdx,
    // bm25() returns negative-ish scores where lower is better; flip sign so
    // larger == more relevant in the surfaced output.
    score: -r.score,
    snippet: snippet(r.text),
    startOffset: r.startOffset,
    endOffset: r.endOffset,
  }));
}

export async function semanticSearch(
  db: DB,
  query: string,
  k: number,
  rootFilter?: string
): Promise<Hit[]> {
  if (!query.trim()) return [];
  const vec = await embedQuery(query);
  // Over-fetch when filtering by root so post-filter still has a chance to fill k.
  const fetchK = rootFilter ? k * 4 : k;
  const sql = `
    WITH knn AS (
      SELECT rowid AS chunk_id, distance
      FROM chunks_vec
      WHERE embedding MATCH ? AND k = ?
    )
    SELECT
      r.path AS rootPath,
      f.relpath AS relpath,
      c.chunk_idx AS chunkIdx,
      c.text AS text,
      c.start_offset AS startOffset,
      c.end_offset AS endOffset,
      knn.distance AS distance
    FROM knn
    JOIN chunks c ON c.id = knn.chunk_id
    JOIN files f ON f.id = c.file_id
    JOIN roots r ON r.id = f.root_id
    ${rootFilter ? "WHERE r.path = ?" : ""}
    ORDER BY knn.distance
    LIMIT ?
  `;
  const params: (string | number | Float32Array)[] = rootFilter
    ? [vec, fetchK, rootFilter, k]
    : [vec, fetchK, k];
  const rows = db.query(sql).all(...params) as Array<{
    rootPath: string;
    relpath: string;
    chunkIdx: number;
    text: string;
    startOffset: number;
    endOffset: number;
    distance: number;
  }>;
  return rows.map((r) => ({
    path: join(r.rootPath, r.relpath),
    relpath: r.relpath,
    rootPath: r.rootPath,
    chunkIdx: r.chunkIdx,
    // Cosine distance: 0 = identical, 2 = opposite. Convert to similarity 1..-1.
    score: 1 - r.distance,
    snippet: snippet(r.text),
    startOffset: r.startOffset,
    endOffset: r.endOffset,
  }));
}

const RRF_K = 60;

export async function hybridSearch(
  db: DB,
  query: string,
  k: number,
  rootFilter?: string
): Promise<Hit[]> {
  // Over-fetch each side so the fused list is drawn from a wider candidate pool.
  const fetchK = Math.max(k * 5, 20);
  const [lex, sem] = await Promise.all([
    Promise.resolve(lexicalSearch(db, query, fetchK, rootFilter)),
    semanticSearch(db, query, fetchK, rootFilter),
  ]);
  const keyOf = (h: Hit) => `${h.path}#${h.chunkIdx}`;
  const fused = new Map<string, { hit: Hit; rrf: number }>();
  const fold = (list: Hit[]) => {
    list.forEach((h, idx) => {
      const id = keyOf(h);
      const inc = 1 / (RRF_K + idx + 1);
      const cur = fused.get(id);
      if (cur) cur.rrf += inc;
      else fused.set(id, { hit: h, rrf: inc });
    });
  };
  fold(lex);
  fold(sem);
  return [...fused.values()]
    .sort((a, b) => b.rrf - a.rrf)
    .slice(0, k)
    .map(({ hit, rrf }) => ({ ...hit, score: rrf }));
}

export function listIndexedFiles(
  db: DB,
  pattern: string,
  rootFilter?: string
): { path: string; relpath: string; rootPath: string }[] {
  const sql = `
    SELECT r.path AS rootPath, f.relpath AS relpath
    FROM files f
    JOIN roots r ON r.id = f.root_id
    ${rootFilter ? "WHERE r.path = ?" : ""}
    ORDER BY r.path, f.relpath
  `;
  const rows = (rootFilter ? db.query(sql).all(rootFilter) : db.query(sql).all()) as {
    rootPath: string;
    relpath: string;
  }[];
  const glob = new Glob(pattern);
  return rows
    .filter((r) => glob.match(r.relpath))
    .map((r) => ({ path: join(r.rootPath, r.relpath), relpath: r.relpath, rootPath: r.rootPath }));
}

export async function readFileForTool(
  path: string,
  asMarkdown: boolean | undefined
): Promise<string> {
  const abs = resolve(path);
  const ext = extname(abs).toLowerCase();
  if (ext === ".docx" && asMarkdown !== false) {
    return await docxToMarkdown(abs);
  }
  return await readFile(abs, "utf8");
}
