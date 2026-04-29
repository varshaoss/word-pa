# Plan — File-search MCP server (`mcp-servers/files`)

## Context

`plans/plan.md` already lists a stub `search_files({ root, query })` tool under the docs MCP server, but search has not been implemented. As word-pa starts grounding Word doc generation in the user's local material (notes, prior docs, specs) — and to support direct user lookup (*"find X in my project"*) — we need real search. The shape we want is hybrid: lexical (BM25 over file content, exact phrases & jargon match) plus semantic (embeddings, fuzzy intent), fused at query time.

We're pulling search out of the docs MCP into a standalone `mcp-servers/files/` server. Reasons: (a) it carries heavy deps (SQLite vector extension, ONNX embedding model) that don't belong next to `.docx` generation; (b) other sub-agents (validator, eventually memory) can spawn it without inheriting docs-write tools; (c) the docs MCP stays focused.

Project root is the CLI's `cwd`; users can register additional directories via a new `/add-dir <path>` REPL slash command. Persisted index lives in `.word-pa/index.db` under the primary root. Local-only — embeddings via `@xenova/transformers` (ONNX), no cloud round-trip during indexing.

## Decisions locked in

- **Standalone MCP server** at `src/mcp-servers/files/server.ts`. Supersedes the `search_files` stub in the docs MCP plan.
- **Storage:** SQLite (`bun:sqlite`) with two virtual tables — `fts5` for lexical, `vec0` (from `sqlite-vec`) for vectors. One DB file at `<primary-root>/.word-pa/index.db`.
- **Embeddings:** local via `@xenova/transformers`, model `Xenova/bge-small-en-v1.5` (384-dim, ~130 MB, cached on first run under `.word-pa/models/`).
- **Hybrid retrieval:** Reciprocal Rank Fusion (RRF, k=60) merging FTS5 BM25 ranks and vec KNN ranks.
- **Project root resolution:** `cwd` at startup is the primary root; `/add-dir <path>` adds extra roots in-session. Persistence across sessions deferred to v1.1.
- **File types covered (v1):** `.md`, `.markdown`, `.txt`, `.docx` (extracted via existing `mammoth` dep). PDF and code files are v1.1+.
- **Indexing trigger:** incremental sweep on server start + explicit `reindex` tool. No file watcher in v1; `index_status` reports staleness (count of files with mtime newer than last-indexed timestamp).
- **Skips:** binaries, files > 5 MB (env-tunable), paths matched by `.gitignore` (parsed via `ignore` package).

## MCP tool surface

All tools return the standard `{ content: [{ type: "text", text }], isError? }` shape used by `src/mcp-servers/docs/server.ts:219`. Errors set `isError: true` so `toolBridge` marks them `ok: false`.

| Tool | Purpose | Key args |
|---|---|---|
| `add_root` | Register a directory for indexing; kicks off incremental sweep | `{ path }` |
| `list_roots` | List registered roots + last-indexed timestamps | — |
| `lexical_search` | FTS5 BM25 over chunk text | `{ query, k?, glob?, root? }` |
| `semantic_search` | Embed query, KNN via `vec0` | `{ query, k?, glob?, root? }` |
| `hybrid_search` | RRF fusion of the above | `{ query, k?, glob?, root? }` |
| `list_files` | Glob/filename filter (no content scan) | `{ pattern, root? }` |
| `read_file` | Full content; `.docx` rendered to markdown via `mammoth` | `{ path, asMarkdown? }` |
| `index_status` | Counts, stale-file count, model name, DB path | — |
| `reindex` | Force re-walk of one or all roots | `{ root? }` |

Search results are returned as ranked records: `{ path, score, chunk_idx, snippet, start_offset, end_offset }`.

## Storage schema (SQLite)

