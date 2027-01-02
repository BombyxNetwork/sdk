import { type Fetch, type Json, basicAuth, requestJson } from "./http.js";
import type { Hex32, Hex48, U64 } from "./tx.js";
import { type DecodedAccount, type Idl, decodeAccount, parseIdl, programMetaId, wasmIdlSection } from "./contract.js";
import { fail, fromHex } from "./bytes.js";

/** Reports a JSON-RPC error returned by the node or detected in a response envelope. */
export class RpcError extends Error {
  /** Numeric JSON-RPC error code; see RpcCode and the Node RPC reference. */
  readonly code: number;
  /** Optional error details supplied by the node. */
  readonly data: unknown;
  /**
   * Creates a JSON-RPC error with optional details included in its message.
   * @param code - Numeric JSON-RPC error code.
   * @param message - Error description.
   * @param data - Optional error details; non-string values are JSON-serialized.
   * @throws TypeError if supplied details cannot be JSON-serialized.
   */
  constructor(code: number, message: string, data?: unknown) {
    super(`rpc ${code}: ${message}${data === undefined || data === null ? "" : `: ${typeof data === "string" ? data : JSON.stringify(data)}`}`);
    this.name = "RpcError";
    this.code = code;
    this.data = data;
  }
}

/**
 * Standard JSON-RPC and node-specific error codes; see the Node RPC reference.
 * `PARSE` and `INVALID_REQUEST` describe invalid JSON or request envelopes; `METHOD_NOT_FOUND`
 * and `INVALID_PARAMS` describe invalid calls; `INTERNAL` reports node failures or malformed responses.
 * `TX_REJECTED`, `WORK_REJECTED`, and `STALE_TEMPLATE` describe submission failures.
 * `WS_ONLY` and `TOO_MANY_SUBSCRIPTIONS` describe subscription restrictions; `SIMULATION_BUSY`
 * means the node cannot accept another contract simulation now.
 */
export const RpcCode = {
  /** The request JSON could not be parsed. */
  PARSE: -32700,
  /** The JSON-RPC request envelope is invalid. */
  INVALID_REQUEST: -32600,
  /** The node does not recognize the requested method. */
  METHOD_NOT_FOUND: -32601,
  /** The method parameters are invalid. */
  INVALID_PARAMS: -32602,
  /** The node encountered an internal error, or the SDK detected an invalid response. */
  INTERNAL: -32603,
  /** The node rejected the submitted transaction. */
  TX_REJECTED: -32001,
  /** The node rejected submitted work. */
  WORK_REJECTED: -32002,
  /** Submitted work refers to a stale template. */
  STALE_TEMPLATE: -32003,
  /** The requested method requires a WebSocket connection. */
  WS_ONLY: -32004,
  /** The connection has reached its subscription limit. */
  TOO_MANY_SUBSCRIPTIONS: -32005,
  /** The node cannot accept another contract simulation now. */
  SIMULATION_BUSY: -32006,
} as const;

/** Maximum number of node RPC calls accepted by NodeRpc.batch: 50. */
 export const MAX_BATCH = 50;

/** Positional or named JSON-RPC parameters. */
 export type Params = Json[] | {
/** Named method parameters as JSON values. */
 [k: string]: Json };
/** One method invocation in a node RPC batch. */
 export interface RpcCall {
/** Node RPC method name. */
 method: string;
/** Optional positional or named parameters; omitted parameters become an empty array. */
 params?: Params }
/** An individual batch result, containing either the returned value or its RPC error. */
 export type BatchResult<T = unknown> = {
/** Whether the operation succeeded. */
 ok: true;
/** Returned value when the call succeeds. */
 result: T } | {
/** Whether the operation succeeded. */
 ok: false;
/** Error description or details when the operation fails. */
 error: RpcError };

/** A best-chain block height or a 48-byte block ID encoded as 96 hexadecimal digits. */
export type BlockRef = number | Hex48;

/** Node status, chain identity, and resource counts. */
 export interface NodeInfo {
  /** Network name reported by the service. */
  network: string;
  /** 48-byte chain identifier as hexadecimal text. */
   chain_id: Hex48;
  /** Ledger height of the chain tip. */
   height: number;
  /** Mining height of the chain tip, used by order deadlines, anchors, and reward settlement. */
   mining_height: number;
  /** Ledger height of the latest final block. */
   final_height: number;
  /** Current chain-tip block ID. */
   tip: Hex48;
  /** Commitment to chain state after this block. */
   state_root: Hex48;
  /** Connected peer count. */
   peers: number;
  /** Pending transaction count and total encoded bytes. */
  mempool: {
  /** Number of pending transactions. */
   txs: number;
  /** Encoded size in bytes. */
   bytes: number };
  /** Number of blocks awaiting their parent. */
   orphans: number;
  /** Node software version. */
   version: string;
}
/** Peer address-book statistics and connected peer details. */
 export interface PeersInfo {
  /** Counts of new and previously tried peer addresses. */
  book: {
  /** Number of peer addresses not yet tried. */
   new: number;
  /** Number of previously tried peer addresses. */
   tried: number };
  /** Number of automatic outbound connections currently being dialed. */
   auto_outbound: number;
  /** Connected peers with IDs, network addresses, directions, and advertised heights. */
  peers: {
  /** Identifier of this entity. */
   id: number;
  /** Peer network address. */
   addr: string;
  /** Connection or entity category. */
   kind: "in" | "out" | "static";
  /** Best block height advertised by the peer. */
   best_height: number }[];
}
/** Ledger block header fields without the block's chain placement. */
 export interface HeaderFields {
  /** Block header format version. */
   version: number;
  /** 48-byte chain identifier as hexadecimal text. */
   chain_id: Hex48;
  /** Ledger slot number. */
   slot: number;
  /** Slot start time in Unix seconds: genesis time plus slot times the slot length, or null on overflow. */
   time: number | null;
  /** Parent block ID. */
   parent: Hex48;
  /** Commitment to the mining blocks this block includes. */
   mined_root: Hex48;
  /** Commitment to the block’s transactions. */
   tx_root: Hex48;
  /** Commitment to chain state after this block. */
  state_root: Hex48;
  /** Hash of the vote key of the slot leader that signed this block. */
   leader_key: Hex48;
  /** Number of epochs finalized as of this block. */
   final_epochs: number;
  /** Commitment to the block's votes, evidence, and finality proof. */
   aux_root: Hex48;
  /** Serialized header encoded as hexadecimal text. */
   hex: string;
}
/** A block's position on the chain. */
 export interface BlockPlace {
  /** Identifier of this entity. */
  id: Hex48;
  /** Ledger height of the block. */
   height: number;
  /** Height of the last mining block included up to this block. */
   mining_height: number;
  /** Whether the block belongs to the current best chain. */
   active: boolean;
  /** Whether the block is final; final blocks are never reorganized. */
   final: boolean;
}
/** Decoded block header with its chain position. */
 export type BlockHeader = BlockPlace & HeaderFields;
