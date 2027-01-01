import { MAX_AMOUNT, U64_MAX, fail, fromHex, parseDec, toHex } from "./bytes.js";
import { type Network, addressToText, chainId, networkOf, parseAddress } from "./address.js";
import { type AuthFields, type AuthFile, type AuthKind, checkAuthFile, parseAuthFile } from "./auth.js";
import { programId, saltedProgramId } from "./contract.js";
import type { Hex32, Hex48, Tx, U64 } from "./tx.js";
import { type CallIntent, type Checked, type Prepared, checkCall, checkDeploy, checkPayment } from "./verify.js";
import { type Fetch, type Json, formatBomx, parseBomx, requestJson, trimBase } from "./http.js";

/** A token amount expressed as decimal atoms and BOMX text; 1 BOMX = 100 000 000 atoms. */
export interface AmountJson {
  /** Amount as a decimal string in atoms. */
  atoms: U64;
  /** Amount as BOMX text; 1 BOMX = 100 000 000 atoms. */
  bomx: string }

/** Wallet lock, address-generation, and node-connection status. */
export interface WalletStatus {
  /** Network name reported by the wallet. */
  network: string;
  /** Whether the wallet is locked. */
  locked: boolean;
  /** Whether the wallet can observe addresses but cannot sign. */
  watch_only: boolean;
  /** Automatic lock interval in seconds, or null when disabled. */
  idle_lock_secs: number | null;
  /** Latest reported node block height, or null when unavailable. */
  node_height: number | null;
  /** Whether the wallet can reach its node. */
  node_reachable: boolean;
  /** Next wallet address derivation index. */
  next_index: number;
  /** Whether explorer access is configured. */
  explorer: boolean;
}
/** Wallet balance and per-address coin totals. */
export interface WalletBalance {
  /** Combined wallet balance. */
  total: AmountJson;
  /** Next wallet address derivation index. */
  next_index: number;
  /** Per-address balances and coin counts. */
  addresses: {
  /** Wallet address derivation index. */
  index: number;
  /** Wallet address in text form. */
  address: string;
  /** Amount as a decimal string in atoms. */
  atoms: U64;
  /** Amount as BOMX text; 1 BOMX = 100 000 000 atoms. */
  bomx: string;
  /** Number of coins associated with this address. */
  coins: number }[];
}
/** Wallet transaction history and its availability. */
export interface WalletHistory {
  /** Whether transaction history is available. */
  available: boolean;
  /** Source of the returned history. */
  source?: "node";
  /** Whether the returned history was truncated. */
  truncated: boolean;
  /** Wallet transaction entries. */
  txs: {
  /** Transaction ID as 96 lowercase hex digits. */
  txid: Hex48;
  /** Confirmation block height, or null for an unconfirmed transaction. */
  height: number | null;
  /** Signed balance change as a decimal string in atoms. */
  delta_atoms: string;
  /** Signed balance change as BOMX text. */
  delta_bomx: string }[];
}
interface PreparedBase {
  /** Wallet preparation ID used to confirm the transaction. */
  id: string;
  /** Transaction ID as 96 hexadecimal digits. */
  txid: Hex48;
  /** Signed transaction encoded as hexadecimal text. */
  tx_hex: string;
  /** Hex-encoded spent outputs in signing-input order. */
  spent_hex: string[];
  /** Transaction fee in atoms and BOMX. */
  fee: AmountJson;
  /** Change returned to the wallet in atoms and BOMX. */
  change: AmountJson;
  /** Address receiving the change. */
  change_address: string;
  /** Number of funding inputs. */
  inputs: number;
  /** Total value of funding inputs in atoms and BOMX. */
  inputs_total: AmountJson;
  /** Signed transaction size in bytes. */
  size: number;
  /** Seconds remaining to confirm the transaction. */
  expires_in_secs: number;
}
/**
 * A prepared payment and the wallet summary awaiting confirmation.
 * Includes the preparation ID, signed transaction hex, spent-output hex in signing-input order, txid, fee, change, input total, input count, byte size, and expiry in seconds; amount objects contain decimal atoms and BOMX text.
 */
export type SendPrepared = PreparedBase & {
  /** Payment recipient address. */
  to: string;
  /** Payment amount in decimal atoms and BOMX text. */
  amount: AmountJson };
/**
 * A prepared contract call and the wallet summary awaiting confirmation.
 * Includes the preparation ID, signed transaction hex, spent-output hex in signing-input order, txid, fee, change, input total, input count, byte size, and expiry in seconds; amount objects contain decimal atoms and BOMX text.
 */