```sql
CREATE TABLE roots (
  id          INTEGER PRIMARY KEY,
  path        TEXT UNIQUE NOT NULL,
  added_at    INTEGER NOT NULL,
  indexed_at  INTEGER
);

CREATE TABLE files (
  id            INTEGER PRIMARY KEY,
  root_id       INTEGER NOT NULL REFERENCES roots(id) ON DELETE CASCADE,
  relpath       TEXT NOT NULL,
  mtime_ms      INTEGER NOT NULL,
  size_bytes    INTEGER NOT NULL,
  content_hash  TEXT NOT NULL,
  UNIQUE(root_id, relpath)
);

CREATE TABLE chunks (
  id            INTEGER PRIMARY KEY,
  file_id       INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  chunk_idx     INTEGER NOT NULL,
  text          TEXT NOT NULL,
  start_offset  INTEGER NOT NULL,
  end_offset    INTEGER NOT NULL
);

CREATE VIRTUAL TABLE chunks_fts USING fts5(text, content='chunks', content_rowid='id');
CREATE VIRTUAL TABLE chunks_vec USING vec0(embedding float[384]);
-- chunks_vec.rowid mirrors chunks.id; populated alongside chunks
```

## Chunking

- Markdown / `.docx` → markdown: split by `H1`/`H2` boundaries, then sliding window of ~512 tokens with ~100-token overlap (token ≈ word/0.75 approximation; no real tokenizer needed for this).
- Plain text: fixed 512-token sliding window, 100 overlap.
- Track `start_offset` / `end_offset` (byte offsets in the original file) so snippets can be reconstructed.

## Hybrid retrieval (RRF)

Single SQL with two CTEs and a fused ranking — pseudo-shape:

```sql
WITH lex AS (
  SELECT rowid AS chunk_id, rank AS r
  FROM chunks_fts WHERE chunks_fts MATCH ? LIMIT 50
),
sem AS (
  SELECT rowid AS chunk_id,
         row_number() OVER (ORDER BY distance) AS r
  FROM chunks_vec WHERE embedding MATCH ? AND k = 50
)
SELECT chunk_id,
       SUM(1.0 / (60 + r)) AS rrf
FROM (SELECT * FROM lex UNION ALL SELECT * FROM sem)
GROUP BY chunk_id
ORDER BY rrf DESC
LIMIT ?;
```

`k=60` is the canonical RRF constant from Cormack et al. — keep it unless tuning shows otherwise.

## REPL integration: `/add-dir <path>`