/** A mining block included in a ledger block. */
 export interface MinedEntry {
  /** Mining block ID. */
   id: Hex48;
  /** Mining height of the mining block. */
   height: number;
  /** Transaction ID of the mining block's coinbase. */
   coinbase: Hex48;
}
/** Block metadata shared by the structured block responses. */
 export interface BlockSummary extends BlockPlace {
  /** Encoded size in bytes. */
   size: number;
  /** Decoded block header fields. */
  header: HeaderFields;
  /** Mining blocks included by this block, in inclusion order. */
   mined: MinedEntry[];
  /** Counts of votes and evidence carried by this block, and whether it carries a finality proof. */
   aux: {
  /** Number of votes. */
   votes: number;
  /** Number of equivocation evidence items. */
   evidence: number;
  /** Whether the block carries a finality proof. */
   final_proof: boolean };
}
/** Block metadata with transaction IDs. */
 export type BlockV1 = BlockSummary & {
/** Transaction IDs in block order: included mining-block coinbases first, then transactions. */
 txids: Hex48[] };
/** Block metadata with transaction IDs and full transaction encodings. */
 export type BlockV2 = BlockSummary & {
/** Transactions in this result. */
 txs: {
/** Transaction ID as 96 hexadecimal digits. */
 txid: Hex48;
/** Serialized data encoded as hexadecimal text. */
 hex: string }[] };
/** A confirmed transaction and its position in the chain. */
 export interface TxInfo {
/** Serialized data encoded as hexadecimal text. */
 hex: string;
/** Ledger height of the containing block. */
 height: number;
/** Mining height of the containing block. */
 mining_height: number;
/** Containing block ID. */
 block: Hex48;
/** Zero-based position in the block, counting included mining-block coinbases first. */
 index: number;
/** Whether the containing block is final. */
 final: boolean }
/** The node’s current assessment of a transaction’s confirmation or conflict status. */
 export type TxStatus =
  | {
  /** Current transaction or AI service order status. */
   status: "mempool" } | {
  /** Current transaction or AI service order status. */
   status: "confirmed";
  /** Ledger height of the containing block. */
   height: number;
  /** Whether the containing block is final. */
   final: boolean;
  /** Containing block ID, or null if the best chain changed during the lookup. */
   block: Hex48 | null }
  | {
  /** Current transaction or AI service order status. */
   status: "missing" } | {
  /** Current transaction or AI service order status. */
   status: "conflicted" } | {
  /** Current transaction or AI service order status. */
   status: "unknown" };
/** An unspent output belonging to an address. */
 export interface Utxo {
/** Transaction ID as 96 hexadecimal digits. */
 txid: Hex48;
/** Zero-based transaction or output position in its containing object. */
 index: number;
/** Amount as a decimal string in atoms; 1 BOMX = 100 000 000 atoms. */
 amount: U64;
/** Mining height at which the output was created. */
 mining_height: number;
/** Whether the output is a reward or seat fee paid at seat settlement. */
 coinbase: boolean;
/** Only on timed outputs: mining height at which the output unlocks; the spent output's lock is timed with this address and height. */
 unlock?: number }
/** Settlement status of a mining block's seat. */
 export type SeatStatus = "pending" | "paid" | "burned";
/** The seat of the best-chain mining block at a mining height. */
 export interface SeatInfo {
/** Mining block ID. */
 mblock_id: Hex48;
/** Mining height of the mining block. */
 mining_height: number;
/** `pending` until the reward settles 500 mining blocks later, then `paid` or `burned`. */
 status: SeatStatus }
/** A seat settled by a ledger block and the outputs it created. */
 export interface Settlement {
/** Mining height of the settled mining block. */
 mining_height: number;
/** Mining block ID. */
 mblock_id: Hex48;
/** Whether the reward was paid or burned. */
 status: "paid" | "burned";
/** Coinbase total of the mining block as a decimal string in atoms. */
 reward: U64;
/** Fees the seat earned as leader, as a decimal string in atoms. */
 fees: U64;
/** Outputs this block creates for the seat; empty when burned. Rewards keep the coinbase txid. */
 outputs: OutRef[] }
/** One page of confirmed address transactions and its continuation cursor. */
 export interface AddressTxs {
/** Transactions in this result. */
 txs: {
/** Transaction ID as 96 hexadecimal digits. */
 txid: Hex48;
/** Block height associated with this result. */
 height: number;
/** Zero-based transaction or output position in its containing object. */
 index: number }[];
/** Cursor for the next address transaction page, or null when no cursor is returned. */
 next: string | null }
/** Transaction admission result without broadcasting the transaction. */
 export type TestTxResult = {
/** Whether the operation succeeded. */
 ok: true;
/** Transaction ID as 96 hexadecimal digits. */
 txid: Hex48;
/** Transaction fee as a decimal string in atoms. */
 fee: U64;
/** Encoded size in bytes. */
 size: number } | {
/** Whether the operation succeeded. */
 ok: false;
/** Transaction ID as 96 hexadecimal digits. */
 txid: Hex48;
/** Error description or details when the operation fails. */
 error: string };
/** Suggested fee rate and the requested confirmation target. */
 export interface FeeEstimate {
/** Fee rate in atoms per encoded transaction byte. */
 atoms_per_byte: U64 | number;
/** Requested confirmation target in blocks. */
 blocks: number }
/** An output reference with its amount and serialized output. */
 export interface OutRef {
/** Transaction ID as 96 hexadecimal digits. */
 txid: Hex48;
/** Zero-based transaction or output position in its containing object. */
 index: number;
/** Amount as a decimal string in atoms; 1 BOMX = 100 000 000 atoms. */
 amount: U64;
/** Full output encoding as hexadecimal text. */
 txout_hex: string }
/** Current escrow and bond outputs for an AI service order. */
 export interface OrderInfo {
/** Mining height of the chain tip. */
 mining_height: number;
/** Current AI service order escrow output, or null if absent. */
 escrow: OutRef | null;
/** Current provider bond output, or null if absent. */
 bond: OutRef | null;
/** Whether a pending transaction spends this escrow output. */
 escrow_spent_in_mempool: boolean }
/** A participant role in an AI service order. */
 export type Role = "customer" | "provider" | "gateway" | "arbitrator";
