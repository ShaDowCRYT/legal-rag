// Fixed facts about the embedding model (from its model card and config files:
// https://huggingface.co/Snowflake/snowflake-arctic-embed-s).

export const DEFAULT_EMBEDDING_MODEL = "Snowflake/snowflake-arctic-embed-s";

/** The model reads at most 512 tokens (max_seq_length) and silently drops the rest. */
export const MODEL_MAX_TOKENS = 512;

/** The tokenizer adds [CLS] at the start and [SEP] at the end of every input. */
export const SPECIAL_TOKENS = 2;

/** Vector size of snowflake-arctic-embed-s. */
export const EMBEDDING_DIMENSIONS = 384;

/** For questions only (Phase 2). Documents get NO prefix. */
export const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

/** PROVISIONAL similarity threshold, chosen from the retrieval-proof data (see ARCHITECTURE.md). */
export const DEFAULT_SIMILARITY_THRESHOLD = 0.6;
