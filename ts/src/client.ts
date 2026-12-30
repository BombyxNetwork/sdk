import { type Fetch, HttpError, type Json, formatBomx, requestJson, trimBase } from "./http.js";
import type { U64 } from "./tx.js";
import { BombyxError } from "./bytes.js";

/** Metadata for an uploaded or generated JSONL file. */
export interface FileObject {
  /** File identifier. */
  id: string;
  /** OpenAI-compatible object discriminator. */
  object: "file";
  /** File size in bytes. */
  bytes: number;
  /** Creation time as Unix seconds. */
  created_at: number;
  /** Filename reported by the service. */
  filename: string;
  /** Intended file use, such as batch. */
  purpose: string;
  /** Current lifecycle status. */
  status?: string;
  /** Additional file attributes returned by the service. */
  [k: string]: unknown }
/** An available AI model and its BOMX service metadata. */
export interface ModelObject {
  /** Model identifier. */
  id: string;
  /** OpenAI-compatible object discriminator. */
  object: "model";
  /** Creation time as Unix seconds. */
  created: number;
  /** Model owner reported by the service. */
  owned_by: string;
  /** BOMX-specific model and service metadata. */
  bombyx: Json }
/** An estimated batch price, with max_price expressed as decimal atoms. */
export interface Quote {
  /** OpenAI-compatible object discriminator. */
  object: "quote";
  /** AI model identifier. */
  model: string;
  /** Model manifest identifier. */
  manifest: string;
  /** Number of JSONL request lines. */
  lines: number;
  /** Number of micro-batches in the quote. */
  micro_batches: number;
  /** Number of input tokens. */
  input_tokens: number;
  /** Maximum requested output-token count. */
  max_output_tokens: number;
  /** Maximum price in decimal atoms. */
  max_price: U64;
  /** Amount unit; atom denotes the smallest BOMX unit. */
  unit: "atom";
}
/** An OpenAI-compatible batch lifecycle status. */
export type BatchStatus = "validating" | "in_progress" | "finalizing" | "completed" | "failed" | "expired" | "cancelling" | "cancelled";
/**
 * An OpenAI-compatible batch record with AI service order and metering details.
 * Timestamps are Unix seconds; amount fields are decimal strings in atoms, with 1 BOMX = 100 000 000 atoms.
 */
export interface Batch {
  /** Batch identifier. */
  id: string;
  /** OpenAI-compatible object discriminator. */
  object: "batch";
  /** API endpoint used for batch requests. */
  endpoint: string;
  /** Batch-level errors, or null when absent. */
  errors: {
  /** Service errors associated with this batch. */
  data: {
  /** Service error code. */
  code: string;
  /** Human-readable service error description. */
  message?: string }[] } | null;
  /** Uploaded input JSONL file ID. */
  input_file_id: string;
  /** Requested batch completion window. */
  completion_window: string;
  /** Current lifecycle status. */
  status: BatchStatus;
  /** Output JSONL file ID, or null when unavailable. */
  output_file_id: string | null;
  /** Error JSONL file ID, or null when unavailable. */
  error_file_id: string | null;
  /** Creation time as Unix seconds. */
  created_at: number;
  /** Time this state began as Unix seconds, or null before it is reached. */
  in_progress_at: number | null;
  /** Batch expiry time as Unix seconds. */
  expires_at: number;
  /** Time this state began as Unix seconds, or null before it is reached. */
  finalizing_at: number | null;
  /** Time this state began as Unix seconds, or null before it is reached. */
  completed_at: number | null;
  /** Time this state began as Unix seconds, or null before it is reached. */
  failed_at: number | null;
  /** Time this state began as Unix seconds, or null before it is reached. */
  expired_at: number | null;
  /** Time this state began as Unix seconds, or null before it is reached. */
  cancelling_at: number | null;
  /** Time this state began as Unix seconds, or null before it is reached. */
  cancelled_at: number | null;
  /** Total, completed, and failed request counts. */
  request_counts: {
  /** Total request count. */
  total: number;
  /** Number of completed requests. */
  completed: number;
  /** Number of failed requests. */
  failed: number };
  /** Caller-supplied metadata returned by the service. */
  metadata: {
    /** Values keyed by caller-defined metadata names. */
    [k: string]: Json
  } | null;
  /** AI service order progress, pricing, and metering details. */
  bombyx: {
    /** AI service order processing phase. */
    phase: string;
  /** AI service order ID, or null before one is assigned. */
  order: string | null;
  /** AI model identifier. */
  model: string;
  /** Model manifest identifier. */
  manifest: string;
  /** Maximum price in decimal atoms. */
  max_price: U64;
  /** Quoted amount in decimal atoms. */
  quote: U64;
  /** Measured usage cost in decimal atoms. */
  metered: U64;
    /** Per-micro-batch line ranges, sequence numbers, and amounts. */
    micro_batches: {
  /** Input line range as [start, exclusive end]. */
  lines: [number, number];
  /** AI service order sequence number, or null before authorization. */
  seq: number | null;
  /** Quoted amount in decimal atoms. */
  quote: U64;
  /** Measured cost in decimal atoms, or null before metering. */
  metered: U64 | null }[];
  /** Latest service error message, or null. */
  last_error: string | null;
  };
}
/**
 * A preview of the micro-batch awaiting customer acceptance.
 * Amounts are decimal strings in atoms; deliver_by is a block height.
 */