/** Active AI service orders associated with an address. */
 export interface OrdersOf {
  /** Mining height of the chain tip. */
  mining_height: number;
  /** AI service orders returned for the queried address. */
  orders: {
  /** AI service order ID as 96 hexadecimal digits. */
   order_id: Hex48;
  /** Roles held by the queried address in this AI service order. */
   roles: Role[];
  /** Current AI service order escrow output. */
   escrow: OutRef;
  /** Whether a pending transaction spends this escrow output. */
   escrow_spent_in_mempool: boolean }[];
}
/** Current contract account ownership, balance, executable flag, and data. */
 export interface AccountState {
/** Owning contract program ID, or the protocol ownership marker. */
 owner: Hex32;
/** Account balance as a decimal string in atoms. */
 balance: U64;
/** Whether the account contains executable contract code. */
 executable: boolean;
/** Account or call data encoded as hexadecimal text. */
 data_hex: string }
/** Contract account state paired with its account ID. */
 export type AccountInfo = AccountState & {
/** Identifier of this entity. */
 id: Hex32 };
/** Paginated result from `getprogramaccounts`. */
 export interface ProgramAccountsResult {
/** Matching accounts owned by the queried program. */
 accounts: AccountInfo[];
/** Cursor account ID to pass as `after` for the next page, or null when complete. */
 next: Hex32 | null;
/** Whether scanning stopped early at the node's scan or response-size cap. */
 truncated: boolean }
/** Contract log entry returned by `getlogs` or `logs:<program_id>` subscriptions. */
 export interface LogEntry {
/** Ledger height of the block that emitted the log. */
 height: number;
/** Block ID as 96 hexadecimal digits. */
 block: Hex48;
/** Zero-based transaction index within the block. */
 tx: number;
/** Transaction ID as 96 hexadecimal digits, or null if unavailable. */
 txid: Hex48 | null;
/** Program ID that emitted the log. */
 program: Hex32;
/** Raw log bytes encoded as hexadecimal text. */
 data_hex: string }
/** Result from `getlogs`. */
 export interface LogsResult {
/** Inclusive starting ledger height scanned. */
 from_height: number;
/** Inclusive ending ledger height scanned. */
 to_height: number;
/** Matching contract log entries. */
 logs: LogEntry[];
/** Whether the result stopped at `limit` or the response byte cap. */
 truncated: boolean }
/** Per-block priority-fee sample returned by `getrecentpriorityfees`. */
 export interface PriorityFeeSample {
/** Ledger height of the sampled block. */
 height: number;
/** Number of transactions (or matching calls when filtered by accounts) in this block. */
 txs: number;
/** Minimum byte-fee rate in atoms per byte. */
 min_byte_fee: number;
/** Median byte-fee rate in atoms per byte. */
 p50_byte_fee: number;
/** Maximum byte-fee rate in atoms per byte. */
 max_byte_fee: number;
/** Median contract gas price in atoms per gas. */
 p50_gas_price: number;
/** Maximum contract gas price in atoms per gas. */
 max_gas_price: number }
/** Recent priority-fee summary returned by `getrecentpriorityfees`. */
 export interface PriorityFeesResult {
/** Number of recent blocks included in the window. */
 window_blocks: number;
/** Current number of transactions in the node mempool. */
 mempool_txs: number;
/** Current serialized size of the node mempool in bytes. */
 mempool_bytes: number;
/** Window P50 byte-fee rate in atoms per byte. */
 byte_fee_p50: number;
/** Window P90 byte-fee rate in atoms per byte. */
 byte_fee_p90: number;
/** Window P50 contract gas price in atoms per gas. */
 gas_price_p50: number;
/** Window P90 contract gas price in atoms per gas. */
 gas_price_p90: number;
/** Per-block fee statistics across the sampled window. */
 samples: PriorityFeeSample[] }
/** Event pushed for `logs:<program_id>` WebSocket subscriptions. */
 export type LogEvent = LogEntry;
/** Event pushed for `account:<account_id>` WebSocket subscriptions. */
 export interface AccountEvent {
/** Watched account ID as 64 hexadecimal digits. */
 id: Hex32;
/** Ledger height where the state change was observed. */
 height: number;
/** Updated account state, or null if the account was deleted/closed. */
 account: AccountInfo | null }
/** Spend policy an address registered with its first signed spend. */
 export type PolicyInfo = {
/** Encoded spend policy as hexadecimal text. */
 policy: string;
/** Ledger height of the block that registered the policy. */
 height: number };
/** Execution receipt for a contract transaction in a block. */
 export interface ContractReceipt {
  /** Zero-based transaction index within the block. */
  tx: number;
  /** Whether the operation succeeded. */
   ok: boolean;
  /** Gas units consumed by execution. */
   gas_used: number;
  /** Contract execution exit code. */
   exit_code: number;
  /** Error description or details when the operation fails. */
   error: string | null;
  /** Returned contract bytes encoded as hexadecimal text. */
   return_hex: string;
  /** Contract-created outputs with their transaction output indices and amounts in atoms. */
  appended: {
  /** Zero-based transaction or output position in its containing object. */
   index: number;
  /** Amount as a decimal string in atoms; 1 BOMX = 100 000 000 atoms. */
   amount: U64;
  /** Full output encoding as hexadecimal text. */
   txout_hex: string }[];
  /** Contract log payloads encoded as hexadecimal text. */
   logs_hex: string[];
  /** Program IDs identifying the source of each corresponding log. */
   log_programs: Hex32[];
}
/** Contract invocation to execute against a snapshot without publishing a transaction. */
 export interface SimulateArgs {
  /** Program account ID to execute. */
  program: Hex32;
  /** Ordered contract account access list. */
  accounts: {
  /** Identifier of this entity. */
   id: Hex32;
  /** Whether the contract may modify this account. */
   writable: boolean }[];
  /** Account or call data encoded as hexadecimal text. */
  data_hex: string;
  /** Maximum gas units available to the simulation. */
  gas: number;
  /** Optional deposit into an account in the ordered access list. */
  deposit?: {
  /** Zero-based index of the deposit destination in accounts. */
   account: number;
  /** Amount as a decimal string in atoms; 1 BOMX = 100 000 000 atoms. */
   amount: U64 };
  /** Addresses treated as authorized signers during simulation; no signatures are produced. */
  signers?: string[];
}
/** Contract simulation outcome and the state changes it would produce. */
 export interface SimulateResult {
  /** Current chain-tip block ID. */
  tip: Hex48;
  /** Block height associated with this result. */
   height: number;
  /** Whether the operation succeeded. */
   ok: boolean;
  /** Gas units consumed by execution. */
   gas_used: number;
  /** Contract execution exit code. */
   exit_code: number;
  /** Error description or details when the operation fails. */
   error: string | null;
  /** Returned contract bytes encoded as hexadecimal text. */
   return_hex: string;
  /** Contract log payloads encoded as hexadecimal text. */
  logs_hex: string[];
  /** Program IDs identifying the source of each corresponding log. */
   log_programs: Hex32[];
  /** Contract-initiated native BOMX withdrawal outputs (excluding unused gas refund). */
   withdrawals?: {
  /** Amount as a decimal string in atoms; 1 BOMX = 100 000 000 atoms. */
   amount: U64;
  /** Full output encoding as hexadecimal text. */
   txout_hex: string }[];
  /** Outputs the simulation would create, with amounts in decimal-string atoms. */
   appended: {
  /** Amount as a decimal string in atoms; 1 BOMX = 100 000 000 atoms. */
   amount: U64;
  /** Full output encoding as hexadecimal text. */
   txout_hex: string }[];
  /** Accounts affected by the simulation; a null account denotes removal. */
  changed_accounts: {
  /** Identifier of this entity. */
   id: Hex32;
  /** Resulting account state, or null if the account would be removed. */
   account: AccountState | null }[];
}
/** A mining template containing the proposed header and block reward. */
 export interface Template {
/** Identifier of this entity. */
 id: Hex48;
/** Mining height of the proposed mining block. */
 height: number;
/** Proposed serialized block header as hexadecimal text. */
 header_hex: string;
/** Block reward as a decimal string in atoms. */
 reward: U64;
/** Ledger block ID the mining block anchors to. */
 anchor: Hex48;
/** Hash of the vote key of the node that issued the template. */
 vote_key: Hex48 }