export type CallPrepared = PreparedBase & {
  /** Discriminator selecting the operation or authorization shape. */
  kind: "call";
  /** Amount locked by this operation, in decimal atoms and BOMX text. */
  locked: AmountJson;
  /** Address receiving refunds, or null when absent. */
  refund_address: string | null;
  /** Signing addresses reported by the wallet. */
  signers: string[];
  /** Selected funding address index, or null when no fixed address was requested. */
  from_index: number | null;
  /** Contract program ID as 64 lowercase hex digits. */
  program: Hex32;
  /** Ordered contract account references. */
  accounts: {
  /** Contract account ID as 64 lowercase hex digits. */
  id: Hex32;
  /** Whether the call may modify this account. */
  writable: boolean }[];
  /** Hex-encoded instruction data. */
  data_hex: string;
  /** Optional transfer into a contract account, or null. */
  deposit: {
  /** Zero-based index in the call’s accounts list. */
  account: number;
  /** Deposit amount in decimal atoms and BOMX text. */
  amount: AmountJson } | null;
  /** Maximum gas units permitted for execution. */
  gas_limit: number;
  /** Price in atoms per gas unit. */
  gas_price: number;
  /** Simulation result reported by the wallet. */
  simulation: Json;
};
/**
 * A prepared contract deployment and the wallet summary awaiting confirmation.
 * Includes the preparation ID, signed transaction hex, spent-output hex in signing-input order, txid, fee, change, input total, input count, byte size, and expiry in seconds; amount objects contain decimal atoms and BOMX text.
 */
export type DeployPrepared = PreparedBase & {
  /** Discriminator selecting the operation or authorization shape. */
  kind: "deploy";
  /** Amount locked by this operation, in decimal atoms and BOMX text. */
  locked: AmountJson;
  /** Address receiving refunds, or null when absent. */
  refund_address: string | null;
  /** Signing addresses reported by the wallet. */
  signers: string[];
  /** Selected funding address index, or null when no fixed address was requested. */
  from_index: number | null;
  /** Derived program ID as 64 lowercase hex digits. */
  program_id: Hex32;
  /** Wasm code length in bytes. */
  code_bytes: number };

/**
 * An AI service order authorization request using bigint atoms for amounts.
 * The `batch` kind requests a preauthorization; `seq` is the sequence number and `deliver_by` is a block height.
 */
export type AuthorizeRequest =
  | {
  /** Discriminator selecting the operation or authorization shape. */
  kind: "receipt";
  /** AI service order sequence number. */
  seq: number;
  /** Cumulative authorized amount in bigint atoms. */
  cumulative: bigint }
  | {
  /** Discriminator selecting the operation or authorization shape. */
  kind: "batch";
  /** AI service order sequence number. */
  seq: number;
  /** Cumulative authorized amount in bigint atoms. */
  cumulative: bigint;
  /** Price authorized for this micro-batch in bigint atoms. */
  price: bigint;
  /** Last delivery block height. */
  deliver_by: number;
  /** Input commitment as 96 lowercase hex digits. */
  input: Hex48 }
  | {
  /** Discriminator selecting the operation or authorization shape. */
  kind: "close";
  /** Cumulative authorized amount in bigint atoms. */
  cumulative: bigint }
  | {
  /** Discriminator selecting the operation or authorization shape. */
  kind: "start";
  /** Whether the signer acts as customer or provider. */
  role: "customer" | "provider" }
  | {
  /** Discriminator selecting the operation or authorization shape. */
  kind: "dispute";
  /** AI service order sequence number. */
  seq: number };
/** The wallet preview of an AI service order authorization, with decimal-string amounts in atoms. */
export interface AuthPreview {
  /** AI service order ID. */
  order: Hex48;
  /** Discriminator selecting the operation or authorization shape. */
  kind: AuthKind;
  /** Whether the signer acts as customer or provider. */
  role: "customer" | "provider";
  /** Signing address as 64 lowercase hex digits. */
  signer: Hex32;
  /** Other party’s address as 64 lowercase hex digits. */
  counterparty: Hex32;
  /** AI service order sequence number, or null when unused. */
  seq: number | null;
  /** Cumulative authorized amount in decimal atoms, or null when unused. */
  cumulative: U64 | null;
  /** Increase over the previously settled or authorized amount, in decimal atoms. */
  delta: U64 | null;
  /** Preauthorized price in decimal atoms, or null when unused. */
  price: U64 | null;
  /** Last delivery block height, or null when unused. */
  deliver_by: number | null;
  /** Input commitment as 96 lowercase hex digits, or null when unused. */
  input: Hex48 | null;
  /** AI service order budget in decimal atoms. */
  budget: U64;
  /** Amount already settled in decimal atoms. */
  settled: U64;
}