export interface BatchReview {
  /** OpenAI-compatible object discriminator. */
  object: "batch.review";
  /** Batch identifier. */
  batch_id: string;
  /** AI service order ID. */
  order: string;
  /** AI service order sequence number. */
  seq: number;
  /** Index of the micro-batch under review. */
  micro_batch: number;
  /** Input line range for the reviewed micro-batch. */
  lines: {
  /** First line in the reviewed input range. */
  start: number;
  /** Exclusive end of the reviewed input range. */
  end: number };
  /** Total, completed, and failed request counts. */
  request_counts: {
  /** Total request count. */
  total: number;
  /** Number of completed requests. */
  completed: number;
  /** Number of failed requests. */
  failed: number };
  /** Number of input tokens. */
  input_tokens: number;
  /** Number of output tokens. */
  output_tokens: number;
  /** Measured usage cost in decimal atoms. */
  metered: U64;
  /** Preauthorized price for this micro-batch in decimal atoms. */
  authorized_price: U64;
  /** Cumulative amount to be signed in the receipt, in decimal atoms. */
  receipt_cumulative: U64;
  /** Last delivery block height. */
  deliver_by: number;
  /** Amount unit; atom denotes the smallest BOMX unit. */
  unit: "atom";
}
/** Amounts committed and available for refund in an open AI service order, in decimal atoms. */
export interface BillingOpenOrder {
  /** AI service order ID. */
  order: string;
  /** Whether the AI service order remains open. */
  open: true;
  /** Whether the service has stopped assigning new work to this order. */
  retired: boolean;
  /** AI service order budget in decimal atoms. */
  budget: U64;
  /** Amount already settled in decimal atoms. */
  settled: U64;
  /** Authorized amount that may still settle, in decimal atoms. */
  authorized_unsettled: U64;
  /** Budget not committed to settlement, in decimal atoms. */
  refundable: U64;
  /** Whether this order is involved in a dispute. */
  disputing: boolean }
/**
 * An AI service order’s closing amounts and transaction details, when available from the explorer.
 * Amounts are decimal strings in atoms.
 */
export interface BillingClosedOrder {
  /** AI service order ID. */
  order: string;
  /** Whether the AI service order remains open. */
  open: false;
  /** AI service order budget in decimal atoms. */
  budget?: U64;
  /** Amount already settled in decimal atoms. */
  settled?: U64;
  /** Budget returned to the customer in decimal atoms. */
  refunded?: U64;
  /** Cumulative bond penalty paid to the customer in decimal atoms. */
  penalty_received?: U64;
  /** Block height of the closing transaction. */
  closed_height?: number;
  /** Closing transaction ID, or null if unavailable. */
  closing_txid?: string | null;
  /** Reason closing-history details could not be obtained. */
  history_error?: string;
}
/** Customer wallet, open-order, and batch billing totals in decimal atoms. */
export interface Billing {
  /** OpenAI-compatible object discriminator. */
  object: "billing";
  /** Amount unit; atom denotes the smallest BOMX unit. */
  unit: "atom";
  /** Spendable customer wallet balance in decimal atoms. */
  wallet: U64;
  /** Amount already settled in decimal atoms. */
  settled: U64;
  /** Authorized amount that may still settle, in decimal atoms. */
  authorized_unsettled: U64;
  /** Budget not committed to settlement, in decimal atoms. */
  refundable: U64;
  /** Open and closed AI service order billing records. */
  orders: (BillingOpenOrder | BillingClosedOrder)[];
  /** Per-batch billing records. */
  batches: {
  /** Batch identifier. */
  batch: string;
  /** Current lifecycle status. */
  status: BatchStatus;
  /** Quoted amount in decimal atoms. */
  quote: U64;
  /** Measured usage cost in decimal atoms. */
  metered: U64 }[];
}
/** An OpenAI-compatible list response with optional pagination cursors. */
export interface List<T> {
  /** OpenAI-compatible object discriminator. */
  object: "list";
  /** Items in this response page. */
  data: T[];
  /** Whether more entries are available. */
  has_more?: boolean;
  /** First item ID in this page, or null for an empty page. */
  first_id?: string | null;
  /** Last item ID in this page, or null for an empty page. */
  last_id?: string | null }