/** The node’s result after accepting submitted work. */
 export interface SubmitResult {
/** Submitted mining block ID. */
 block_id: Hex48;
/** Whether the mining block was accepted or already known. */
 result: "accepted" | "already_known" }
/** Address validation outcome with decoded fields when valid. */
 export interface AddressValidation {
/** Whether the address passed validation. */
 valid: boolean;
/** Network name reported by the service. */
 network?: string;
/** Decoded 32-byte address hash as hexadecimal text when valid. */
 hex?: Hex32;
/** Error description or details when the operation fails. */
 error?: string }

/** Connection and Basic authentication options for a node RPC client. */
 export interface RpcOptions {
  /** Node RPC HTTP endpoint URL. */
  url: string;
  /** Basic authentication username; omit for public endpoints. */
  user?: string;
  /** Basic authentication password, given together with `user`. */
  password?: string;
  /** Optional fetch-compatible transport; defaults to global fetch. */
  fetch?: Fetch;
}

let nextId = 1;
type Envelope = { jsonrpc?: string; id?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } };

function unwrap(e: Envelope): unknown {
  if (e.error) throw new RpcError(e.error.code, e.error.message, e.error.data);
  if (!("result" in e)) throw new RpcError(RpcCode.INTERNAL, "response has neither result nor error");
  return e.result;
}

/**
 * Calls the node RPC over HTTP using Basic authentication.
 * Amounts are decimal strings in atoms unless a field states otherwise; 1 BOMX = 100 000 000 atoms.
 * @example
 * ```ts
 * import { NodeRpc } from "@bombyx/sdk";
 * const rpc = new NodeRpc({
 *   url: "http://127.0.0.1:18911/",
 *   user: process.env.BOMBYX_RPC_USER!,
 *   password: process.env.BOMBYX_RPC_PASSWORD!,
 * });
 * const info = await rpc.getInfo();
 * console.log(info.height, info.tip);
 * ```
 */
export class NodeRpc {
  /** HTTP endpoint used for node RPC calls. */
  readonly url: string;
  private readonly auth: string;
  private readonly f: Fetch;

