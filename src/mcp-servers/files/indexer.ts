import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { CryptoHasher } from "bun";
import ignore, { type Ignore } from "ignore";
import { docxToMarkdown } from "../../core/markdown";
import { chunkMarkdown, chunkPlainText, type Chunk } from "./chunker";
import type { DB } from "./db";
import { embed } from "./embedder";

const ALLOWED_EXTS = new Set([".md", ".markdown", ".txt", ".docx"]);
const FAST_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".word-pa",
  "dist",
  "build",
  ".next",
  ".svelte-kit",
  ".cache",
  ".turbo",
]);
const DEFAULT_IGNORE_PATTERNS = ["node_modules/", ".git/", ".word-pa/"];
const MAX_FILE_BYTES = Number(process.env.FILES_INDEX_MAX_MB ?? 5) * 1024 * 1024;

async function loadIgnorer(root: string): Promise<Ignore> {
  const ig = ignore();
  ig.add(DEFAULT_IGNORE_PATTERNS);
  try {
    const txt = await readFile(join(root, ".gitignore"), "utf8");
    ig.add(txt);
  } catch {
    // No .gitignore at root — DEFAULT_IGNORE_PATTERNS still applies.
  }
  return ig;
}

async function* walkFiles(root: string, ig: Ignore): AsyncGenerator<string> {
  const stack: string[] = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      const rel = relative(root, full).replaceAll("\\", "/");
      if (e.isDirectory()) {
        if (FAST_SKIP_DIRS.has(e.name)) continue;
        if (rel && ig.ignores(rel + "/")) continue;
        stack.push(full);
      } else if (e.isFile()) {
        const ext = extname(e.name).toLowerCase();
        if (!ALLOWED_EXTS.has(ext)) continue;
        if (ig.ignores(rel)) continue;
        yield full;
      }
    }
  }
}

async function loadForIndexing(absPath: string): Promise<{ text: string; isMarkdown: boolean }> {
  const ext = extname(absPath).toLowerCase();
  if (ext === ".docx") {
    return { text: await docxToMarkdown(absPath), isMarkdown: true };
  }
  const text = await readFile(absPath, "utf8");
  const isMarkdown = ext === ".md" || ext === ".markdown";
  return { text, isMarkdown };
}

function chunkFor(text: string, isMarkdown: boolean): Chunk[] {
  return isMarkdown ? chunkMarkdown(text) : chunkPlainText(text);
}

function hash(text: string): string {
  return new CryptoHasher("sha256").update(text).digest("hex");
}

export type IndexStats = {
  rootPath: string;
  filesScanned: number;
  filesIndexed: number;
  filesUnchanged: number;
  filesSkipped: number;
  chunksWritten: number;
  errors: { path: string; message: string }[];
};

