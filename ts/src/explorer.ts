import { type Fetch, HttpError, requestJson, trimBase } from "./http.js";
import type { Hex32, Hex48, U64 } from "./tx.js";

/** Explorer indexing progress, chain statistics, and supply amounts; chain fields may be null before indexing has caught up. */
 export interface ExplorerStats {
  /** Network name reported by the service. */
  network: string;
  /** Indexed ledger tip height, or null before indexing begins. */
   height: number | null;
  /** Indexed chain-tip block ID, or null before indexing begins. */
   tip: Hex48 | null;
  /** Highest block height indexed by the explorer, or null before indexing begins. */
   indexed_height: number | null;
  /** Node-reported ledger height, or null if unavailable. */
   node_height: number | null;
  /** Node-reported ledger height of the latest final block, or null if unavailable. */
   final_height: number | null;
  /** Mining height of the indexed tip, or null before indexing begins. */
   mining_height: number | null;
  /** Circulating supply as a decimal string in atoms; rewards awaiting settlement are excluded. */
   supply_atoms: U64;
  /** Issued supply as BOMX decimal text. */
   supply_bomx: string;
  /** Total contract account balances as a decimal string in atoms. */
   in_contracts_atoms: U64;
  /** Reward for the next mining block as a decimal string in atoms. */
  block_reward_atoms: U64;
  /** Number of transactions in the node mempool, or null if the node has not been reached. */
   mempool_txs: number | null;
  /** Average block interval in seconds over up to the last 100 blocks; null when no interval is available. */
   avg_block_secs_last_100: number | null;
  /** Error description or details when the operation fails. */
   error?: string;
}
/** Indexed ledger block metadata, fees, and seat settlement amounts. */
 export interface ExplorerBlock {
  /** Ledger height of the block. */
  height: number;
  /** Identifier of this entity. */
   id: Hex48;
  /** Ledger slot number. */
   slot: number;
  /** Block time in Unix seconds. */
   timestamp: number;
  /** Height of the last mining block included up to this block. */
   mining_height: number;
  /** Whether the block is final according to the node. */
   final: boolean;
  /** Number of entries in `txids`: included mining-block coinbases, then transactions. */
   txs: number;
  /** Number of included mining blocks. */
   mined_blocks: number;
  /** Encoded size in bytes. */
   size: number;
  /** Total non-coinbase transaction fees as a decimal string in atoms. */
   fees_atoms: U64;
  /** Portion of the fees from AI service order settlement, as a decimal string in atoms. */
   order_fees_atoms: U64;
  /** Rewards and seat fees paid by seats settling in this block, as a decimal string in atoms. */
   settled_atoms: U64;
  /** Rewards and seat fees of seats burned in this block, as a decimal string in atoms. */
   burned_atoms: U64;
  /** Additional fields returned by the service. */
   [k: string]: unknown;
}
/** Indexed ledger block metadata with header fields, included mining blocks, and transaction IDs. */
 export type ExplorerBlockDetail = ExplorerBlock & {
  /** Parent block ID. */
  parent: Hex48;
  /** Hash of the vote key of the slot leader that signed this block. */
   leader_key: Hex48;
  /** Number of epochs finalized as of this block. */
   final_epochs: number;
  /** Commitment to the block’s transactions. */
   tx_root: Hex48;
  /** Included mining block IDs, matching the first entries of `txids`. */
   mined: Hex48[];
  /** Included mining-block coinbases, then transactions, in block order. */
   txids: Hex48[];
  /** Settlement entries created by this block, positioned after `txids`. */
   settled_txids: Hex48[];
};
/** Settlement state of a mining block's seat. */
 export interface ExplorerSeat {
  /** Mining block ID. */
   mblock_id: Hex48;
  /** Mining height of the mining block. */
   mining_height: number;
  /** Ledger height of the block that included the mining block. */
   included_height: number;
  /** Coinbase transaction ID of the mining block. */
   coinbase: Hex48;
  /** `pending` until the seat settles, then `paid` or `burned`. */
   status: "pending" | "paid" | "burned";
  /** Ledger height of the settling block, once settled. */
   settled_height?: number;
  /** Fees the seat earned as leader, as a decimal string in atoms, once settled. */
   fees_atoms?: U64;
}
/** A payment, bond, or escrow lock with its corresponding destination or order fields. */
export interface ExplorerLock {
/** Output lock category: payment, provider bond, AI service order escrow, or timed (vesting). */
 lock: "pay" | "bond" | "escrow" | "timed";
/** Mining height from which a timed output can be spent. */
 unlock_height?: number;
/** Payment destination or queried address. */
 address?: string;
/** Provider address for a bond or AI service order. */
 provider?: string;
/** AI service order ID associated with a bond, or null for an unassigned bond. */
 order?: Hex48 | null;
/** AI service order ID as 96 hexadecimal digits. */
 order_id?: Hex48 }