/** Batch endpoint of extract-article tool lines. */
export const EXTRACT_ARTICLE_ENDPOINT: string = "/v1/bombyx/tools/extract-article";
/** Endpoint of embedding batch and online requests. */
export const EMBEDDING_ENDPOINT: string = "/v1/embeddings";
/** Endpoint of rerank batch and online requests. */
export const RERANK_ENDPOINT: string = "/v1/rerank";

/** Article fields returned by the extract-article tool. */
export interface Article {
  /** Author name, or null when none was found. */
  author: string | null;
  /** Publication date as YYYY-MM-DD, or null when none was found. */
  date: string | null;
  /** Main text; empty when the page has no article body. */
  text: string;
  /** Headline, or null when none was found. */
  title: string | null }

/** Successful extract-article result body. */
export interface ArticleResult {
  /** Confidence that all four fields are right, 0..=1000. */
  confidence: number;
  /** Whether the line went to the fallback model. */
  escalated: boolean;
  /** Raw fallback model answer, present only when escalated. */
  fallback_content?: string;
  /** Extracted article. */
  output: Article;
  /** Tool name, always extract-article. */
  tool: "extract-article" }

/**
 * Builds one JSONL input line for the extract-article tool, without the trailing newline.
 * @example
 * ```ts
 * const input = pages.map((p, i) => extractArticleLine({ customId: `p${i}`, model: "webx-1", html: p.html, url: p.url })).join("\n") + "\n";
 * const file = await client.uploadFile(input);
 * await client.createBatch({ inputFileId: file.id, endpoint: EXTRACT_ARTICLE_ENDPOINT });
 * ```
 * @param o - Line custom ID, tool model name, page HTML, optional page URL used as a feature only, and optional escalate flag (the service defaults it to true) that allows the fallback model for low-confidence lines.
 * @returns The line as compact JSON text.
 * @throws BombyxError if customId, model or html is empty, or url is empty or longer than 2048 characters.
 */
export function extractArticleLine(o: {
  /** Caller ID copied to the result line. */
  customId: string;
  /** Tool model name, such as webx-1. */
  model: string;
  /** Page HTML. */
  html: string;
  /** Page URL, 1..=2048 characters; never fetched. */
  url?: string;
  /** Whether low-confidence lines may go to the fallback model. */
  escalate?: boolean }): string {
  if (!o.customId || !o.model || !o.html) throw new BombyxError("format", "customId, model and html must be non-empty");
  const body: { [k: string]: Json } = { model: o.model, html: o.html };
  if (o.url !== undefined) {
    const n = [...o.url].length;
    if (n < 1 || n > 2048) throw new BombyxError("range", "url must be 1..=2048 characters");
    body.url = o.url;
  }
  if (o.escalate !== undefined) body.escalate = o.escalate;
  return JSON.stringify({ custom_id: o.customId, method: "POST", url: EXTRACT_ARTICLE_ENDPOINT, body });
}

/** Batch statuses that stop waitBatch polling. */
export const BATCH_FINAL: readonly BatchStatus[] = ["completed", "failed", "expired", "cancelled"];

/** A chat message sent to or returned from `/v1/chat/completions`. */
export interface ChatMessage {
  /** Message role. */
  role: "system" | "user" | "assistant";
  /** Message text content. */
  content: string }

/** Bombyx-specific per-request controls for `/v1/chat/completions`. */
export interface ChatBombyxOptions {
  /** Plain-share policy (`"allow"` or `"forbid"`). */
  plainShares?: "allow" | "forbid";
  /** Maximum spend cap in bigint atoms; serialized as BOMX text. */
  maxPrice?: bigint;
  /** End-to-end wait timeout in seconds (5..=600). */
  timeoutSecs?: number }

/** Parameters for online chat completions (`POST /v1/chat/completions`). */
export interface ChatCompletionRequest {
  /** Target model identifier. */
  model: string;
  /** Conversation messages. */
  messages: ChatMessage[];
  /** Optional maximum generated token count. */
  maxTokens?: number;
  /** Optional sampling temperature. */
  temperature?: number;
  /** Optional nucleus sampling top_p. */
  topP?: number;
  /** Optional deterministic RNG seed. */
  seed?: number;
  /** Optional stop sequences. */
  stop?: string[];
  /** Optional Bombyx settlement and privacy options. */
  bombyx?: ChatBombyxOptions;
  /** Optional abort signal. */
  signal?: AbortSignal }

/** Token usage counts returned by `/v1/chat/completions`. */
export interface ChatUsage {
  /** Prompt token count. */
  prompt_tokens: number;
  /** Completion token count. */
  completion_tokens: number;
  /** Total token count. */
  total_tokens: number }

/** Bombyx settlement metadata attached to a completed chat response. */
export interface ChatBombyxMeta {
  /** Underlying micro-batch identifier. */
  batch_id: string;
  /** Order ID, or null if not yet bound. */
  order: string | null;
  /** Order micro-batch sequence number, or null. */
  seq: number | null;
  /** Metered cost in decimal atoms. */
  metered_atoms: U64 }

