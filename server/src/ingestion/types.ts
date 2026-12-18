// Shared types for the ingestion pipeline.

/** One line of source text and where it came from. page is null for Markdown. */
export type SourceLine = {
  text: string;
  page: number | null;
  /** Position of the line in the whole loaded document (0-based), used to prove ToC skipping. */
  index: number;
};

export type LoadedDocument = {
  pageCount: number | null;
  lines: SourceLine[];
};

/** Which group a provision belongs to, used for the per-instrument counts. */
export type InstrumentGroup =
  | "evidence-act"
  | "mca-act"
  | "mca-schedules"
  | "mca-rules"
  | "mca-rules-schedules"
  | "test";

/** One citable unit of law: a section, a rule, a schedule (or schedule paragraph group), a form. */
export type Provision = {
  /** Instrument name used in every citation label, e.g. "Evidence Act 2011". */
  instrument: string;
  group: InstrumentGroup;
  /** Short reference without the instrument, e.g. "s.84", "Order V r.15", "First Schedule". */
  ref: string;
  /** Full citation label, e.g. "Evidence Act 2011, s.84". Always contains the instrument name. */
  label: string;
  /** Heading of the provision, e.g. "Admissibility of statements in document produced by computers." */
  heading: string;
  /** Extra context, e.g. { part: "PART V – DOCUMENTARY EVIDENCE", crossHeading: "..." }. */
  context: Record<string, string>;
  /** Body lines (not including the heading line). */
  lines: SourceLine[];
  /** The heading line as it appears in the source, e.g. "84. Admissibility of ...". */
  headingLine?: SourceLine;
};

export type LineRange = { start: number; end: number; reason: string };

export type ParseResult = {
  provisions: Provision[];
  /** Line ranges that are not law text and must never become chunks. */
  skipped: LineRange[];
  /** Number of lines inside tables of contents ("Arrangement of Sections/Rules"). */
  tocLinesSkipped: number;
  /** Numbering gaps the parser noticed, e.g. "s.46 not found; jumped to s.47". */
  anomalies: string[];
  /** Body lines that came before the first provision and were not skipped on purpose. */
  orphanLines: number;
};

export type Strategy = "fixed" | "structure";

export type ChunkDraft = {
  strategy: Strategy;
  ordinal: number;
  page: number | null;
  section: string | null;
  citationLabel: string;
  text: string;
  tokenCount: number;
  metadata: {
    instrument: string;
    group: InstrumentGroup;
    refs: string[];
    pages: number[];
    lineRange: [number, number];
    /** Exact source lines used, as runs of consecutive line indexes [first, last]. */
    lineRuns: [number, number][];
    heading?: string;
    context?: Record<string, string>;
    part?: number;
    parts?: number;
    split?: boolean;
    overlapTokens?: number;
  };
};