/** A customer application pairing with a wallet address, gateway, allowance, and expiry. */
export interface Pairing {
  /** Pairing identifier. */
  id: string;
  /** Wallet address in text form. */
  address: string;
  /** Wallet address derivation index. */
  index: number;
  /** Gateway associated with the pairing. */
  gateway: string;
  /** Pairing spending limit in decimal atoms. */
  cap: U64;
  /** Amount spent against the pairing limit in decimal atoms. */
  spent: U64;
  /** Remaining lifetime in seconds. */
  expires_in_secs: number;
  /** Number of AI service orders associated with the pairing. */
  orders: number;
}
/** A customer application request awaiting wallet approval. */
export interface PendingBridgeRequest {
  /** Pending request identifier. */
  id: string;
  /** Pairing that issued this request. */
  pairing: Pairing;
  /** Customer application request awaiting approval. */
  request: Json;
  /** Requested cost in decimal atoms. */
  cost: U64;
  /** Remaining pairing allowance in decimal atoms. */
  allowance_left: U64;
  /** Age of the pending request in seconds. */
  age_secs: number }

/** Options for checking and reviewing a prepared wallet transaction. */
export interface FlowOptions<S> {
  /** Maximum accepted transaction fee in bigint atoms. */
  maxFee?: bigint;
  /** Called after checks pass and before confirmation; return false to reject, or throw/reject to propagate an error. */
  review?: (summary: S) => boolean | Promise<boolean>;
}
/** A confirmed transaction together with its independent checks and wallet preparation. */
export interface TxResult<P> {
  /** Transaction ID as 96 lowercase hex digits. */
  txid: Hex48;
  /** Independently checked transaction and amounts. */
  checked: Checked;
  /** Wallet preparation retained for inspection. */
  prepared: P }
/** An authorization file, wallet preview, and message digest for separate signature verification. */
export interface AuthorizeResult {
  /** Parsed authorization file. */
  file: AuthFile;
  /** Original authorization-file text. */
  text: string;
  /** Wallet preview checked against the request. */
  preview: AuthPreview;
  /** Digest of the signed message for separate ML-DSA signature verification. */
  message: Uint8Array }

const mismatch = (what: string): never => fail("mismatch", `wallet summary disagrees with the transaction: ${what}`);

function amountOf(a: AmountJson | undefined, what: string): bigint {
  if (!a || typeof a !== "object") return mismatch(`${what} missing`);
  const v = parseDec(a.atoms, what, MAX_AMOUNT);
  if (parseBomx(a.bomx) !== v) mismatch(`${what}: bomx ${a.bomx} != atoms ${a.atoms}`);
  return v;
}

const same = (got: bigint, want: bigint, what: string): void => {
  if (got !== want) mismatch(`${what} shown ${got}, transaction ${want}`);
};

function checkCommon(p: PreparedBase, c: Checked, net: Network): void {
  if (p.txid !== c.txid) mismatch("txid");
  same(amountOf(p.fee, "fee"), c.fee, "fee");
  same(amountOf(p.change, "change"), c.change, "change");
  same(amountOf(p.inputs_total, "inputs_total"), c.inputsTotal, "inputs_total");
  if (p.inputs !== c.spent.length) mismatch("input count");
  if (c.changeAddress !== null && toHex(parseAddress(p.change_address, net)) !== c.changeAddress) mismatch("change address");
}

async function checkFrom(w: Wallet, p: PreparedBase & { refund_address: string | null; from_index: number | null }, c: Checked, net: Network, index: number | undefined): Promise<void> {
  if (index === undefined) return;
  if (p.from_index !== index) mismatch("from_index");
  const a = (await w.addresses()).addresses.find((x) => x.index === index);
  if (!a) return mismatch("from_index is not a wallet address");
  const want = toHex(parseAddress(a.address, net));
  if (!c.spent.every((o) => (o.lock.type === "pay" || o.lock.type === "timed") && o.lock.address === want)) mismatch("inputs not all from from_index");
  if (c.changeAddress !== null && c.changeAddress !== want) mismatch("change not back to from_index");
  if (p.refund_address === null || toHex(parseAddress(p.refund_address, net)) !== want) mismatch("refund address");
}

const u53 = (v: bigint | number, what: string): number => {
  const n = typeof v === "bigint" ? Number(v) : v;
  if (!Number.isSafeInteger(n) || n < 0 || BigInt(n) !== BigInt(v)) fail("range", `${what} must be a non-negative integer < 2^53`);
  return n;
};

function authFields(r: AuthorizeRequest): AuthFields {
  switch (r.kind) {
    case "receipt": return { seq: String(r.seq), cumulative: r.cumulative.toString() };
    case "batch":
      return { seq: String(r.seq), cumulative: r.cumulative.toString(), price: r.price.toString(), deliver_by: String(r.deliver_by), input: r.input };
    case "close": return { cumulative: r.cumulative.toString() };
    case "start": return { party: r.role };
    case "dispute": return { seq: String(r.seq) };
  }
}