/** Non-streaming OpenAI-compatible chat completion response. */
export interface ChatCompletion {
  /** Completion identifier (`chatcmpl-...`). */
  id: string;
  /** OpenAI-compatible object discriminator. */
  object: "chat.completion";
  /** Creation time as Unix seconds. */
  created: number;
  /** Model identifier. */
  model: string;
  /** Generated choices. */
  choices: {
    /** Choice index. */
    index: number;
    /** Assistant reply message. */
    message: ChatMessage;
    /** Stop reason, such as `stop` or `length`. */
    finish_reason: string | null }[];
  /** Token usage statistics. */
  usage?: ChatUsage;
  /** Bombyx settlement metadata. */
  bombyx?: ChatBombyxMeta }

/** One Server-Sent Events chunk from streaming `/v1/chat/completions`. */
export interface ChatCompletionChunk {
  /** Completion identifier (`chatcmpl-...`). */
  id: string;
  /** OpenAI-compatible object discriminator. */
  object: "chat.completion.chunk";
  /** Creation time as Unix seconds. */
  created: number;
  /** Model identifier. */
  model: string;
  /** Incremental choice deltas. */
  choices: {
    /** Choice index. */
    index: number;
    /** Incremental message delta. */
    delta: {
      /** Role announced in the opening chunk. */
      role?: "assistant";
      /** Incremental UTF-8 text fragment. */
      content?: string };
    /** Non-null on the terminal chunk. */
    finish_reason: string | null }[];
  /** Token usage statistics on the terminal chunk. */
  usage?: ChatUsage;
  /** Bombyx settlement metadata on the terminal chunk. */
  bombyx?: ChatBombyxMeta }

/** Parameters for online embeddings (`POST /v1/embeddings`). */
export interface EmbeddingRequest {
  /** Target embedding model identifier. */
  model: string;
  /** Single input string or array of 1..=128 strings. */
  input: string | string[];
  /** Optional encoding format (`"float"` or `"int8"`). */
  encodingFormat?: "float" | "int8";
  /** Optional Bombyx settlement and privacy options. */
  bombyx?: ChatBombyxOptions;
  /** Optional abort signal. */
  signal?: AbortSignal }

/** Online OpenAI-compatible embeddings response. */
export interface EmbeddingResponse {
  /** OpenAI-compatible object discriminator. */
  object: "list";
  /** Model identifier. */
  model: string;
  /** Ordered embedding items. */
  data: {
    /** Object discriminator. */
    object: "embedding";
    /** Input index. */
    index: number;
    /** Vector values (floats or int8 integers). */
    embedding: number[] }[];
  /** Token usage statistics. */
  usage?: {
    /** Prompt token count. */
    prompt_tokens: number;
    /** Total token count. */
    total_tokens: number };
  /** Bombyx settlement metadata. */
  bombyx?: ChatBombyxMeta }

/** Parameters for online reranking (`POST /v1/rerank`). */
export interface RerankRequest {
  /** Target rerank model identifier. */
  model: string;
  /** Search query text. */
  query: string;
  /** Non-empty array of candidate documents. */
  documents: string[];
  /** Optional maximum number of top results returned. */
  topN?: number;
  /** Optional Bombyx settlement and privacy options. */
  bombyx?: ChatBombyxOptions;
  /** Optional abort signal. */
  signal?: AbortSignal }

/** Online rerank response ordered by descending relevance score. */
export interface RerankResponse {
  /** OpenAI-compatible object discriminator. */
  object: "list";
  /** Model identifier. */
  model: string;
  /** Ranked candidate entries. */
  results: {
    /** Original document index. */
    index: number;
    /** Relevance score. */
    relevance_score: number }[];
  /** Token usage statistics. */
  usage?: {
    /** Total input token count across all candidate pairs. */
    total_tokens: number };
  /** Bombyx settlement metadata. */
  bombyx?: ChatBombyxMeta }

/**
 * Builds one JSONL input line for `/v1/embeddings`, without the trailing newline.
 * @param o - Caller customId, model name, input text(s), and optional encodingFormat.
 * @returns Compact JSON text for one batch line.
 * @throws BombyxError if customId, model, or input array is empty.
 */
export function embeddingLine(o: {
  /** Caller ID copied to the result line. */
  customId: string;
  /** Embedding model name. */
  model: string;
  /** Input string or non-empty array of strings. */
  input: string | string[];
  /** Optional encoding format (`"float"` or `"int8"`). */
  encodingFormat?: "float" | "int8" }): string {
  if (!o.customId || !o.model || (Array.isArray(o.input) && o.input.length === 0)) {
    throw new BombyxError("format", "customId, model and non-empty input are required");
  }
  const body: { [k: string]: Json } = { model: o.model, input: o.input };
  if (o.encodingFormat !== undefined) body.encoding_format = o.encodingFormat;
  return JSON.stringify({ custom_id: o.customId, method: "POST", url: EMBEDDING_ENDPOINT, body });
}