  /**
   * Creates a node RPC client without opening a connection.
   * @param o - Endpoint, Basic authentication credentials, and optional fetch transport.
   */
  constructor(o: RpcOptions) {
    this.url = o.url;
    if ((o.user === undefined) !== (o.password === undefined)) fail("argument", "give user and password together");
    this.auth = o.user === undefined ? "" : basicAuth(o.user, o.password!);
    this.f = o.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /**
   * Returns the Basic authorization header value for an authenticated WebSocket upgrade.
   * @returns The complete Basic header value, or an empty string without credentials.
   */
  get authorization(): string {
    return this.auth;
  }

  private async post(body: Json): Promise<unknown> {
    const { body: res } = await requestJson(this.f, this.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(this.auth ? { authorization: this.auth } : {}) },
      body: JSON.stringify(body),
    });
    return res;
  }

  /**
   * Calls a node RPC method and unwraps its result without validating the result shape.
   * @param method - Node RPC method name.
   * @param params - Positional or named parameters; defaults to an empty array.
   * @returns The node’s result cast to T.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  async call<T = unknown>(method: string, params: Params = []): Promise<T> {
    const res = (await this.post({ jsonrpc: "2.0", id: nextId++, method, params })) as Envelope;
    if (!res || typeof res !== "object" || Array.isArray(res)) throw new RpcError(RpcCode.INTERNAL, "malformed response");
    return unwrap(res) as T;
  }

  /**
   * Sends 1–50 node RPC calls together and returns their results in input order.
   * @param calls - Method names and optional parameters, in the desired result order.
   * @returns One success or error per call; missing responses become individual RpcError results.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RangeError if the batch is empty or exceeds MAX_BATCH.
   * @throws RpcError for a batch-level RPC error or a non-array batch response.
   * @throws TypeError if a non-array response is null or is not an object.
   */
  async batch(calls: RpcCall[]): Promise<BatchResult[]> {
    if (calls.length === 0 || calls.length > MAX_BATCH) throw new RangeError(`batch size must be 1..=${MAX_BATCH}`);
    const ids = calls.map(() => nextId++);
    const res = await this.post(calls.map((c, i) => ({ jsonrpc: "2.0", id: ids[i]!, method: c.method, params: c.params ?? [] })));
    if (!Array.isArray(res)) {
      unwrap(res as Envelope);
      throw new RpcError(RpcCode.INTERNAL, "batch response is not an array");
    }
    const byId = new Map<unknown, Envelope>();
    for (const e of res as Envelope[]) byId.set(e?.id, e);
    return ids.map((id) => {
      const e = byId.get(id);
      if (!e) return { ok: false, error: new RpcError(RpcCode.INTERNAL, `no response for id ${id}`) };
      try {
        return { ok: true, result: unwrap(e) };
      } catch (err) {
        return { ok: false, error: err as RpcError };
      }
    });
  }

  /**
   * Reads node status and chain identity.
   * @returns Node status and resource counts.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getInfo(): Promise<NodeInfo> { return this.call("getinfo"); }
  /**
   * Lists connected peers and address-book statistics.
   * @returns Peer details and connection statistics.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getPeers(): Promise<PeersInfo> { return this.call("getpeers"); }
  /**
   * Looks up the best-chain block ID at a height.
   * @param height - Block height.
   * @returns The block ID, or null if no block is found.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getBlockHash(height: number): Promise<Hex48 | null> { return this.call("getblockhash", [height]); }
  /**
   * Reads the seat of the best-chain mining block at a mining height.
   * @param miningHeight - Mining height.
   * @returns The mining block ID and seat status, or null if no mining block is at that height.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getSeat(miningHeight: number): Promise<SeatInfo | null> { return this.call("getseat", [miningHeight]); }
  /**
   * Lists the seats a best-chain ledger block settles, in ascending mining height.
   * @param block - Best-chain ledger height or block ID.
   * @returns Settled seats with their created outputs, or null if the block is not on the best chain.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getSettlement(block: BlockRef): Promise<Settlement[] | null> { return this.call("getsettlement", [block]); }
  /**
   * Reads a block in hexadecimal or structured form.
   * @param block - Best-chain height or block ID.
   * @param verbosity - 0 returns block hex; 1 (the default) returns transaction IDs; 2 returns full transaction hex.
   * @returns The requested block representation, or null if not found.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getBlock(block: BlockRef, verbosity: 0): Promise<string | null>;
  /**
   * Reads a block in hexadecimal or structured form.
   * @param block - Best-chain height or block ID.
   * @param verbosity - 0 returns block hex; 1 (the default) returns transaction IDs; 2 returns full transaction hex.
   * @returns The requested block representation, or null if not found.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getBlock(block: BlockRef, verbosity?: 1): Promise<BlockV1 | null>;
  /**
   * Reads a block in hexadecimal or structured form.
   * @param block - Best-chain height or block ID.
   * @param verbosity - 0 returns block hex; 1 (the default) returns transaction IDs; 2 returns full transaction hex.
   * @returns The requested block representation, or null if not found.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getBlock(block: BlockRef, verbosity: 2): Promise<BlockV2 | null>;
  /**
   * Reads a block in hexadecimal or structured form.
   * @param block - Best-chain height or block ID.
   * @param verbosity - 0 returns block hex; 1 (the default) returns transaction IDs; 2 returns full transaction hex.
   * @returns The requested block representation, or null if not found.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getBlock(block: BlockRef, verbosity: 0 | 1 | 2 = 1): Promise<string | BlockV1 | BlockV2 | null> {
    return this.call("getblock", [block, verbosity]);
  }
  /**
   * Reads a decoded block header.
   * @param block - Best-chain height or block ID.
   * @returns The header and its hexadecimal encoding, or null if not found.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getBlockHeader(block: BlockRef): Promise<BlockHeader | null> { return this.call("getblockheader", [block]); }
  /**
   * Reads a confirmed transaction.
   * @param txid - Transaction ID as 96 hexadecimal digits.
   * @returns The serialized transaction and confirmation metadata, or null if not found.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getTx(txid: Hex48): Promise<TxInfo | null> { return this.call("gettx", [txid]); }
  /**
   * Checks a transaction’s current status.
   * @param txid - Transaction ID as 96 hexadecimal digits.
   * @param hex - Optional full transaction hex used by the node to assess conflicts.
   * @returns The node’s transaction status.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  txStatus(txid: Hex48, hex?: string): Promise<TxStatus> { return this.call("txstatus", hex === undefined ? [txid] : [txid, hex]); }
  /**
   * Lists unspent outputs for an address.
   * @param address - Address accepted by the node RPC.
   * @param opts - Set timed to also list timed outputs that are already spendable; they carry unlock.
   * @returns Spendable outputs with amounts in decimal-string atoms; unsettled rewards are not included.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getUtxos(address: string, opts: {
  /** Also list timed outputs whose unlock height has been reached. */
  timed?: boolean } = {}): Promise<Utxo[]> { return this.call("getutxos", opts.timed ? [address, true] : [address]); }
  /**
   * Reads the spend policy an address registered on the best chain; later spends from it can use reference witnesses.
   * @param address - Address accepted by the node RPC.
   * @returns The registered policy and its ledger height, or null if the address has not spent yet.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getPolicy(address: string): Promise<PolicyInfo | null> { return this.call("getpolicy", [address]); }
  /**
   * Reads a page of confirmed transactions involving an address.
   * @param address - Address accepted by the node RPC.
   * @param opts - Optional before cursor from a previous next value and maximum result count.
   * @returns Transaction positions and the cursor for a subsequent page.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getAddressTxs(address: string, opts: {
  /** Exclusive cursor from a previous page’s next value, formatted as height:index. */
  before?: string;
  /** Maximum page length; the node accepts 1–100 and defaults to 50. */
  limit?: number } = {}): Promise<AddressTxs> {
    const p: { [k: string]: Json } = { address };
    if (opts.before !== undefined) p.before = opts.before;
    if (opts.limit !== undefined) p.limit = opts.limit;
    return this.call("getaddresstxs", p);
  }
  /**
   * Checks whether each address has appeared on the chain.
   * @param addresses - Addresses to check in result order.
   * @returns One usage flag per input address.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  addressesUsed(addresses: string[]): Promise<boolean[]> { return this.call("addressesused", [addresses]); }
  /**
   * Submits a serialized transaction to the node.
   * @param hex - Full transaction encoding as hexadecimal text.
   * @returns The accepted transaction ID.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  sendRawTx(hex: string): Promise<Hex48> { return this.call("sendrawtx", [hex]); }
  /**
   * Checks transaction admission without broadcasting it.
   * @param hex - Full transaction encoding as hexadecimal text.
   * @returns An acceptance result with fee in atoms and size in bytes, or a rejection reason.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  testTx(hex: string): Promise<TestTxResult> { return this.call("testtx", [hex]); }
  /**
   * Requests a fee-rate estimate for a confirmation target.
   * @param targetBlocks - Desired confirmation delay in blocks; defaults to 6.
   * @returns The estimated atoms per byte and target block count.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  estimateFee(targetBlocks = 6): Promise<FeeEstimate> { return this.call("estimatefee", [targetBlocks]); }
  /**
   * Lists transaction IDs in the node’s mempool.
   * @returns The pending transaction IDs.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getMempool(): Promise<Hex48[]> { return this.call("getmempool"); }
  /**
   * Reads a transaction from the node’s mempool.
   * @param txid - Transaction ID as 96 hexadecimal digits.
   * @returns Full transaction hex, or null if absent.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getMempoolTx(txid: Hex48): Promise<string | null> { return this.call("getmempooltx", [txid]); }
  /**
   * Reads the current escrow and bond of an AI service order.
   * @param orderId - AI service order ID as 96 hexadecimal digits.
   * @returns Order state at the reported mining height; absent outputs are null.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getOrder(orderId: Hex48): Promise<OrderInfo> { return this.call("getorder", [orderId]); }
  /**
   * Lists active AI service orders associated with an address.
   * @param address - Customer, provider, gateway, or arbitrator address.
   * @returns Order IDs, matching roles, and escrow state at the reported mining height.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getOrdersOf(address: string): Promise<OrdersOf> { return this.call("getordersof", [address]); }
  /**
   * Reads a contract account’s current state.
   * @param id - Contract account ID as 64 hexadecimal digits.
   * @returns Account state with balance in atoms, or null if absent.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getAccount(id: Hex32): Promise<AccountInfo | null> { return this.call("getaccount", [id]); }
  /**
   * Batch-reads up to 100 contract accounts from a single MVCC snapshot.
   * @param ids - 1..=100 account IDs as 64-hex strings.
   * @returns Array aligned with `ids` where missing accounts are null.
   */
  getMultipleAccounts(ids: Hex32[]): Promise<(AccountInfo | null)[]> { return this.call("getmultipleaccounts", [ids]); }
  /**
   * Scans accounts owned by `program` with optional prefix, exact data size, cursor, and page limit.
   * @param program - Program ID as 64 hexadecimal digits.
   * @param opts - Optional filters and pagination cursor.
   * @returns Matching accounts, next pagination cursor, and truncation flag.
   */
  getProgramAccounts(
    program: Hex32,
    opts?: { prefix_hex?: string; data_size?: number; after?: Hex32; limit?: number },
  ): Promise<ProgramAccountsResult> {
    const p: { [k: string]: Json } = { program };
    if (opts?.prefix_hex !== undefined) p.prefix_hex = opts.prefix_hex;
    if (opts?.data_size !== undefined) p.data_size = opts.data_size;
    if (opts?.after !== undefined) p.after = opts.after;
    if (opts?.limit !== undefined) p.limit = opts.limit;
    return this.call("getprogramaccounts", p);
  }
  /**
   * Queries contract logs emitted by `program` over a bounded ledger height range.
   * @param program - Program ID as 64 hexadecimal digits.
   * @param opts - Optional height window, ASCII event topic filter, and limit.
   * @returns Matching logs, effective height range, and truncation flag.
   */
  getLogs(
    program: Hex32,
    opts?: { from_height?: number; to_height?: number; topic?: string; limit?: number },
  ): Promise<LogsResult> {
    const p: { [k: string]: Json } = { program };
    if (opts?.from_height !== undefined) p.from_height = opts.from_height;
    if (opts?.to_height !== undefined) p.to_height = opts.to_height;
    if (opts?.topic !== undefined) p.topic = opts.topic;
    if (opts?.limit !== undefined) p.limit = opts.limit;
    return this.call("getlogs", p);
  }
  /**
   * Returns recent P50/P90 byte-fee and contract gas-price statistics (optionally scoped to hot accounts).
   * @param accounts - Optional list of up to 16 program or writable account IDs to filter contract gas prices.
   * @returns Fee percentiles, mempool stats, and per-block samples.
   */
  getRecentPriorityFees(accounts?: Hex32[]): Promise<PriorityFeesResult> {
    return this.call("getrecentpriorityfees", accounts !== undefined ? [accounts] : []);
  }
  /**
   * Reads the IDL registered for a program.
   * @param program - Program ID as 64 hexadecimal digits.
   * @returns The parsed IDL, or null if the program has no registered IDL.
   * @throws BombyxError with code `idl` if the registered IDL is invalid.
   */
  async programIdl(program: Hex32): Promise<Idl | null> {
    const meta = await this.getAccount(programMetaId(program));
    if (meta) {
      const data = fromHex(meta.data_hex);
      if (data.length > 33) {
        let text: string;
        try {
          text = new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(33));
        } catch {
          return fail("idl", "registered IDL is not UTF-8");
        }
        return parseIdl(text);
      }
    }
    const prog = await this.getAccount(program);
    if (!prog || !prog.executable) return null;
    const sec = wasmIdlSection(fromHex(prog.data_hex));
    if (!sec) return null;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(sec);
    } catch {
      return fail("idl", "embedded IDL is not UTF-8");
    }
    return parseIdl(text);
  }
  /**
   * Reads a contract account and decodes its data with the owning program's IDL.
   * @param id - Account ID as 64 hexadecimal digits.
   * @param idl - IDL to decode with; defaults to the one registered for the account's owner.
   * @returns The account with `state` set to the decoded data, or null if absent. `state` is null when no layout matches.
   * @example
   * ```ts
   * const counter = await rpc.fetchAccount(counterId);
   * console.log(counter?.state?.fields); // [["owner", "…"], ["value", "5"]]
   * ```
   */
  async fetchAccount(id: Hex32, idl?: Idl): Promise<(AccountInfo & {
    /** Decoded state, or null if the account is executable or has no matching layout. */
    state: DecodedAccount | null
  }) | null> {
    const a = await this.getAccount(id);
    if (!a) return null;
    const i = a.executable ? null : idl ?? (await this.programIdl(a.owner));
    return { ...a, state: i ? decodeAccount(i, fromHex(a.data_hex)) : null };
  }
  /**
   * Reads contract execution receipts for a block.
   * @param blockId - Block ID as 96 hexadecimal digits.
   * @returns The block’s execution receipts, or null if unavailable.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getReceipts(blockId: Hex48): Promise<ContractReceipt[] | null> { return this.call("getreceipts", [blockId]); }
  /**
   * Simulates a contract call against the node’s current state.
   * @param a - Program, ordered account access list, call data, gas limit, and optional deposit and signers.
   * @returns Execution outcome and proposed account changes without persisting them.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  simulateCall(a: SimulateArgs): Promise<SimulateResult> {
    const p: { [k: string]: Json } = { program: a.program, accounts: a.accounts, data_hex: a.data_hex, gas: a.gas };
    if (a.deposit) p.deposit = a.deposit;
    if (a.signers) p.signers = a.signers;
    return this.call("simulatecall", p);
  }
  /**
   * Requests a mining template paying rewards to an address.
   * @param payee - Reward destination address.
   * @returns Template ID, header hex, reward in atoms, anchor, and vote key.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  getTemplate(payee: string): Promise<Template> { return this.call("gettemplate", [payee]); }
  /**
   * Submits a completed block header and proof certificate.
   * @param headerHex - Serialized block header as hexadecimal text.
   * @param certVersion - Certificate format version.
   * @param certHex - Serialized proof certificate as hexadecimal text.
   * @returns Mining block ID and whether it was accepted or already known.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  submitWork(headerHex: string, certVersion: number, certHex: string): Promise<SubmitResult> {
    return this.call("submitwork", [headerHex, certVersion, certHex]);
  }
  /**
   * Asks the node to validate and decode an address.
   * @param str - Address string to validate.
   * @returns Validity and decoded network and address hash, or an error description.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  validateAddress(str: string): Promise<AddressValidation> { return this.call("validateaddress", [str]); }
  /**
   * Bans an IP address for a specified duration.
   * @param ip - IP address to ban.
   * @param seconds - Ban duration in seconds; defaults to 86 400.
   * @returns True when the node accepts the ban.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  ban(ip: string, seconds = 86_400): Promise<true> { return this.call("ban", [ip, seconds]); }
  /**
   * Removes an IP address from the node’s ban list.
   * @param ip - IP address to unban.
   * @returns Whether a ban was removed.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  unban(ip: string): Promise<boolean> { return this.call("unban", [ip]); }
  /**
   * Lists the node’s current IP bans.
   * @returns Banned IP addresses with expiration times in Unix seconds.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  listBanned(): Promise<{
  /** Banned IP address. */
  ip: string;
  /** Ban expiration time in Unix seconds. */
  until: number }[]> { return this.call("listbanned"); }
  /**
   * Requests an orderly node shutdown.
   * @returns The string stopping when the request is accepted.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   * @throws RpcError if the node reports an RPC error or the response envelope is invalid.
   */
  stop(): Promise<"stopping"> { return this.call("stop"); }

  /**
   * Opens an authenticated WebSocket connection at the node RPC endpoint.
   * @param opts - Optional authenticated WebSocket factory; HTTP and HTTPS schemes become WS and WSS.
   * @returns The connected RPC socket.
   * @throws Error if no global WebSocket is available or the connection fails before opening; factory errors propagate.
   */
  socket(opts: SocketOptions = {}): Promise<RpcSocket> {
    return RpcSocket.connect(this.url.replace(/^http/, "ws"), this.auth, opts);
  }
}

