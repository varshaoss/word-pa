// Convert FinanceBench PDFs to markdown so files-MCP can index them.
//
// Uses pdf-parse v2's PDFParse.getText() for page-wise extraction so we can
// inject `<!-- page N -->` markers — the agent (and the FinanceBench grader)
// can reference page numbers the same way the dataset's `evidence_page_num`
// does.
//
// Run: bun run scripts/convert-financebench-pdfs.ts
//
// Idempotent — skips files whose .md companion is newer than the source PDF.

import { readdir, stat, writeFile } from "node:fs/promises";
import { resolve, basename } from "node:path";
import { PDFParse } from "pdf-parse";

const DOCS_DIR = resolve("evals/benchmarks/financebench/docs");

async function convertOne(pdfPath: string): Promise<{ pages: number; outBytes: number }> {
  const buf = await Bun.file(pdfPath).arrayBuffer();
  const parser = new PDFParse({ data: new Uint8Array(buf) });
  const result = await parser.getText();
  const pages = result.pages
    .map((p) => `<!-- page ${p.num} -->\n\n${p.text.trim()}`)
    .join("\n\n");
  const md = pages.replace(/\r\n/g, "\n").replace(/\n{4,}/g, "\n\n\n");
  const outPath = pdfPath.replace(/\.pdf$/i, ".md");
  await writeFile(outPath, md, "utf8");
  return { pages: result.pages.length, outBytes: md.length };
}

async function main() {
  const entries = (await readdir(DOCS_DIR)).filter((f) => f.endsWith(".pdf"));
  if (entries.length === 0) {
    console.log(`no PDFs found in ${DOCS_DIR}`);
    return;
  }
  for (const f of entries) {
    const pdfPath = resolve(DOCS_DIR, f);
    const mdPath = pdfPath.replace(/\.pdf$/i, ".md");
    let skip = false;
    try {
      const [pdfStat, mdStat] = await Promise.all([stat(pdfPath), stat(mdPath)]);
      if (mdStat.mtimeMs >= pdfStat.mtimeMs) skip = true;
    } catch {
      /* md doesn't exist yet — proceed */
    }
    if (skip) {
      console.log(`skip ${basename(f)} (md is up to date)`);
      continue;
    }
    process.stdout.write(`converting ${basename(f)} ... `);
    const t0 = Date.now();
    const { pages, outBytes } = await convertOne(pdfPath);
    console.log(`${pages} pages, ${(outBytes / 1024).toFixed(0)}kb, ${Date.now() - t0}ms`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