/**
 * Builds one JSONL input line for `/v1/rerank`, without the trailing newline.
 * @param o - Caller customId, model name, query, candidate documents, and optional topN.
 * @returns Compact JSON text for one batch line.
 * @throws BombyxError if customId, model, or documents is empty, or topN is out of range.
 */
export function rerankLine(o: {
  /** Caller ID copied to the result line. */
  customId: string;
  /** Rerank model name. */
  model: string;
  /** Query string. */
  query: string;
  /** Non-empty array of candidate documents. */
  documents: string[];
  /** Optional top_n in 1..=documents.length. */
  topN?: number }): string {
  if (!o.customId || !o.model || o.documents.length === 0) {
    throw new BombyxError("format", "customId, model and non-empty documents are required");
  }
  if (o.topN !== undefined && (!Number.isInteger(o.topN) || o.topN < 1 || o.topN > o.documents.length)) {
    throw new BombyxError("range", `topN must be in 1..=${o.documents.length}`);
  }
  const body: { [k: string]: Json } = { model: o.model, query: o.query, documents: o.documents };
  if (o.topN !== undefined) body.top_n = o.topN;
  return JSON.stringify({ custom_id: o.customId, method: "POST", url: RERANK_ENDPOINT, body });
}

function bombyxMeta(bx?: ChatBombyxOptions): { [k: string]: Json } | undefined {
  if (!bx) return undefined;
  const out: { [k: string]: Json } = {};
  if (bx.plainShares !== undefined) out.plain_shares = bx.plainShares;
  if (bx.maxPrice !== undefined) out.max_price = formatBomx(bx.maxPrice);
  if (bx.timeoutSecs !== undefined) out.timeout_secs = bx.timeoutSecs;
  return Object.keys(out).length ? out : undefined;
}

function chatBody(o: ChatCompletionRequest, stream: boolean): { [k: string]: Json } {
  const b: { [k: string]: Json } = {
    model: o.model,
    messages: o.messages.map((m) => ({ role: m.role, content: m.content })),
    stream,
  };
  if (o.maxTokens !== undefined) b.max_tokens = o.maxTokens;
  if (o.temperature !== undefined) b.temperature = o.temperature;
  if (o.topP !== undefined) b.top_p = o.topP;
  if (o.seed !== undefined) b.seed = o.seed;
  if (o.stop !== undefined) b.stop = o.stop;
  if (o.bombyx) {
    const bx: { [k: string]: Json } = {};
    if (o.bombyx.plainShares !== undefined) bx.plain_shares = o.bombyx.plainShares;
    if (o.bombyx.maxPrice !== undefined) bx.max_price = formatBomx(o.bombyx.maxPrice);
    if (o.bombyx.timeoutSecs !== undefined) bx.timeout_secs = o.bombyx.timeoutSecs;
    if (Object.keys(bx).length) b.bombyx = bx;
  }
  return b;
}

function streamError(parsed: unknown): HttpError | null {
  if (!parsed || typeof parsed !== "object" || !("error" in parsed)) return null;
  const e = (parsed as { error: unknown }).error;
  const msg = typeof e === "string" ? e
    : e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string" ? (e as { message: string }).message
    : "stream error";
  return new HttpError(502, msg, parsed);
}

/**
 * A client for the OpenAI-compatible batch API backed by AI service orders.
 * @example
 * ```ts
 * import { BatchClient } from "@bombyx/sdk";
 * const client = new BatchClient({ url: "http://127.0.0.1:8090", apiKey: "YOUR_API_KEY" });
 * const models = await client.models();
 * console.log(models.data.map(model => model.id));
 * ```
 */
export class BatchClient {
  private readonly base: string;
  private readonly key: string;
  private readonly f: Fetch;

  /**
   * Creates a batch API client without making a request.
   * @param o - API base URL, bearer apiKey, and optional fetch implementation.
   */
  constructor(o: {
    /** Batch API base URL. */
    url: string;
    /** Bearer token for the batch API. */
    apiKey: string;
    /** Optional fetch implementation; defaults to global fetch. */
    fetch?: Fetch }) {
    this.base = trimBase(o.url);
    this.key = o.apiKey;
    this.f = o.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async req<T>(method: "GET" | "POST", path: string, body?: Json | FormData, extra?: Record<string, string>, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = { ...extra, authorization: `Bearer ${this.key}` };
    let payload: string | FormData | undefined;
    if (body instanceof FormData) payload = body;
    else if (method === "POST") {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body ?? {});
    }
    return (await requestJson(this.f, this.base + path, { method, headers, body: payload, signal })).body as T;
  }