/** A chain-tip notification with the number of disconnected blocks. */
 export interface TipEvent {
/** Identifier of this entity. */
 id: Hex48;
/** Ledger height of the new tip. */
 height: number;
/** Mining height of the new tip. */
 mining_height: number;
/** Number of blocks removed from the best chain during a tip change. */
 disconnected: number }
/** A transaction notification containing its transaction ID. */
 export interface TxEvent {
/** Transaction ID as 96 hexadecimal digits. */
 txid: Hex48 }
/** An address activity notification; height is present for confirmed activity. */
 export interface AddrEvent {
/** Transaction ID as 96 hexadecimal digits. */
 txid: Hex48;
/** Block height associated with this result. */
 height?: number }

/** The WebSocket operations required by RpcSocket. */
export interface WebSocketLike {
  /** WebSocket connection state using the standard numeric state values. */
  readonly readyState: number;
  /**
   * Sends a text frame on the connection.
   * @param data - Serialized JSON-RPC request.
   * @returns Nothing.
   * @throws Transport-specific errors if the frame cannot be sent.
   */
  send(data: string): void;
  /**
   * Requests closure of the connection.
   * @param code - Optional WebSocket close status code.
   * @param reason - Optional close reason.
   * @returns Nothing.
   * @throws Transport-specific errors if closing fails.
   */
  close(code?: number, reason?: string): void;
  /**
   * Registers a WebSocket lifecycle or message listener.
   * @param type - Event name.
   * @param fn - Callback receiving text data or close details when available.
   * @returns Nothing.
   */
  addEventListener(type: "open" | "message" | "close" | "error", fn: (ev: {
  /** Message payload supplied by the WebSocket implementation. */
  data?: unknown;
  /** WebSocket close status code, when available. */
  code?: number;
  /** WebSocket close reason, when available. */
  reason?: string }) => void): void;
}