/** Indexed transaction details, including input and output locks and any contract receipt. */
 export interface ExplorerTx {
  /** Transaction ID as 96 hexadecimal digits. */
  txid: Hex48;
  /** Ledger height of the containing block, or null if unconfirmed. */
   height: number | null;
  /** Containing block ID, or null if unconfirmed. */
   block_id: Hex48 | null;
  /** Zero-based position in the block, counting included mining-block coinbases first, or null if unconfirmed. */
   index: number | null;
  /** Block time in Unix seconds, or null if unconfirmed. */
   timestamp: number | null;
  /** Whether the containing block is final according to the node. */
   final: boolean;
  /** Transaction kind; `settlement` marks a reward or seat-fee entry created at seat settlement. */
  kind: "coinbase" | "transfer" | "order" | "deploy" | "call" | "settlement";
  /** Seat of a coinbase or settlement entry. */
   seat?: ExplorerSeat;
  /** Settlement entry kind. */
   entry?: "reward" | "seat_fees";
  /** Total output value of a settlement entry as a decimal string in atoms. */
   value_atoms?: U64;
  /** AI service order transition performed by this transaction. */
   order_action?: string;
  /** AI service order ID as 96 hexadecimal digits. */
   order_id?: Hex48;
  /** Spent output references and their resolved lock and value when available. */
  inputs: (ExplorerLock & {
  /** Transaction ID as 96 hexadecimal digits. */
   txid: Hex48;
  /** Zero-based transaction position in the block, or null if unconfirmed. */
   index: number;
  /** Output amount as a decimal string in atoms; null when unavailable. */
   value_atoms: U64 | null })[];
  /** Declared and contract-created outputs in output-index order. */
  outputs: (ExplorerLock & {
  /** Zero-based transaction position in the block, or null if unconfirmed. */
   index: number;
  /** Whether contract execution appended this output after the declared outputs. */
   appended: boolean;
  /** Output amount as a decimal string in atoms; null when unavailable. */
   value_atoms: U64;
  /** Spending transaction ID, or null for an unspent output. */
   spent_by?: Hex48 | null })[];
  /** Transaction fee as a decimal string in atoms; null when unavailable. */
  fee_atoms: U64 | null;
  /** Amount entering contract accounts as a decimal string in atoms. */
   contract_in_atoms?: U64;
  /** Contract deployment or invocation details. */
  contract?: {
  /** Contract program account ID. */
   program_id: Hex32;
  /** Ordered contract account access list. */
   accounts: {
  /** Identifier of this entity. */
   id: Hex32;
  /** Whether the contract may modify this account. */
   writable: boolean }[];
  /** Encoded deployed program size in bytes. */
   code_bytes?: number };
  /** Contract execution receipt associated with this transaction. */
  receipt?: {
  /** Whether the operation succeeded. */
   ok: boolean;
  /** Gas units consumed by execution. */
   gas_used: number;
  /** Contract log payloads encoded as hexadecimal text. */
   logs: string[];
  /** Program IDs identifying the source of each corresponding log. */
   log_programs: Hex32[] };
  /** Encoded size in bytes; absent for settlement entries. */
  size?: number;
  /** Additional fields returned by the service. */
   [k: string]: unknown;
}
/** The latest contract account state fetched from the node. */
 export interface ExplorerAccount {
  /** Identifier of this entity. */
  id: Hex32;
  /** Network name reported by the service. */
   network: string;
  /** Source of this account state; always the node. */
   source: "node";
  /** Highest block height indexed by the explorer, or null before indexing begins. */
   indexed_height: number | null;
  /** Node chain-tip height at which the account state was read. */
   node_height: number;
  /** `latest` when the node has the account; `absent` when only indexed history remains, in which case the state fields are omitted. */
   state: "latest" | "absent";
  /** Owning contract program ID, or the protocol ownership marker; present when state is `latest`. */
   owner?: Hex32;
  /** Whether the owner is the loader, no owner, or a contract program; present when state is `latest`. */
   owner_kind?: "loader" | "unowned" | "program";
  /** Whether the account contains executable contract code; present when state is `latest`. */
  executable?: boolean;
  /** Balance as a decimal string in atoms; present when state is `latest`. */
   balance_atoms?: U64;
  /** Balance as BOMX decimal text; present when state is `latest`. */
   balance_bomx?: string;
  /** Total account data length in bytes; present when state is `latest`. */
   data_len?: number;
  /** First 256 bytes of account data as hexadecimal text; present when state is `latest`. */
   data_hex?: string;
  /** Whether data_hex omits part of the stored account data; present when state is `latest`. */
   data_truncated?: boolean;
  /** Commitment to the full account value; present when state is `latest`. */
   value_hash?: Hex48;
  /** Page of indexed transactions that referenced the account, newest first. */
   txs: {
  /** Transaction ID. */
   txid: Hex48;
  /** Block height of the transaction. */
   height: number;
  /** Whether the transaction succeeded. */
   ok: boolean;
  /** Whether the account was writable in the call. */
   writable: boolean;
  /** Whether the account was the called program. */
   program: boolean;
  /** Whether the transaction deployed the account. */
   deploy: boolean }[];
}
/** Address balances, mining totals, and a page of indexed transactions. */
 export interface ExplorerAddress {
  /** Payment destination or queried address. */
  address: string;
  /** Unspent payment balance as a decimal string in atoms. */
   balance_atoms: U64;
  /** Rewards of included mining blocks whose seats have not settled, as a decimal string in atoms. */
   pending_atoms: U64;
  /** Amount locked in provider bonds as a decimal string in atoms. */
   bonded_atoms: U64;
  /** Total settled rewards and seat fees as a decimal string in atoms. */
   mined_atoms: U64;
  /** Total settled rewards and seat fees as BOMX decimal text. */
   mined_bomx: string;
  /** Number of paid seats whose coinbase paid the address. */
   mined_blocks: number;
  /** Total indexed transaction count for the address. */
   tx_count: number;
  /** Transactions in this result. */
  txs: {
  /** Transaction ID as 96 hexadecimal digits. */
   txid: Hex48;
  /** Block height associated with this result. */
   height: number;
  /** Signed balance change as a decimal string in atoms. */
   delta_atoms: string;
  /** Additional fields returned by the service. */
   [k: string]: unknown }[];
  /** Additional fields returned by the service. */
   [k: string]: unknown;
}
/** Indexed AI service order participants, amounts, deadlines, and event history. */
 export interface ExplorerOrder {
  /** AI service order ID as 96 hexadecimal digits. */
  order_id: Hex48;
  /** Current transaction or AI service order status. */
   status: "open" | "closing" | "pending_delivery" | "disputed" | "closed";
  /** Customer address for the AI service order. */
   customer: string;
  /** Provider address for a bond or AI service order. */
   provider: string;
  /** AI service order budget as a decimal string in atoms. */
  budget_atoms: U64;
  /** Cumulative settled amount as a decimal string in atoms. */
   settled_atoms: U64;
  /** Latest receipt or preauthorization sequence number. */
   seq: number | string;
  /** Assessed provider penalty as a decimal string in atoms. */
   penalty_atoms: U64;
  /** Challenge, review, and arbitration durations in blocks, plus any active deadline block heights. */
   deadlines: Record<string, number>;
  /** Indexed AI service order transitions in the returned history. */
  events: {
  /** Block height associated with this result. */
   height: number;
  /** Transaction ID as 96 hexadecimal digits. */
   txid: Hex48;
  /** AI service order transition name. */
   action: string;
  /** Cumulative settled amount as a decimal string in atoms. */
   settled_atoms: U64 }[];
  /** Additional fields returned by the service. */
   [k: string]: unknown;
}
/** A mining-height interval with a constant block reward. */
 export interface SupplyRange {
/** First mining height in the reward interval, inclusive. */
 height_from: number;
/** Last mining height in the reward interval, inclusive. */
 height_to: number | null;
/** Block reward as a decimal string in atoms. */
 reward_atoms: U64 }