  /**
   * Lists available AI models.
   * @returns The model list.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  models(): Promise<List<ModelObject>> { return this.req("GET", "/v1/models"); }
  /**
   * Reads metadata for one AI model.
   * @param id - Model identifier.
   * @returns The model metadata.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  model(id: string): Promise<ModelObject> { return this.req("GET", `/v1/models/${encodeURIComponent(id)}`); }

  /**
   * Uploads JSONL request data with purpose batch.
   * @param content - UTF-8 JSONL text or raw JSONL bytes; not validated locally.
   * @param filename - Uploaded filename; defaults to batch.jsonl.
   * @returns Metadata for the uploaded file.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  uploadFile(content: string | Uint8Array, filename = "batch.jsonl"): Promise<FileObject> {
    const fd = new FormData();
    fd.append("purpose", "batch");
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : Uint8Array.from(content);
    fd.append("file", new Blob([bytes], { type: "application/jsonl" }), filename);
    return this.req("POST", "/v1/files", fd);
  }
  /**
   * Lists uploaded and generated files.
   * @returns The file metadata list.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  files(): Promise<List<FileObject>> { return this.req("GET", "/v1/files"); }
  /**
   * Reads metadata for one file.
   * @param id - File identifier.
   * @returns The file metadata.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  file(id: string): Promise<FileObject> { return this.req("GET", `/v1/files/${encodeURIComponent(id)}`); }

  /**
   * Downloads a file’s raw content.
   * @param id - File identifier.
   * @returns The downloaded bytes.
   * @throws HttpError for a non-2xx response; fetch or body-reading errors if the download fails.
   */
  async fileContent(id: string): Promise<Uint8Array> {
    const r = await this.f(`${this.base}/v1/files/${encodeURIComponent(id)}/content`, { headers: { authorization: `Bearer ${this.key}` }, redirect: "error" });
    if (!r.ok) {
      const text = await r.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {}
      const m = body && typeof body === "object" && "error" in body ? (body as { error: { message?: string } }).error?.message : undefined;
      throw new HttpError(r.status, m ?? r.statusText, body);
    }
    return new Uint8Array(await r.arrayBuffer());
  }