/** Optional factory for creating an authenticated WebSocket connection. */
 export interface SocketOptions {
  /**
   * Creates an authenticated connection from a URL and authorization header.
   * Supply a factory that supports authentication headers; browser WebSocket constructors cannot set these headers directly.
   * @param url - WebSocket endpoint URL.
   * @param authorization - Complete Basic authorization header value.
   * @returns A WebSocket-like transport.
   * @throws Connection factory errors propagate.
   */
  connect?: (url: string, authorization: string) => WebSocketLike;
}

/** Queues subscription events until the subscription ends. Use `for await` to iterate over events. */
export class Subscription<T> implements AsyncIterable<T> {
  private queue: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private done = false;

  /**
   * Creates a subscription associated with an RPC socket.
   * @param id - Subscription ID returned by the node.
   * @param topic - Subscribed topic, such as newtip or addr:<address>.
   * @param sock - Socket used to send unsubscribe requests.
   * @internal
   */
  constructor(
  /** Identifier of this entity. */
   readonly id: string,
  /** Node RPC subscription topic. */
   readonly topic: string, private readonly sock: RpcSocket) {}

  /**
   * Queues an event or delivers it to a waiting iterator unless the subscription has ended.
   * @param v - Event value to deliver.
   * @returns Nothing.
   * @internal
   */
  push(v: T): void {
    if (this.done) return;
    const w = this.waiters.shift();
    if (w) w({ value: v, done: false });
    else this.queue.push(v);
  }

  /**
   * Ends the subscription locally and completes waiting iterators.
   * Already queued events remain available; no unsubscribe request is sent.
   * @returns Nothing.
   * @internal
   */
  end(): void {
    if (this.done) return;
    this.done = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }

  /**
   * Calls a callback sequentially for each subscription event.
   * @param fn - Callback to run for each event; returned promises are awaited.
   * @returns A promise that resolves when iteration ends.
   * @throws The callback’s error if processing an event fails.
   */
  async forEach(fn: (v: T) => void | Promise<void>): Promise<void> {
    for await (const v of this) await fn(v);
  }

  /**
   * Ends local delivery and asks the node to remove the subscription.
   * @returns The node’s unsubscribe result, or false if already ended or the socket is closed.
   * @throws RpcError if the node rejects the request; connection and send errors propagate.
   */
  async unsubscribe(): Promise<boolean> {
    if (this.done) return false;
    this.end();
    return this.sock.forget(this.id);
  }

  /**
   * Creates an iterator that consumes queued and future subscription events.
   * @returns An async iterator whose return operation unsubscribes and suppresses unsubscribe errors.
   */
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        const v = this.queue.shift();
        if (v !== undefined) return Promise.resolve({ value: v, done: false });
        if (this.done) return Promise.resolve({ value: undefined, done: true });
        return new Promise((r) => this.waiters.push(r));
      },
      return: async (): Promise<IteratorResult<T>> => {
        await this.unsubscribe().catch(() => false);
        return { value: undefined, done: true };
      },
    };
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

/** Sends node RPC calls and receives subscription events over a WebSocket. */
export class RpcSocket {
  private pending = new Map<number, Pending>();
  private subs = new Map<string, Subscription<unknown>>();
  private early = new Map<string, unknown[]>();
  private closedInfo: { code: number; reason: string } | null = null;
  /** Resolves with the WebSocket close code and reason when the connection closes. */
  readonly closed: Promise<{
  /** WebSocket close status code. */
  code: number;
  /** WebSocket close reason. */
  reason: string }>;
  private onClosed!: (v: { code: number; reason: string }) => void;

