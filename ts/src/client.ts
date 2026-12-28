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

  private async req<T>(method: "GET" | "POST", path: string, body?: Json | FormData, extra?: Record<string, string>): Promise<T> {
    const headers: Record<string, string> = { ...extra, authorization: `Bearer ${this.key}` };
    let payload: string | FormData | undefined;
    if (body instanceof FormData) payload = body;
    else if (method === "POST") {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body ?? {});
    }
    return (await requestJson(this.f, this.base + path, { method, headers, body: payload })).body as T;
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
