import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { dbPathFor, openDb } from "./db";
import { countStaleFiles, indexAllRoots, indexRoot } from "./indexer";
import {
  hybridSearch,
  lexicalSearch,
  listIndexedFiles,
  readFileForTool,
  semanticSearch,
} from "./search";

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function errorResult(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

const PRIMARY_ROOT = resolve(process.env.WORD_PA_PRIMARY_ROOT ?? process.cwd());
const DB_PATH = dbPathFor(PRIMARY_ROOT);
const db = openDb(DB_PATH);

const server = new McpServer({ name: "word-pa-files", version: "0.1.0" });

server.registerTool(
  "add_root",
  {
    description:
      "Register a directory for search indexing and run an incremental sweep. Idempotent — registering an already-known root just re-runs the sweep.",
    inputSchema: {
      path: z.string().describe("Absolute or relative directory path"),
    },
  },
  async ({ path }) => {
    const abs = resolve(path);
    try {
      const s = await stat(abs);
      if (!s.isDirectory()) return errorResult(`not a directory: ${abs}`);
    } catch (err) {
      return errorResult(
        `cannot access ${abs}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    db.run("INSERT INTO roots (path, added_at) VALUES (?, ?) ON CONFLICT(path) DO NOTHING", [
      abs,
      Date.now(),
    ]);
    try {
      const stats = await indexRoot(db, abs);
      return textResult(JSON.stringify(stats, null, 2));
    } catch (err) {
      return errorResult(
        `indexing ${abs} failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
);

server.registerTool(
  "list_roots",
  {
    description: "List every registered root with its added_at and last indexed_at timestamps.",
    inputSchema: {},
  },
  async () => {
    const rows = db.query("SELECT id, path, added_at, indexed_at FROM roots ORDER BY id").all();
    return textResult(JSON.stringify({ roots: rows }, null, 2));
  }
);

server.registerTool(
  "index_status",
  {
    description:
      "Report DB path, sqlite-vec version, and counts of roots / files / chunks. Useful as a health check.",
    inputSchema: {},
  },
  async () => {
    const rootCount = (db.query("SELECT count(*) AS c FROM roots").get() as { c: number }).c;
    const fileCount = (db.query("SELECT count(*) AS c FROM files").get() as { c: number }).c;
    const chunkCount = (db.query("SELECT count(*) AS c FROM chunks").get() as { c: number }).c;
    const vecVersion = (db.query("SELECT vec_version() AS v").get() as { v: string }).v;
    let staleFiles: number | string = "(skipped)";
    try {
      staleFiles = await countStaleFiles(db);
    } catch {
      // Stale walk is best-effort — never fail the whole status report on it.
    }
    return textResult(
      JSON.stringify(
        {
          dbPath: DB_PATH,
          primaryRoot: PRIMARY_ROOT,
          vec_version: vecVersion,
          roots: rootCount,
          files: fileCount,
          chunks: chunkCount,
          staleFiles,
        },
        null,
        2
      )
    );
  }
);

server.registerTool(
  "lexical_search",
  {
    description:
      "Keyword/phrase search over indexed chunk text using FTS5 BM25 ranking. Returns ranked snippets with file paths and chunk offsets.",
    inputSchema: {
      query: z.string().describe("Free-text query; tokens are AND-joined."),
      k: z.number().int().positive().max(50).optional(),
      root: z
        .string()
        .optional()
        .describe("Restrict to a single root path. Omit to search across all roots."),
    },
  },
  async ({ query, k, root }) => {
    try {
      const hits = lexicalSearch(db, query, k ?? 10, root ? resolve(root) : undefined);
      return textResult(JSON.stringify({ hits }, null, 2));
    } catch (err) {
      return errorResult(
        `lexical_search failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
);

server.registerTool(
  "semantic_search",
  {
    description:
      "Vector KNN over indexed chunks. Embeds the query with the local embedding model, returns nearest chunks by cosine similarity. Best for fuzzy / intent-based queries that don't share keywords with the source.",
    inputSchema: {
      query: z.string(),
      k: z.number().int().positive().max(50).optional(),
      root: z.string().optional(),
    },
  },
  async ({ query, k, root }) => {
    try {
      const hits = await semanticSearch(db, query, k ?? 10, root ? resolve(root) : undefined);
      return textResult(JSON.stringify({ hits }, null, 2));
    } catch (err) {
      return errorResult(
        `semantic_search failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
);

server.registerTool(
  "hybrid_search",
  {
    description:
      "Run lexical and semantic search and fuse the rankings via Reciprocal Rank Fusion (k=60). The default search to use when you're not sure whether the user's wording will match the source text or not.",
    inputSchema: {
      query: z.string(),
      k: z.number().int().positive().max(50).optional(),
      root: z.string().optional(),
    },
  },
  async ({ query, k, root }) => {
    try {
      const hits = await hybridSearch(db, query, k ?? 10, root ? resolve(root) : undefined);
      return textResult(JSON.stringify({ hits }, null, 2));
    } catch (err) {
      return errorResult(
        `hybrid_search failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
);

server.registerTool(
  "list_files",
  {
    description:
      "List indexed files whose relpath matches a glob (e.g. '**/*.md'). Returns absolute paths.",
    inputSchema: {
      pattern: z.string().describe("Glob pattern matched against the relpath (e.g. '**/*.md')."),
      root: z.string().optional(),
    },
  },
  async ({ pattern, root }) => {
    try {
      const files = listIndexedFiles(db, pattern, root ? resolve(root) : undefined);
      return textResult(JSON.stringify({ files }, null, 2));
    } catch (err) {
      return errorResult(`list_files failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
);

server.registerTool(
  "read_file",
  {
    description:
      "Return the contents of a file. For .docx, the body is rendered to markdown unless asMarkdown is false.",
    inputSchema: {
      path: z.string(),
      asMarkdown: z.boolean().optional(),
    },
  },
  async ({ path, asMarkdown }) => {
    try {
      const text = await readFileForTool(path, asMarkdown);
      return textResult(text);
    } catch (err) {
      return errorResult(
        `read_file failed for ${path}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
);

server.registerTool(
  "reindex",
  {
    description:
      "Force a fresh walk + incremental re-index. With `root`, only that root is re-walked; without, all registered roots are re-walked.",
    inputSchema: {
      root: z.string().optional(),
    },
  },
  async ({ root }) => {
    try {
      const stats = root ? [await indexRoot(db, resolve(root))] : await indexAllRoots(db);
      return textResult(JSON.stringify({ runs: stats }, null, 2));
    } catch (err) {
      return errorResult(`reindex failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