- `src/orchestrator/index.ts:170` already has `isExitCommand`. Replace with a generic `parseSlashCommand(message)` that returns `{ kind: "exit" } | { kind: "add-dir", path } | null`.
- New module `src/orchestrator/state.ts` holds an in-memory `roots: string[]` registry (initialized to `[process.cwd()]`).
- `/add-dir <path>` resolves the path (absolute or relative to cwd), validates it exists, pushes onto `roots`, and prints confirmation via `@clack/prompts`.
- The docs sub-agent (when implemented per `plan.md`'s P1) receives `roots` via its delegate args and forwards them as `add_root` calls into the files MCP.
- Per-session only in v1. v1.1 persists to `.word-pa/config.json` so a re-launch of word-pa in the same primary root recovers extra roots.

## Plumbing & dependency adds

- `package.json` deps to add:
  - `@xenova/transformers` — ONNX embedding model runner
  - `sqlite-vec` — loadable SQLite extension; loaded via `db.loadExtension(...)` in `bun:sqlite`
  - `ignore` — `.gitignore` matcher
- `package.json` scripts: `mcp:files: bun run src/mcp-servers/files/server.ts`
- `.env.example`: `EMBEDDING_MODEL=Xenova/bge-small-en-v1.5`, `FILES_INDEX_MAX_MB=5`
- `bun:sqlite` extension loading on Windows is the one risk to verify early — see F0.

## Files to create / modify

**New:**
- `src/mcp-servers/files/server.ts` — `McpServer`, tool registrations (mirror `src/mcp-servers/docs/server.ts:223`)
- `src/mcp-servers/files/db.ts` — `bun:sqlite` open + `sqlite-vec` extension load + schema bootstrap
- `src/mcp-servers/files/indexer.ts` — root walk, gitignore filter, mtime/hash diff, dispatch to chunker + embedder, transactional upsert
- `src/mcp-servers/files/chunker.ts` — markdown-aware + sliding-window chunker
- `src/mcp-servers/files/embedder.ts` — lazy-loaded transformers.js pipeline (`feature-extraction`)
- `src/mcp-servers/files/search.ts` — the three search modes; RRF SQL lives here
- `src/orchestrator/state.ts` — in-memory roots registry

**Modify:**
- `src/orchestrator/index.ts:170` — replace `isExitCommand` with `parseSlashCommand`; handle `/add-dir`; pass `roots` into delegate calls
- `src/index.ts:6` — load files-MCP-related env vars; record `process.cwd()` as initial root in state
- `package.json` — deps + `mcp:files` script
- `.env.example` — embedding + size-cap vars
- `plans/plan.md:87` — annotate that `search_files` has moved to a standalone files MCP

## Implementation phases

Each phase ends with something demoable. Verify before moving on.

- **F0 — scaffolding (one PR).** Server file with stubs for every tool. `db.ts` opens DB, loads `sqlite-vec`, runs schema. `add_root` / `list_roots` / `index_status` work end-to-end. **Verify on Windows that `db.loadExtension('sqlite-vec')` resolves under `bun:sqlite`** — if it doesn't, fall back to `better-sqlite3` (and update the plan).
- **F1 — lexical search.** Walker (with `ignore`), chunker, FTS5 populate, `lexical_search`, `read_file`, `list_files`. Useful on its own.
- **F2 — semantic search.** Embedder via transformers.js, vector population on index, `semantic_search` tool. First run downloads the model — surface progress.
- **F3 — hybrid.** `hybrid_search` with the RRF query.
- **F4 — REPL `/add-dir`.** Slash-command parser, state registry, delegate plumbing.
- **F5 — robustness.** `.gitignore` respect, binary skip, size cap, `reindex`, stale-file count in `index_status`.

## Verification (end-to-end)

1. `npm install` → `npm run mcp:files` boots cleanly; `.word-pa/index.db` is created in cwd.
2. `npx @modelcontextprotocol/inspector bun src/mcp-servers/files/server.ts` from repo root:
   - `add_root({ path: "C:/code/word-pa" })` → returns ok, indexer kicks off
   - `index_status()` shows file/chunk counts > 0
   - `lexical_search({ query: "orchestrator" })` returns hits in `src/orchestrator/index.ts` and `plans/plan.md`
   - `semantic_search({ query: "how does the agent loop work" })` returns the same area without lexical overlap
   - `hybrid_search({ query: "tool bridge errors are returned not thrown" })` ranks `src/core/toolBridge.ts` first
   - `read_file({ path: "<some>.docx", asMarkdown: true })` returns markdown via `mammoth`
3. From the REPL (`npm start`):
   - `/add-dir C:/some/notes` confirms the directory was added; `index_status` shows two roots after the docs sub-agent kicks an `add_root`.
   - Prompt: *"What did I write last week about the migration plan?"* — orchestrator delegates to docs sub-agent, which calls `hybrid_search`, returns a grounded answer with file paths.
4. `npm run lint && npm run format:check` pass.

## Out of scope (v1)

- PDF and source-code chunking (v1.1: add `pdf-parse`, tree-sitter for code-aware chunks).
- File watcher / auto-reindex on save.
- Cross-session persistence of `/add-dir` roots.
- Re-ranker on top of RRF (cross-encoder) — only worth it if RRF results are weak.
- Telemetry / token-cost tracking for embedding (local, so cents-cost is zero; index time matters more).

## Decision-log entry to append after implementation

Per `CLAUDE.md`, append to `decision-log.md`:

> **Search MCP carved out of docs MCP.** Hybrid lexical (FTS5) + semantic (`sqlite-vec`, local `bge-small-en-v1.5` embeddings) over per-project `.word-pa/index.db`. RRF fusion. Standalone server so heavy deps stay isolated and other sub-agents can spawn it. Supersedes the `search_files` stub in `plan.md`.