  private constructor(private readonly ws: WebSocketLike) {
    this.closed = new Promise((r) => (this.onClosed = r));
  }

  /**
   * Opens a WebSocket and attaches node RPC response and subscription handlers.
   * @param url - WebSocket endpoint URL.
   * @param authorization - Complete authorization header value supplied to the connection factory.
   * @param opts - Optional connection factory; otherwise attempts to pass headers to the global WebSocket constructor.
   * @returns The socket once the open event arrives.
   * @throws Error if the global WebSocket is unavailable, the connection errors, or it closes before opening; factory errors propagate.
   */
  static connect(url: string, authorization: string, opts: SocketOptions = {}): Promise<RpcSocket> {
    const make =
      opts.connect ??
      ((u: string, a: string): WebSocketLike => {
        const Ctor = (globalThis as unknown as { WebSocket?: new (u: string, o: unknown) => WebSocketLike }).WebSocket;
        if (!Ctor) throw new Error("no global WebSocket; pass SocketOptions.connect");
        return new Ctor(u, a ? { headers: { authorization: a } } : undefined);
      });
    const ws = make(url, authorization);
    const s = new RpcSocket(ws);
    return new Promise((resolve, reject) => {
      let opened = false;
      ws.addEventListener("open", () => {
        opened = true;
        resolve(s);
      });
      ws.addEventListener("message", (ev) => s.onMessage(ev.data));
      ws.addEventListener("error", () => {
        if (!opened) reject(new Error(`websocket connection to ${url} failed`));
      });
      ws.addEventListener("close", (ev) => {
        if (!opened) reject(new Error(`websocket closed before open (${ev.code ?? 0})`));
        s.onClose(ev.code ?? 1006, ev.reason ?? "");
      });
    });
  }

  private onMessage(data: unknown): void {
    if (typeof data !== "string") return;
    let msg: unknown;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    for (const m of Array.isArray(msg) ? msg : [msg]) {
      if (!m || typeof m !== "object") continue;
      const e = m as Envelope & { method?: string; params?: { subscription?: unknown; result?: unknown } };
      if (e.method === "subscription" && e.params) {
        const id = String(e.params.subscription);
        const sub = this.subs.get(id);
        if (sub) sub.push(e.params.result);
        else {
          const q = this.early.get(id) ?? [];
          if (q.length < 256) q.push(e.params.result);
          this.early.set(id, q);
        }
        continue;
      }
      const p = typeof e.id === "number" ? this.pending.get(e.id) : undefined;
      if (!p) continue;
      this.pending.delete(e.id as number);
      try {
        p.resolve(unwrap(e));
      } catch (err) {
        p.reject(err as Error);
      }
    }
  }

  private onClose(code: number, reason: string): void {
    if (this.closedInfo) return;
    this.closedInfo = { code, reason };
    for (const p of this.pending.values()) p.reject(new Error(`websocket closed (${code}${reason ? ` ${reason}` : ""})`));
    this.pending.clear();
    for (const s of this.subs.values()) s.end();
    this.subs.clear();
    this.early.clear();
    this.onClosed(this.closedInfo);
  }

  /**
   * Sends a node RPC request over the open socket.
   * @param method - Node RPC method name.
   * @param params - Positional or named parameters; defaults to an empty array.
   * @returns The matching response result cast to T.
   * @throws RpcError if the node rejects the request; connection and send errors propagate.
   */
  call<T = unknown>(method: string, params: Params = []): Promise<T> {
    if (this.closedInfo) return Promise.reject(new Error("websocket is closed"));
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  /**
   * Subscribes to node RPC notifications for a topic.
   * @param topic - newtip, newtx, or addr:<address>.
   * @returns An async iterable subscription, including events queued before its ID response.
   * @throws RpcError if the node rejects the request; connection and send errors propagate.
   */
  async subscribe<T = unknown>(topic: string): Promise<Subscription<T>> {
    const id = String(await this.call<string>("subscribe", [topic]));
    const sub = new Subscription<T>(id, topic, this);
    this.subs.set(id, sub as Subscription<unknown>);
    for (const v of this.early.get(id) ?? []) sub.push(v as T);
    this.early.delete(id);
    return sub;
  }

  /**
   * Subscribes to chain-tip changes.
   * @returns An async iterable of tip events.
   * @throws RpcError if the node rejects the request; connection and send errors propagate.
   */
  subscribeTips(): Promise<Subscription<TipEvent>> { return this.subscribe("newtip"); }
  /**
   * Subscribes to transaction notifications.
   * @returns An async iterable of transaction events.
   * @throws RpcError if the node rejects the request; connection and send errors propagate.
   */
  subscribeTxs(): Promise<Subscription<TxEvent>> { return this.subscribe("newtx"); }
  /**
   * Subscribes to activity involving an address.
   * @param address - Address to watch.
   * @returns An async iterable of address events.
   * @throws RpcError if the node rejects the request; connection and send errors propagate.
   */
  subscribeAddress(address: string): Promise<Subscription<AddrEvent>> { return this.subscribe(`addr:${address}`); }
  /**
   * Subscribes to contract logs emitted by a program.
   * @param program - Program ID as 64 hexadecimal digits.
   * @returns An async iterable of contract log events.
   * @throws RpcError if the node rejects the request; connection and send errors propagate.
   */
  subscribeLogs(program: Hex32): Promise<Subscription<LogEvent>> { return this.subscribe(`logs:${program}`); }
  /**
   * Subscribes to state changes of a specific contract account.
   * @param id - Account ID as 64 hexadecimal digits.
   * @returns An async iterable of account change events.
   * @throws RpcError if the node rejects the request; connection and send errors propagate.
   */
  subscribeAccount(id: Hex32): Promise<Subscription<AccountEvent>> { return this.subscribe(`account:${id}`); }

  /**
   * Removes a subscription locally and asks the node to unsubscribe it.
   * @param id - Subscription ID to remove.
   * @returns The node’s result, or false if the socket is closed.
   * @throws RpcError if the node rejects the request; connection and send errors propagate.
   */
  async forget(id: string): Promise<boolean> {
    this.subs.delete(id);
    if (this.closedInfo) return false;
    return this.call<boolean>("unsubscribe", [id]);
  }

  /**
   * Closes the WebSocket and waits for pending calls and subscriptions to end.
   * @returns A promise resolved after the connection closes.
   */
  async close(): Promise<void> {
    if (!this.closedInfo) {
      try {
        this.ws.close(1000, "");
      } catch {
        this.onClose(1000, "");
      }
    }
    await this.closed;
  }
}