/** An explorer search result identifying a block, transaction, address, or AI service order. */
 export interface SearchHit {
/** Connection or entity category. */
 kind: "block" | "tx" | "address" | "order";
/** Identifier or address to use for the matching explorer lookup. */
 key: string }

/** Pagination options for explorer block and address queries. */
 export interface Page {
/** Exclusive block-height cursor for older results. */
 before?: number;
/** Maximum number of results requested. */
 limit?: number }

/**
 * Reads chain data from the explorer HTTP API.
 * Amounts are decimal strings in atoms unless a field states otherwise; 1 BOMX = 100 000 000 atoms. Lookup methods return null on HTTP 404.
 * @example
 * ```ts
 * import { Explorer } from "@bombyx/sdk";
 * const explorer = new Explorer({ url: "http://127.0.0.1:8094" });
 * const stats = await explorer.stats();
 * const latest = await explorer.block(stats.height);
 * console.log(latest?.id);
 * ```
 */
export class Explorer {
  private readonly base: string;
  private readonly f: Fetch;

  /**
   * Creates an explorer client without making a request.
   * @param o - Explorer base URL and optional fetch-compatible transport; defaults to global fetch.
   */
  constructor(o: {
  /** Explorer HTTP base URL. */
  url: string;
  /** Optional fetch-compatible transport; defaults to global fetch. */
  fetch?: Fetch }) {
    this.base = trimBase(o.url);
    this.f = o.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /**
   * Requests JSON from an explorer API path.
   * @param path - Path appended to the base URL, beginning with a slash.
   * @param query - Query values; undefined entries are omitted and values are URL-encoded.
   * @returns The parsed response body cast to T without shape validation.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   */
  async get<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
    const q = Object.entries(query).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
    const { body } = await requestJson(this.f, `${this.base}${path}${q.length ? `?${q.join("&")}` : ""}`, { headers: { accept: "application/json" } });
    return body as T;
  }