export async function indexRoot(db: DB, rootPath: string): Promise<IndexStats> {
  const rootRow = db.query("SELECT id FROM roots WHERE path = ?").get(rootPath) as
    | { id: number }
    | undefined;
  if (!rootRow) throw new Error(`root not registered: ${rootPath}`);
  const rootId = rootRow.id;

  const stats: IndexStats = {
    rootPath,
    filesScanned: 0,
    filesIndexed: 0,
    filesUnchanged: 0,
    filesSkipped: 0,
    chunksWritten: 0,
    errors: [],
  };

  const selectFile = db.query(
    "SELECT id, mtime_ms, size_bytes, content_hash FROM files WHERE root_id = ? AND relpath = ?"
  );
  const insertFile = db.query(
    "INSERT INTO files (root_id, relpath, mtime_ms, size_bytes, content_hash) VALUES (?, ?, ?, ?, ?) RETURNING id"
  );
  const updateFile = db.query(
    "UPDATE files SET mtime_ms = ?, size_bytes = ?, content_hash = ? WHERE id = ?"
  );
  const deleteFtsByFile = db.query(
    "DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM chunks WHERE file_id = ?)"
  );
  const deleteVecByFile = db.query(
    "DELETE FROM chunks_vec WHERE rowid IN (SELECT id FROM chunks WHERE file_id = ?)"
  );
  const deleteChunksByFile = db.query("DELETE FROM chunks WHERE file_id = ?");
  const insertChunk = db.query(
    "INSERT INTO chunks (file_id, chunk_idx, text, start_offset, end_offset) VALUES (?, ?, ?, ?, ?) RETURNING id"
  );
  const insertFts = db.query("INSERT INTO chunks_fts (rowid, text) VALUES (?, ?)");
  const insertVec = db.query("INSERT INTO chunks_vec (rowid, embedding) VALUES (?, ?)");
  const touchRoot = db.query("UPDATE roots SET indexed_at = ? WHERE id = ?");

  const ig = await loadIgnorer(rootPath);
  for await (const absPath of walkFiles(rootPath, ig)) {
    stats.filesScanned++;
    const relpath = relative(rootPath, absPath).replaceAll("\\", "/");
    let st;
    try {
      st = await stat(absPath);
    } catch {
      stats.filesSkipped++;
      continue;
    }
    if (st.size > MAX_FILE_BYTES) {
      stats.filesSkipped++;
      continue;
    }

    const existing = selectFile.get(rootId, relpath) as
      | { id: number; mtime_ms: number; size_bytes: number; content_hash: string }
      | undefined;

    if (existing && existing.mtime_ms === st.mtimeMs && existing.size_bytes === st.size) {
      stats.filesUnchanged++;
      continue;
    }

    let text: string;
    let isMarkdown: boolean;
    try {
      ({ text, isMarkdown } = await loadForIndexing(absPath));
    } catch (err) {
      stats.errors.push({
        path: relpath,
        message: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const contentHash = hash(text);
    if (existing && existing.content_hash === contentHash) {
      // Content unchanged; just refresh mtime/size so we don't rehash next time.
      updateFile.run(st.mtimeMs, st.size, contentHash, existing.id);
      stats.filesUnchanged++;
      continue;
    }

    const chunks = chunkFor(text, isMarkdown);

    let embeddings: Float32Array[] = [];
    if (chunks.length > 0) {
      try {
        embeddings = await embed(chunks.map((c) => c.text));
      } catch (err) {
        stats.errors.push({
          path: relpath,
          message: `embed failed: ${err instanceof Error ? err.message : String(err)}`,
        });
        continue;
      }
    }

    db.transaction(() => {
      let fileId: number;
      if (existing) {
        deleteFtsByFile.run(existing.id);
        deleteVecByFile.run(existing.id);
        deleteChunksByFile.run(existing.id);
        updateFile.run(st.mtimeMs, st.size, contentHash, existing.id);
        fileId = existing.id;
      } else {
        const row = insertFile.get(rootId, relpath, st.mtimeMs, st.size, contentHash) as {
          id: number;
        };
        fileId = row.id;
      }
      chunks.forEach((c, i) => {
        const row = insertChunk.get(fileId, i, c.text, c.start, c.end) as { id: number };
        insertFts.run(row.id, c.text);
        insertVec.run(row.id, embeddings[i]);
        stats.chunksWritten++;
      });
    })();

    stats.filesIndexed++;
  }

  touchRoot.run(Date.now(), rootId);
  return stats;
}

export async function indexAllRoots(db: DB): Promise<IndexStats[]> {
  const rows = db.query("SELECT path FROM roots ORDER BY id").all() as { path: string }[];
  const out: IndexStats[] = [];
  for (const r of rows) {
    out.push(await indexRoot(db, r.path));
  }
  return out;
}

export async function countStaleFiles(db: DB): Promise<number> {
  const rows = db.query("SELECT id, path FROM roots ORDER BY id").all() as {
    id: number;
    path: string;
  }[];
  const sel = db.query("SELECT mtime_ms, size_bytes FROM files WHERE root_id = ? AND relpath = ?");
  let stale = 0;
  for (const root of rows) {
    let ig: Ignore;
    try {
      ig = await loadIgnorer(root.path);
    } catch {
      continue;
    }
    for await (const absPath of walkFiles(root.path, ig)) {
      const relpath = relative(root.path, absPath).replaceAll("\\", "/");
      let st;
      try {
        st = await stat(absPath);
      } catch {
        continue;
      }
      const row = sel.get(root.id, relpath) as { mtime_ms: number; size_bytes: number } | undefined;
      if (!row) {
        stale++;
      } else if (st.mtimeMs !== row.mtime_ms || st.size !== row.size_bytes) {
        stale++;
      }
    }
  }
  return stale;
}
