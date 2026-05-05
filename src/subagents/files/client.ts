// Lifecycle for the files MCP client. The MCP server hosts a heavy ONNX
// embedding model (loaded lazily on first inference), so we keep a single
// long-lived process per app session rather than respawning per delegate
// call. The client is initialised lazily on first use; the host (src/index.ts)
// is responsible for calling disposeFilesMcp() at shutdown.

import { resolve } from "node:path";
import type { McpClientHandle } from "../../core/mcpClient";
import { spawnMcpClient } from "../../core/mcpClient";

let mcpPromise: Promise<McpClientHandle> | null = null;

export function getFilesMcp(): Promise<McpClientHandle> {
  if (!mcpPromise) {
    const primaryRoot = resolve(process.env.WORD_PA_PRIMARY_ROOT ?? process.cwd());
    mcpPromise = spawnMcpClient(
      "bun",
      ["run", "src/mcp-servers/files/server.ts"],
      "word-pa-files",
      { WORD_PA_PRIMARY_ROOT: primaryRoot }
    );
  }
  return mcpPromise;
}

export async function disposeFilesMcp(): Promise<void> {
  if (!mcpPromise) return;
  const mcp = await mcpPromise;
  mcpPromise = null;
  await mcp.close();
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

export type AddRootOutcome = { ok: true; stats: IndexStats } | { ok: false; error: string };

export async function addRoot(absPath: string): Promise<AddRootOutcome> {
  const mcp = await getFilesMcp();
  // First-use indexing pulls a quantized ONNX embedder (~30MB) and walks the
  // root: a 60s default timeout is not enough for either step on cold caches
  // or large roots, so override generously.
  const result = await mcp.callTool("add_root", { path: absPath }, { timeoutMs: 600_000 });
  const text = result.content
    .map((c: { type: string; text?: string }) => (c.type === "text" ? (c.text ?? "") : ""))
    .join("");
  if (result.isError) return { ok: false, error: text };
  try {
    return { ok: true, stats: JSON.parse(text) as IndexStats };
  } catch (err) {
    return {
      ok: false,
      error: `unparseable add_root response: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