  private async find<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T | null> {
    try {
      return await this.get<T>(path, query);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return null;
      throw e;
    }
  }

  /**
   * Reads explorer statistics.
   * @returns Chain status, indexing progress, and supply amounts.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   */
  stats(): Promise<ExplorerStats> { return this.get("/api/stats"); }
  /**
   * Lists indexed blocks.
   * @param p - Optional exclusive before height and result limit.
   * @returns The returned page of block summaries.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   */
  blocks(p: Page = {}): Promise<ExplorerBlock[]> { return this.get("/api/blocks", { ...p }); }
  /**
   * Looks up an indexed block by height or ID.
   * @param heightOrId - Block height or 96-digit hexadecimal block ID.
   * @returns Block details, or null on HTTP 404.
   * @throws HttpError for non-404 unsuccessful responses or invalid JSON; transport errors propagate.
   */
  block(heightOrId: number | Hex48): Promise<ExplorerBlockDetail | null> { return this.find(`/api/block/${encodeURIComponent(String(heightOrId))}`); }
  /**
   * Looks up an indexed transaction.
   * @param txid - Transaction ID as 96 hexadecimal digits.
   * @returns Transaction details, or null on HTTP 404.
   * @throws HttpError for non-404 unsuccessful responses or invalid JSON; transport errors propagate.
   */
  tx(txid: Hex48): Promise<ExplorerTx | null> { return this.find(`/api/tx/${encodeURIComponent(txid)}`); }
  /**
   * Reads the latest contract account state.
   * @param id - Account ID as 64 hexadecimal digits.
   * @returns Account details, or null on HTTP 404.
   * @throws HttpError for non-404 unsuccessful responses or invalid JSON; transport errors propagate.
   */
  account(id: Hex32): Promise<ExplorerAccount | null> { return this.find(`/api/account/${encodeURIComponent(id)}`); }
  /**
   * Reads balances and a page of transactions for an address.
   * @param addr - Address to look up.
   * @param p - Optional exclusive before height and transaction limit.
   * @returns Address details, or null on HTTP 404.
   * @throws HttpError for non-404 unsuccessful responses or invalid JSON; transport errors propagate.
   */
  address(addr: string, p: Page = {}): Promise<ExplorerAddress | null> { return this.find(`/api/address/${encodeURIComponent(addr)}`, { ...p }); }
  /**
   * Looks up an AI service order.
   * @param id - AI service order ID as 96 hexadecimal digits.
   * @returns Order details, or null on HTTP 404.
   * @throws HttpError for non-404 unsuccessful responses or invalid JSON; transport errors propagate.
   */
  order(id: Hex48): Promise<ExplorerOrder | null> { return this.find(`/api/order/${encodeURIComponent(id)}`); }
  /**
   * Lists pending transactions reported by the explorer.
   * @param limit - Optional maximum result count.
   * @returns Transaction IDs, sizes in bytes, and fees in decimal-string atoms when available.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   */
  mempool(limit?: number): Promise<{
  /** Transaction ID as 96 hexadecimal digits. */
  txid: Hex48;
  /** Full encoded transaction size in bytes. */
  size: number;
  /** Transaction fee as a decimal string in atoms, or null when unavailable. */
  fee_atoms?: U64 | null }[]> { return this.get("/api/mempool", { limit }); }
  /**
   * Reads the block-reward schedule over a mining-height range.
   * @param range - Optional start and end mining heights.
   * @returns Intervals with their block rewards in decimal-string atoms.
   * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
   */
  supply(range: {
  /** First mining height to include; the service defaults to zero. */
  from?: number;
  /** Last mining height to include; the service defaults to the indexed tip's mining height. */
  to?: number } = {}): Promise<SupplyRange[]> { return this.get("/api/supply", { ...range }); }
  /**
   * Searches the explorer for a block, transaction, address, or AI service order.
   * @param q - Block height, ID, or address to resolve.
   * @returns A matching entity and lookup key, or null on HTTP 404.
   * @throws HttpError for non-404 unsuccessful responses or invalid JSON; transport errors propagate.
   */
  search(q: string): Promise<SearchHit | null> { return this.find("/api/search", { q }); }
}