function previewFields(p: AuthPreview): AuthFields {
  const s = (v: number | string | null, k: string): string => (v === null || v === undefined ? mismatch(`preview has no ${k}`) : String(v));
  switch (p.kind) {
    case "receipt": return { seq: s(p.seq, "seq"), cumulative: s(p.cumulative, "cumulative") };
    case "batch":
      return { seq: s(p.seq, "seq"), cumulative: s(p.cumulative, "cumulative"), price: s(p.price, "price"), deliver_by: s(p.deliver_by, "deliver_by"), input: s(p.input, "input") };
    case "close": return { cumulative: s(p.cumulative, "cumulative") };
    case "start": return { party: p.role };
    case "dispute": return { seq: s(p.seq, "seq") };
    default: return fail("format", `unsupported authorization kind ${JSON.stringify(p.kind)}`);
  }
}

function checkPreview(p: AuthPreview, order: Hex48, r: AuthorizeRequest): AuthFields {
  if (!p || p.order !== order || p.kind !== r.kind) fail("mismatch", "authorization preview does not match the request (order/kind)");
  const want = authFields(r);
  const got = previewFields(p);
  for (const k of Object.keys(want)) if (got[k] !== want[k]) fail("mismatch", `authorization preview ${k} = ${got[k]}, requested ${want[k]}`);
  return want;
}

/** Connection settings for the wallet API. */
export interface WalletOptions {
  /** Wallet API base URL, such as http://127.0.0.1:8091. */
  url: string;
  /** Session token from the wallet startup URL’s token fragment. */
  token: string;
  /** Optional fetch implementation; defaults to global fetch. */
  fetch?: Fetch;
}

/**
 * A wallet API client that checks high-level transaction and authorization requests before confirmation.
 * Private keys remain in the wallet; transaction checks and authorization checks do not perform cryptographic signature verification.
 * @example
 * ```ts
 * import { Wallet } from "@bombyx/sdk";
 * const wallet = Wallet.fromUrl("http://127.0.0.1:8091/#token=YOUR_SESSION_TOKEN");
 * const balance = await wallet.balance();
 * console.log(balance.total.bomx);
 * ```
 */
export class Wallet {
  private readonly base: string;
  private readonly token: string;
  private readonly f: Fetch;

