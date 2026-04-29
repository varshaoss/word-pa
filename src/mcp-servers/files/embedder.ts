import { pipeline, env, type FeatureExtractionPipeline } from "@xenova/transformers";
import { join, resolve } from "node:path";

const PRIMARY_ROOT = resolve(process.env.WORD_PA_PRIMARY_ROOT ?? process.cwd());
const MODEL_NAME = process.env.EMBEDDING_MODEL ?? "Xenova/bge-small-en-v1.5";

env.cacheDir = join(PRIMARY_ROOT, ".word-pa", "models");
env.allowLocalModels = false;

export const EMBEDDING_DIM = 384;

let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractorPromise) {
    // Throttle download chatter to 10% buckets per file. Stdout is reserved for
    // the MCP framing, so all progress goes to stderr.
    const lastBucket = new Map<string, number>();
    extractorPromise = pipeline("feature-extraction", MODEL_NAME, {
      progress_callback: (p: { status: string; file?: string; progress?: number }) => {
        if (p.status === "progress" && p.file) {
          const pct = Math.floor(p.progress ?? 0);
          const bucket = Math.floor(pct / 10) * 10;
          if (lastBucket.get(p.file) !== bucket) {
            lastBucket.set(p.file, bucket);
            process.stderr.write(`[embedder] ${p.file}: ${bucket}%\n`);
          }
        } else if (p.status === "ready") {
          process.stderr.write(`[embedder] model ready: ${MODEL_NAME}\n`);
        }
      },
    }) as Promise<FeatureExtractionPipeline>;
  }
  return extractorPromise;
}

export async function embed(texts: string[]): Promise<Float32Array[]> {
  if (texts.length === 0) return [];
  const ex = await getExtractor();
  const out: Float32Array[] = [];
  for (const t of texts) {
    const r = await ex(t, { pooling: "mean", normalize: true });
    // r.data is a Float32Array of length EMBEDDING_DIM for a single input.
    out.push(new Float32Array(r.data as Float32Array));
  }
  return out;
}

export async function embedQuery(query: string): Promise<Float32Array> {
  const [v] = await embed([query]);
  return v;
}

export const embedderInfo = {
  model: MODEL_NAME,
  dim: EMBEDDING_DIM,
  cacheDir: env.cacheDir,
};