  /**
   * Requests a price estimate for an uploaded batch input file.
   * @param inputFileId - Identifier of an uploaded JSONL input file.
   * @returns The estimated price in decimal atoms and request/token counts.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  quote(inputFileId: string): Promise<Quote> { return this.req("POST", "/v1/quotes", { input_file_id: inputFileId }); }

  /**
   * Creates a chat-completions batch with a 24-hour completion window.
   * A supplied maxPrice replaces metadata.max_price with BOMX text; the service enforces the effective spending cap.
   * @param o - Uploaded inputFileId, optional metadata, optional maxPrice in bigint atoms, and optional idempotencyKey sent unchanged in the Idempotency-Key header. Reuse the key for retries of the same request.
   * @returns The created batch record.
   * @throws BombyxError if maxPrice is outside the amount range; HttpError for API errors (including conflicting idempotency keys) or invalid JSON; fetch errors if the request fails.
   */
  createBatch(o: {
    /** Uploaded JSONL input-file identifier. */
    inputFileId: string;
    /** Optional caller metadata sent with the batch. */
    metadata?: {
      /** Values keyed by caller-defined metadata names. */
      [k: string]: Json
    };
    /** Optional batch spending cap in bigint atoms; serialized as BOMX text. */
    maxPrice?: bigint;
    /** Optional retry key sent unchanged in the Idempotency-Key header. */
    idempotencyKey?: string;
    /** Endpoint of the input lines: `/v1/chat/completions` (default) or `/v1/bombyx/tools/<tool>` for tool models. */
    endpoint?: string }): Promise<Batch> {
    const metadata: { [k: string]: Json } = { ...(o.metadata ?? {}) };
    if (o.maxPrice !== undefined) metadata.max_price = formatBomx(o.maxPrice);
    const b: { [k: string]: Json } = { input_file_id: o.inputFileId, endpoint: o.endpoint ?? "/v1/chat/completions", completion_window: "24h" };
    if (Object.keys(metadata).length) b.metadata = metadata;
    return this.req("POST", "/v1/batches", b, o.idempotencyKey !== undefined ? { "idempotency-key": o.idempotencyKey } : undefined);
  }
  /**
   * Lists batches with optional pagination.
   * @param o - Optional limit and after cursor identifying the last batch on the previous page.
   * @returns The batch list and any pagination metadata.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  batches(o: {
    /** Maximum number of batches requested. */
    limit?: number;
    /** Batch ID after which to request the next page. */
    after?: string } = {}): Promise<List<Batch>> {
    const q = [o.limit !== undefined ? `limit=${o.limit}` : "", o.after !== undefined ? `after=${encodeURIComponent(o.after)}` : ""].filter(Boolean);
    return this.req("GET", `/v1/batches${q.length ? `?${q.join("&")}` : ""}`);
  }
  /**
   * Reads the current state of a batch.
   * @param id - Batch identifier.
   * @returns The batch record.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  batch(id: string): Promise<Batch> { return this.req("GET", `/v1/batches/${encodeURIComponent(id)}`); }
  /**
   * Requests cancellation of a batch.
   * @param id - Batch identifier.
   * @returns The batch state returned by the service; cancellation need not be complete.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  cancelBatch(id: string): Promise<Batch> { return this.req("POST", `/v1/batches/${encodeURIComponent(id)}/cancel`, {}); }
  /**
   * Reads the micro-batch preview awaiting customer acceptance.
   * @param id - Batch identifier in the review phase with manual acceptance enabled.
   * @returns The acceptance preview with decimal-atom amounts.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  review(id: string): Promise<BatchReview> { return this.req("GET", `/v1/batches/${encodeURIComponent(id)}/review`); }
  /**
   * Accepts the micro-batch preview checked by the customer.
   * Requires manual acceptance; the service checks that the preview still matches.
   * @param id - Batch identifier.
   * @param seen - Reviewed order ID, sequence number, cumulative receipt amount, and metered amount from review(); amounts are decimal atoms.
   * @returns The updated batch record.
   * @throws HttpError if the preview has changed (409), the service rejects the request, or the response is invalid JSON; fetch errors if the request fails.
   */
  acceptBatch(id: string, seen: Pick<BatchReview, "order" | "seq" | "receipt_cumulative" | "metered">): Promise<Batch> {
    const { order, seq, receipt_cumulative, metered } = seen;
    return this.req("POST", `/v1/batches/${encodeURIComponent(id)}/accept`, { order, seq, receipt_cumulative, metered });
  }
  /**
   * Refuses the micro-batch preview checked by the customer.
   * Requires manual acceptance; the service checks that the preview still matches.
   * @param id - Batch identifier.
   * @param seen - Reviewed order ID, sequence number, cumulative receipt amount, and metered amount from review(); amounts are decimal atoms.
   * @returns The updated batch record.
   * @throws HttpError if the preview has changed (409), the service rejects the request, or the response is invalid JSON; fetch errors if the request fails.
   */
  disputeBatch(id: string, seen: Pick<BatchReview, "order" | "seq" | "receipt_cumulative" | "metered">): Promise<Batch> {
    const { order, seq, receipt_cumulative, metered } = seen;
    return this.req("POST", `/v1/batches/${encodeURIComponent(id)}/dispute`, { order, seq, receipt_cumulative, metered });
  }
  /**
   * Reads customer wallet, order, and batch billing totals.
   * @returns Billing amounts as decimal strings in atoms.
   * @throws HttpError if the service returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  billing(): Promise<Billing> { return this.req("GET", "/v1/billing"); }

  /**
   * Polls a batch until it reaches a terminal status or satisfies a predicate.
   * Abort and timeout checks occur after each unsuccessful status check; they do not cancel an active request or sleep.
   * @param id - Batch identifier.
   * @param o - Optional intervalMs (default 2000 milliseconds), timeoutMs (no timeout by default), abort signal, and until predicate evaluated for nonterminal batches.
   * @returns The first batch record with a terminal status or a true until result, even if it arrives after the timeout.
   * @throws The abort reason (or Error) when aborted, Error after the timeout, callback errors from until, or HttpError/fetch errors from polling.
   */
  async waitBatch(id: string, o: {
    /** Polling interval in milliseconds; defaults to 2000. */
    intervalMs?: number;
    /** Optional polling timeout in milliseconds; omitted means no timeout. */
    timeoutMs?: number;
    /** Optional abort signal, checked between unsuccessful status polls. */
    signal?: AbortSignal;
    /** Optional predicate that stops polling when true. */
    until?: (b: Batch) => boolean } = {}): Promise<Batch> {
    const deadline = o.timeoutMs === undefined ? Infinity : Date.now() + o.timeoutMs;
    for (;;) {
      const b = await this.batch(id);
      if (BATCH_FINAL.includes(b.status) || o.until?.(b)) return b;
      if (o.signal?.aborted) throw o.signal.reason ?? new Error("aborted");
      if (Date.now() >= deadline) throw new Error(`batch ${id} still ${b.status} after ${o.timeoutMs} ms`);
      await new Promise((r) => setTimeout(r, o.intervalMs ?? 2000));
    }
  }

  /**
   * Sends an online chat completion request (`POST /v1/chat/completions`, `stream: false`).
   * @param o - Model, conversation messages, optional generation settings, and optional Bombyx privacy/budget controls.
   * @returns The completed OpenAI-compatible chat response with usage and Bombyx settlement metadata.
   * @throws BombyxError if bombyx.maxPrice is out of range; HttpError for non-2xx or invalid JSON responses.
   */
  chatCompletion(o: ChatCompletionRequest): Promise<ChatCompletion> {
    return this.req("POST", "/v1/chat/completions", chatBody(o, false), undefined, o.signal);
  }

  /**
   * Streams an online chat completion over Server-Sent Events (`POST /v1/chat/completions`, `stream: true`).
   * Yields each parsed `chat.completion.chunk` until `[DONE]`.
   * @param o - Model, conversation messages, optional generation settings, and optional Bombyx privacy/budget controls.
   * @returns An async generator yielding incremental completion chunks.
   * @throws BombyxError if bombyx.maxPrice is out of range; HttpError for non-2xx responses, malformed SSE JSON, or mid-stream error events.
   */
  async *chatCompletionStream(o: ChatCompletionRequest): AsyncGenerator<ChatCompletionChunk, void, void> {
    const payload = JSON.stringify(chatBody(o, true));
    const r = await this.f(`${this.base}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.key}`,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: payload,
      redirect: "error",
      signal: o.signal,
    });
    if (!r.ok) {
      const text = await r.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {}
      const e = body && typeof body === "object" && "error" in body ? (body as { error: unknown }).error : undefined;
      const msg = typeof e === "string" ? e
        : e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string" ? (e as { message: string }).message
        : r.statusText || text.slice(0, 200);
      throw new HttpError(r.status, msg, body);
    }
    if (!r.body) throw new HttpError(r.status, "empty stream body", null);
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let dataLines: string[] = [];
    const flush = (): ChatCompletionChunk | "DONE" | null => {
      if (!dataLines.length) return null;
      const raw = dataLines.join("\n").trim();
      dataLines = [];
      if (!raw) return null;
      if (raw === "[DONE]") return "DONE";
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new HttpError(r.status, "SSE event is not JSON", raw);
      }
      const err = streamError(parsed);
      if (err) throw err;
      return parsed as ChatCompletionChunk;
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        buf += done ? decoder.decode() : decoder.decode(value, { stream: true });
        for (;;) {
          const nl = buf.indexOf("\n");
          if (nl < 0) break;
          let line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (line === "") {
            const ev = flush();
            if (ev === "DONE") return;
            if (ev) yield ev;
          } else if (line.startsWith("data:")) {
            const rest = line.slice(5);
            dataLines.push(rest.startsWith(" ") ? rest.slice(1) : rest);
          }
        }
        if (done) {
          const tail = buf.endsWith("\r") ? buf.slice(0, -1) : buf;
          if (tail.startsWith("data:")) {
            const rest = tail.slice(5);
            dataLines.push(rest.startsWith(" ") ? rest.slice(1) : rest);
          }
          const ev = flush();
          if (ev && ev !== "DONE") yield ev;
          return;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  /**
   * Sends a synchronous online embedding request (`POST /v1/embeddings`).
   * @param o - Model, input string or array of strings, optional encodingFormat, and optional Bombyx controls.
   * @returns The completed OpenAI-compatible embeddings response with Bombyx settlement metadata.
   * @throws BombyxError if bombyx.maxPrice is out of range; HttpError for non-2xx or invalid JSON responses.
   */
  embeddings(o: EmbeddingRequest): Promise<EmbeddingResponse> {
    const b: { [k: string]: Json } = { model: o.model, input: o.input };
    if (o.encodingFormat !== undefined) b.encoding_format = o.encodingFormat;
    const bx = bombyxMeta(o.bombyx);
    if (bx) b.bombyx = bx;
    return this.req("POST", EMBEDDING_ENDPOINT, b, undefined, o.signal);
  }

  /**
   * Sends a synchronous online rerank request (`POST /v1/rerank`).
   * @param o - Model, query, candidate documents, optional topN, and optional Bombyx controls.
   * @returns The completed rerank response ordered by descending relevance score.
   * @throws BombyxError if bombyx.maxPrice is out of range; HttpError for non-2xx or invalid JSON responses.
   */
  rerank(o: RerankRequest): Promise<RerankResponse> {
    const b: { [k: string]: Json } = { model: o.model, query: o.query, documents: o.documents };
    if (o.topN !== undefined) b.top_n = o.topN;
    const bx = bombyxMeta(o.bombyx);
    if (bx) b.bombyx = bx;
    return this.req("POST", RERANK_ENDPOINT, b, undefined, o.signal);
  }

  /**
   * Downloads a batch’s output and error JSONL as UTF-8 text.
   * @param b - Batch record containing output_file_id and error_file_id.
   * @returns Output and error text, with null for each absent file.
   * @throws HttpError for a non-2xx download response; fetch or body-reading errors if a download fails.
   */
  async results(b: Batch): Promise<{
    /** Downloaded output JSONL text, or null if no output file exists. */
    output: string | null;
    /** Downloaded error JSONL text, or null if no error file exists. */
    errors: string | null }> {
    const text = async (id: string | null): Promise<string | null> => (id ? new TextDecoder().decode(await this.fileContent(id)) : null);
    return { output: await text(b.output_file_id), errors: await text(b.error_file_id) };
  }
}