  /**
   * Creates a wallet API client without making a request.
   * @param o - Wallet API URL, session token, and optional fetch implementation.
   */
  constructor(o: WalletOptions) {
    this.base = trimBase(o.url);
    this.token = o.token;
    this.f = o.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /**
   * Creates a wallet API client from a startup URL containing a session token.
   * @param url - Startup URL with a `#token=` fragment; only its origin is used as the API base.
   * @param fetch - Optional fetch implementation; defaults to global fetch.
   * @returns The configured wallet client.
   * @throws TypeError for an invalid URL; BombyxError if the token is missing.
   */
  static fromUrl(url: string, fetch?: Fetch): Wallet {
    const u = new URL(url);
    const token = new URLSearchParams(u.hash.slice(1)).get("token");
    if (!token) fail("format", "wallet URL has no #token=");
    return new Wallet({ url: u.origin, token, fetch });
  }

  private async req<T>(method: "GET" | "POST", path: string, body?: Json): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}`, accept: "application/json" };
    if (method === "POST") headers["content-type"] = "application/json";
    const r = await requestJson(this.f, this.base + path, { method, headers, body: method === "POST" ? JSON.stringify(body ?? {}) : undefined });
    return r.body as T;
  }

  /**
   * Reads wallet and node-connection status.
   * @returns The reported wallet status.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  status(): Promise<WalletStatus> { return this.req("GET", "/api/status"); }
  /**
   * Unlocks the wallet with its password.
   * @param password - Wallet password.
   * @returns The unlocked state reported by the wallet API.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  unlock(password: string): Promise<{
    /** Whether the wallet is locked after the request. */
    locked: false }> { return this.req("POST", "/api/unlock", { password }); }
  /**
   * Locks the wallet.
   * @returns The locked state reported by the wallet API.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  lock(): Promise<{
    /** Whether the wallet is locked after the request. */
    locked: true }> { return this.req("POST", "/api/lock", {}); }
  /**
   * Reads the wallet balance and per-address totals.
   * @returns Balances in decimal atoms and BOMX text.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  balance(): Promise<WalletBalance> { return this.req("GET", "/api/balance"); }
  /**
   * Lists wallet addresses.
   * @returns Addresses and their wallet derivation indices.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  addresses(): Promise<{
    /** Wallet addresses with their derivation indices. */
    addresses: {
      /** Wallet address derivation index. */
      index: number;
      /** Wallet address in text form. */
      address: string }[] }> { return this.req("GET", "/api/addresses"); }
  /**
   * Creates the next wallet address.
   * @returns The new address and its derivation index.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  newAddress(): Promise<{
    /** Wallet address derivation index. */
    index: number;
    /** Wallet address in text form. */
    address: string }> { return this.req("POST", "/api/address/new", {}); }
  /**
   * Reads wallet transaction history.
   * @returns History entries, availability, and truncation status.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  history(): Promise<WalletHistory> { return this.req("GET", "/api/history"); }

  /**
   * Reads the wallet network and resolves its SDK network configuration.
   * @returns The network name and matching network configuration.
   * @throws BombyxError if the reported network name is unsupported; HttpError or fetch errors if the request fails.
   */
  async network(): Promise<{
    /** Network name reported by the wallet. */
    name: string;
    /** SDK configuration for the reported network. */
    network: Network }> {
    const s = await this.status();
    return { name: s.network, network: networkOf(s.network) };
  }

  /**
   * Prepares a payment without independently checking its summary.
   * @param body - Recipient `to`, `amount` as BOMX text, and optional `fee_atoms` as decimal atoms; use `send` for checked confirmation.
   * @returns The prepared signed transaction and payment summary.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  sendPrepare(body: {
    /** Payment recipient address. */
    to: string;
    /** Payment amount as BOMX text; 1 BOMX = 100 000 000 atoms. */
    amount: string;
    /** Optional requested transaction fee as a decimal string in atoms. */
    fee_atoms?: U64 }): Promise<SendPrepared> { return this.req("POST", "/api/send/prepare", body); }
  /**
   * Confirms a prepared payment without independently checking it.
   * @param id - Preparation ID returned by the corresponding prepare method.
   * @returns The transaction ID reported by the wallet API.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  sendConfirm(id: string): Promise<{
    /** Transaction ID reported by the wallet, as 96 lowercase hex digits. */
    txid: Hex48 }> { return this.req("POST", "/api/send/confirm", { id }); }

  /**
   * Prepares, checks, reviews, and confirms a payment.
   * @param intent - Recipient `to` as a network address or hex address, positive `amount` in bigint atoms, and optional exact `fee` in bigint atoms.
   * @param opts - Optional maximum fee in bigint atoms and review callback; returning false rejects confirmation.
   * @returns The confirmed txid, checked amounts, and prepared payment.
   * @throws BombyxError for invalid values, mismatched transaction or summary fields, an exceeded fee cap, or a rejected review; errors from the review callback; HttpError or fetch errors if a wallet API request fails.
   */
  async send(intent: {
    /** Payment recipient address. */
    to: string;
    /** Positive payment amount in bigint atoms. */
    amount: bigint;
    /** Optional exact transaction fee in bigint atoms. */
    fee?: bigint }, opts: FlowOptions<SendPrepared> = {}): Promise<TxResult<SendPrepared>> {
    if (intent.amount <= 0n || intent.amount > MAX_AMOUNT) fail("range", "amount must be 1..=MAX_AMOUNT atoms");
    const { network } = await this.network();
    const to = toHex(parseAddress(intent.to, network));
    const body: { to: string; amount: string; fee_atoms?: U64 } = { to: addressToText(network, parseAddress(to, network)), amount: formatBomx(intent.amount) };
    if (intent.fee !== undefined) body.fee_atoms = parseDec(intent.fee.toString(), "fee").toString();
    const p = await this.sendPrepare(body);
    const c = checkPayment(p satisfies Prepared, { to, amount: intent.amount, maxFee: opts.maxFee });
    checkCommon(p, c, network);
    if (toHex(parseAddress(p.to, network)) !== to) mismatch("recipient");
    same(amountOf(p.amount, "amount"), c.paid, "amount");
    if (intent.fee !== undefined) same(c.fee, intent.fee, "requested fee");
    return this.finish(p, c, opts, () => this.sendConfirm(p.id));
  }

  private async finish<P extends PreparedBase>(p: P, c: Checked, opts: FlowOptions<P>, confirm: () => Promise<{ txid: Hex48 }>): Promise<TxResult<P>> {
    if (opts.review && !(await opts.review(p))) fail("rejected", "rejected by review");
    const r = await confirm();
    if (!r || r.txid !== c.txid) fail("mismatch", `wallet confirmed txid ${r?.txid}, verified ${c.txid}`);
    return { txid: c.txid, checked: c, prepared: p };
  }

  /**
   * Lists the wallet’s AI service orders.
   * @returns The current block height and order records.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  orders(): Promise<{
    /** Block height at which the order list was obtained. */
    height: number;
    /** AI service order records returned by the wallet. */
    orders: Json[] }> { return this.req("GET", "/api/orders"); }

  /**
   * Prepares an AI service order authorization without checking the returned preview.
   * @param order - AI service order ID as 96 lowercase hex digits.
   * @param r - Authorization kind and fields; bigint amounts are serialized as decimal atoms.
   * @returns The preparation ID, authorization preview, and expiry in seconds.
   * @throws BombyxError if sequence or delivery height is not a nonnegative safe integer; HttpError or fetch errors if the request fails.
   */
  authorizePrepare(order: Hex48, r: AuthorizeRequest): Promise<{
    /** Authorization preparation identifier. */
    id: string;
    /** Wallet authorization preview. */
    preview: AuthPreview;
    /** Preparation lifetime remaining, in seconds. */
    expires_in_secs: number }> {
    if (!/^[0-9a-f]{96}$/.test(order)) fail("format", "order must be 96 lowercase hex");
    const b: { [k: string]: Json } = { kind: r.kind };
    if ("seq" in r) b.seq = u53(r.seq, "seq");
    if ("cumulative" in r) b.cumulative = r.cumulative.toString();
    if (r.kind === "batch") {
      b.price = r.price.toString();
      b.deliver_by = u53(r.deliver_by, "deliver_by");
      b.input = r.input;
    }
    if (r.kind === "start") b.role = r.role;
    return this.req("POST", `/api/order/${order}/authorize/prepare`, b);
  }
  /**
   * Confirms a prepared AI service order authorization without independently checking it.
   * @param order - AI service order ID.
   * @param id - Authorization preparation ID.
   * @returns Authorization-file text and the wallet’s confirmation preview.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  authorizeConfirm(order: Hex48, id: string): Promise<{
    /** Authorization-file text returned by the wallet. */
    auth: string;
    /** Wallet authorization preview. */
    preview: AuthPreview }> {
    if (!/^[0-9a-f]{96}$/.test(order)) fail("format", "order must be 96 lowercase hex");
    return this.req("POST", `/api/order/${order}/authorize/confirm`, { id });
  }

  /**
   * Prepares, checks, reviews, and confirms an AI service order authorization.
   * Checks the requested fields and signer policy, and returns the message digest without verifying the signature.
   * @param order - AI service order ID as 96 lowercase hex digits.
   * @param r - Requested receipt, preauthorization, close, start-close, or dispute fields; amounts are bigint atoms.
   * @param opts - Optional review callback; returning false rejects confirmation.
   * @returns The parsed authorization, original file text, checked preview, and message digest.
   * @throws BombyxError for malformed values or authorization files, preview or signer mismatches, or a rejected review; errors from the review callback; HttpError or fetch errors if a wallet API request fails.
   */
  async authorize(order: Hex48, r: AuthorizeRequest, opts: Omit<FlowOptions<AuthPreview>, "maxFee"> = {}): Promise<AuthorizeResult> {
    if (!/^[0-9a-f]{96}$/.test(order)) fail("format", "order must be 96 lowercase hex");
    const { name } = await this.network();
    const prep = await this.authorizePrepare(order, r);
    checkPreview(prep.preview, order, r);
    if (opts.review && !(await opts.review(prep.preview))) fail("rejected", "rejected by review");
    const done = await this.authorizeConfirm(order, prep.id);
    const fields = checkPreview(done.preview, order, r);
    if (done.preview.signer !== prep.preview.signer) fail("mismatch", "signer changed between prepare and confirm");
    const file = parseAuthFile(done.auth);
    const message = checkAuthFile(file, chainId(name), done.preview.signer, order, r.kind, fields);
    return { file, text: done.auth, preview: done.preview, message };
  }

  /**
   * Prepares a contract call without independently checking its summary.
   * @param body - Wallet API call fields: program, ordered accounts, data_hex, optional deposit, gas_limit, gas_price, fee_atoms, and from_index; deposit amount and fee_atoms are decimal atoms.
   * @returns The prepared transaction, simulation, and call summary.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  callPrepare(body: {
    /** Contract call arguments keyed by wallet API field name. */
    [k: string]: Json
  }): Promise<CallPrepared> { return this.req("POST", "/api/contract/call/prepare", body); }
  /**
   * Confirms a prepared contract call without independently checking it.
   * @param id - Preparation ID returned by the corresponding prepare method.
   * @returns The transaction ID reported by the wallet API.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  callConfirm(id: string): Promise<{
    /** Transaction ID reported by the wallet, as 96 lowercase hex digits. */
    txid: Hex48 }> { return this.req("POST", "/api/contract/call/confirm", { id }); }
  /**
   * Prepares a contract deployment without independently checking its summary.
   * @param body - Wasm code_hex, optional fee_atoms in decimal atoms, and optional from_index selecting the funding address.
   * @returns The prepared transaction and deployment summary.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  deployPrepare(body: {
    /** Wasm program bytes encoded as hex. */
    code_hex: string;
    /** Optional 32-byte salt as 64 hex digits for deterministic deployment. */
    salt?: Hex32;
    /** Optional flag to strip an embedded `bombyx.idl` custom section before deploying. */
    strip_idl?: boolean;
    /** Optional requested transaction fee as a decimal string in atoms. */
    fee_atoms?: U64;
    /** Optional wallet address index used for funding and change. */
    from_index?: number }): Promise<DeployPrepared> { return this.req("POST", "/api/contract/deploy/prepare", body); }
  /**
   * Confirms a prepared contract deployment without independently checking it.
   * @param id - Preparation ID returned by the corresponding prepare method.
   * @returns The transaction ID reported by the wallet API.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  deployConfirm(id: string): Promise<{
    /** Transaction ID reported by the wallet, as 96 lowercase hex digits. */
    txid: Hex48 }> { return this.req("POST", "/api/contract/deploy/confirm", { id }); }

  /**
   * Prepares, checks, reviews, and confirms a contract call.
   * @param intent - Program, ordered accounts, instruction hex, and optional deposit, gas settings, exact fee, and fromIndex; amounts are bigint atoms and gas_price is atoms per gas unit. A fromIndex restricts funding and change to that wallet address.
   * @param opts - Optional maximum fee in bigint atoms and review callback; returning false rejects confirmation.
   * @returns The confirmed txid, checked amounts, and prepared call.
   * @throws BombyxError for invalid values, mismatched transaction or summary fields, an exceeded fee cap, or a rejected review; errors from the review callback; HttpError or fetch errors if a wallet API request fails.
   */
  async callContract(intent: Omit<CallIntent, "maxFee"> & {
    /** Optional exact transaction fee in bigint atoms. */
    fee?: bigint;
    /** Optional wallet address index restricting funding, change, and the refund address. */
    fromIndex?: number }, opts: FlowOptions<CallPrepared> = {}): Promise<TxResult<CallPrepared>> {
    const { network } = await this.network();
    const b: { [k: string]: Json } = { program: intent.program, accounts: intent.accounts, data_hex: intent.data.toLowerCase() };
    if (intent.deposit) b.deposit = { account: intent.deposit.account, amount: parseDec(intent.deposit.amount.toString(), "deposit", MAX_AMOUNT).toString() };
    if (intent.gas_limit !== undefined) b.gas_limit = u53(intent.gas_limit, "gas_limit");
    if (intent.gas_price !== undefined) b.gas_price = u53(intent.gas_price, "gas_price");
    if (intent.fee !== undefined) b.fee_atoms = parseDec(intent.fee.toString(), "fee").toString();
    if (intent.fromIndex !== undefined) b.from_index = u53(intent.fromIndex, "fromIndex");
    const p = await this.callPrepare(b);
    const c = checkCall(p, { ...intent, maxFee: opts.maxFee });
    checkCommon(p, c, network);
    same(amountOf(p.locked, "locked"), c.locked, "locked");
    const call = (c.tx as Extract<Tx, { kind: "call" }>).call;
    if (p.program !== call.program || p.data_hex !== call.data) mismatch("program or data");
    if (JSON.stringify(p.accounts) !== JSON.stringify(call.accounts.map((a) => ({ id: a.id, writable: a.writable })))) mismatch("accounts");
    if ((p.deposit === null) !== (call.deposit === null)) mismatch("deposit");
    if (p.deposit && call.deposit) {
      if (p.deposit.account !== call.deposit.account) mismatch("deposit account");
      same(amountOf(p.deposit.amount, "deposit"), BigInt(call.deposit.amount), "deposit");
    }
    if (BigInt(p.gas_limit) !== BigInt(call.gas_limit) || BigInt(p.gas_price) !== BigInt(call.gas_price)) mismatch("gas");
    if (intent.fee !== undefined) same(c.fee, intent.fee, "requested fee");
    await checkFrom(this, p, c, network, intent.fromIndex);
    return this.finish(p, c, opts, () => this.callConfirm(p.id));
  }

  /**
   * Prepares, checks, reviews, and confirms a Wasm contract deployment.
   * @param codeHex - Wasm program bytes encoded as hex; normalized to lowercase.
   * @param opts - Optional exact fee and maximum fee in bigint atoms, review callback, and fromIndex restricting funding and change to one wallet address.
   * @returns The confirmed txid, checked amounts, and prepared deployment.
   * @throws BombyxError for invalid values, mismatched transaction or summary fields, an exceeded fee cap, or a rejected review; errors from the review callback; HttpError or fetch errors if a wallet API request fails.
   */
  async deploy(codeHex: string, opts: FlowOptions<DeployPrepared> & {
    /** Optional 32-byte salt as 64 hex digits for deterministic program ID deployment. */
    salt?: Hex32;
    /** Optional exact transaction fee in bigint atoms. */
    fee?: bigint;
    /** Optional wallet address index restricting funding, change, and the refund address. */
    fromIndex?: number } = {}): Promise<TxResult<DeployPrepared>> {
    const { network } = await this.network();
    const code = codeHex.toLowerCase();
    const body: { code_hex: string; salt?: Hex32; fee_atoms?: U64; from_index?: number } = { code_hex: code };
    if (opts.salt !== undefined) body.salt = opts.salt.toLowerCase() as Hex32;
    if (opts.fee !== undefined) body.fee_atoms = parseDec(opts.fee.toString(), "fee").toString();
    if (opts.fromIndex !== undefined) body.from_index = u53(opts.fromIndex, "fromIndex");
    const p = await this.deployPrepare(body);
    const c = checkDeploy(p, { code, salt: body.salt, maxFee: opts.maxFee });
    checkCommon(p, c, network);
    same(amountOf(p.locked, "locked"), c.locked, "locked");
    const deployTx = c.tx as Extract<Tx, { kind: "deploy" }>;
    const expectedProgram = deployTx.salt
      ? saltedProgramId(deployTx.salt.authority, deployTx.salt.salt, fromHex(code))
      : programId(c.txid, 0);
    if (p.program_id !== expectedProgram) mismatch("program id");
    if (p.code_bytes !== code.length / 2) mismatch("code length");
    if (opts.fee !== undefined) same(c.fee, opts.fee, "requested fee");
    await checkFrom(this, p, c, network, opts.fromIndex);
    return this.finish(p, c, opts, () => this.deployConfirm(p.id));
  }

  /**
   * Pairs a customer application with a wallet address and gateway.
   * @param o - Gateway URL, wallet address index, bigint allowance cap in atoms, and optional ttl_secs lifetime in seconds.
   * @returns The application token and pairing record.
   * @throws BombyxError if cap is outside the unsigned 64-bit range; HttpError or fetch errors if the request fails.
   */
  pair(o: {
    /** Gateway URL for the customer application pairing. */
    gateway: string;
    /** Wallet address derivation index. */
    index: number;
    /** Maximum pairing allowance in bigint atoms. */
    cap: bigint;
    /** Optional pairing lifetime in seconds. */
    ttl_secs?: number }): Promise<{
    /** Application token issued for the pairing. */
    token: string;
    /** Created pairing with its allowance and expiry. */
    pairing: Pairing }> {
    if (o.cap < 0n || o.cap > U64_MAX) fail("range", "cap out of range");
    const b: { [k: string]: Json } = { gateway: o.gateway, index: o.index, cap: o.cap.toString() };
    if (o.ttl_secs !== undefined) b.ttl_secs = o.ttl_secs;
    return this.req("POST", "/api/bridge/pair", b);
  }
  /**
   * Lists active customer application pairings.
   * @returns Pairing records with allowances and expiry.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  pairings(): Promise<{
    /** Active customer application pairings. */
    pairings: Pairing[] }> { return this.req("GET", "/api/bridge/pairings"); }
  /**
   * Revokes a customer application pairing.
   * @param id - Pairing ID to revoke.
   * @returns The revoked pairing ID.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  unpair(id: string): Promise<{
    /** Identifier of the revoked pairing. */
    unpaired: string }> { return this.req("POST", "/api/bridge/unpair", { id }); }
  /**
   * Lists customer application requests awaiting approval.
   * @returns Pending requests with costs and remaining allowances.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  pending(): Promise<{
    /** Customer application requests awaiting approval. */
    pending: PendingBridgeRequest[] }> { return this.req("GET", "/api/bridge/pending"); }
  /**
   * Approves or rejects a pending customer application request.
   * @param id - Pending request ID.
   * @param approve - True to approve the request; false to reject it.
   * @returns The request ID and outcome; a failed outcome may include an error message.
   * @throws HttpError if the wallet API returns a non-2xx response or invalid JSON; fetch errors if the request fails.
   */
  approve(id: string, approve: boolean): Promise<{
    /** Pending customer application request identifier. */
    id: string;
    /** Approval outcome reported by the wallet. */
    result: "approved" | "rejected" | "failed";
    /** Failure message when processing the approved request fails. */
    error?: string }> {
    return this.req("POST", "/api/bridge/approve", { id, approve });
  }
}
