import { EMBEDDING_DIMENSIONS, QUERY_PREFIX } from "../config/limits.js";

// Token counting and embedding. The real versions use the embedding model's own
// tokenizer and weights (transformers.js). Unit tests use the fakes below, so
// they never download a model.

export interface TokenCounter {
  /** Tokens of a whole input as the model sees it, INCLUDING [CLS] and [SEP]. */
  count(text: string): number;
  /** Tokens of one whitespace-separated word, WITHOUT special tokens. */
  countWord(word: string): number;
}

export interface Embedder {
  readonly model: string;
  /** Embeds document texts (NO query prefix). Returns one normalized vector per text. */
  embedDocuments(texts: string[]): Promise<number[][]>;
  /** Embeds a user question WITH the model's query prefix (exactly once). */
  embedQuery(question: string): Promise<number[]>;
}

/** The text the model sees for a question: the query prefix, then the question. */
export function queryInput(question: string): string {
  return `${QUERY_PREFIX}${question}`;
}

/**
 * The model's tokenizer splits on whitespace first and then works word by word
 * (BERT WordPiece), so the token count of a text equals 2 special tokens plus
 * the sum of its words' counts. The chunkers use countWord to plan chunks and
 * count() to check every finished chunk.
 */
abstract class MemoTokenCounter implements TokenCounter {
  private readonly memo = new Map<string, number>();
  protected abstract rawCountWord(word: string): number;
  abstract count(text: string): number;
  countWord(word: string): number {
    let n = this.memo.get(word);
    if (n === undefined) {
      n = this.rawCountWord(word);
      this.memo.set(word, n);
    }
    return n;
  }
}

/** Fake tokenizer for tests: each run of letters/digits is 1 token, each other symbol is 1 token. */
export class FakeTokenCounter extends MemoTokenCounter {
  protected rawCountWord(word: string): number {
    return (word.match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? []).length;
  }
  count(text: string): number {
    return 2 + text.split(/\s+/).filter(Boolean).reduce((sum, w) => sum + this.countWord(w), 0);
  }
}

/** Fake embedder for tests: a deterministic 384-number unit vector from the text. Counts its calls. */
export class FakeEmbedder implements Embedder {
  readonly model = "fake-embedder";
  embeddedTexts = 0;
  /** Every text this embedder was asked to embed, in order (for tests). */
  readonly inputs: string[] = [];
  async embedQuery(question: string): Promise<number[]> {
    return (await this.embedDocuments([queryInput(question)]))[0]!;
  }
  async embedDocuments(texts: string[]): Promise<number[][]> {
    this.embeddedTexts += texts.length;
    this.inputs.push(...texts);
    return texts.map((text) => {
      const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
      for (let i = 0; i < text.length; i += 1) v[(text.charCodeAt(i) * 31 + i) % EMBEDDING_DIMENSIONS]! += 1;
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
      return v.map((x) => x / norm);
    });
  }
}

type Transformers = typeof import("@huggingface/transformers");

async function loadTransformers(cacheDir: string | undefined, allowDownload = true): Promise<Transformers> {
  const transformers = await import("@huggingface/transformers");
  if (cacheDir) transformers.env.cacheDir = cacheDir;
  // false in the Docker image: use only the model baked in at build time.
  transformers.env.allowRemoteModels = allowDownload;
  return transformers;
}

/** The real tokenizer of the embedding model (small download, cached in MODEL_CACHE_DIR). */
export class TransformersTokenCounter extends MemoTokenCounter {
  private constructor(private readonly tokenizer: { encode: (text: string, options?: { add_special_tokens?: boolean }) => number[] }) {
    super();
  }
  static async create(model: string, cacheDir?: string): Promise<TransformersTokenCounter> {
    const { AutoTokenizer } = await loadTransformers(cacheDir);
    const tokenizer = await AutoTokenizer.from_pretrained(model);
    return new TransformersTokenCounter(tokenizer as never);
  }
  protected rawCountWord(word: string): number {
    return this.tokenizer.encode(word, { add_special_tokens: false }).length;
  }
  count(text: string): number {
    return this.tokenizer.encode(text).length;
  }
}

/** The real embedding model: q8 weights, CLS pooling, normalized (as in scripts/embed-probe.mjs). */
export class TransformersEmbedder implements Embedder {
  private constructor(
    readonly model: string,
    private readonly extractor: (texts: string[], options: object) => Promise<{ tolist: () => number[][] }>,
  ) {}
  static async create(model: string, cacheDir?: string, allowDownload = true): Promise<TransformersEmbedder> {
    const { pipeline } = await loadTransformers(cacheDir, allowDownload);
    const extractor = await pipeline("feature-extraction", model, { dtype: "q8" });
    return new TransformersEmbedder(model, extractor as never);
  }
  async embedQuery(question: string): Promise<number[]> {
    return (await this.embedDocuments([queryInput(question)]))[0]!;
  }
  async embedDocuments(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const output = await this.extractor(texts, { pooling: "cls", normalize: true });
    return output.tolist();
  }
}
