import { Tag, fail, fromHex, le, taggedHash, toHex } from "./bytes.js";
import { OUTPUT, decode, decodeTxValue, encode, encodeTxValue } from "./codec.js";

/**
 * A 48-byte hash, such as a transaction, block, or order ID, encoded as 96 lowercase hexadecimal characters.
 */
export type Hex48 = string;
/**
 * A 32-byte address, program ID, or account ID encoded as 64 lowercase hexadecimal characters.
 */
export type Hex32 = string;
/**
 * An unsigned 64-bit integer as a canonical decimal string; monetary values are atoms, with 1 BOMX = 100 000 000 atoms.
 */
export type U64 = string;

/**
 * Identifies a transaction output by transaction ID and zero-based output index.
 */
export interface Prev {
  /** Transaction ID containing the referenced output. */
  txid: Hex48;
  /** Zero-based output index in the referenced transaction. */
  index: number }
/**
 * A spending input with a single-key, threshold, or reference witness encoded as lowercase hexadecimal.
 * Threshold witnesses contain exactly `m` signatures with strictly increasing, zero-based `key_index` values.
 * A reference witness omits `policy`: the spender's address registered it with an earlier signed spend, and the chain resolves it from there.
 */
export type Input = Prev & ({
  /** Spending policy as lowercase hexadecimal. */
  policy: string;
  /** ML-DSA-65 signature as lowercase hexadecimal. */
  signature: string } | {
  /** Spending policy as lowercase hexadecimal. */
  policy: string;
  /** Exactly the policy threshold number of signatures, ordered by increasing key index. */
  sigs: {
    /** Zero-based public-key index in the threshold policy. */
    key_index: number;
    /** ML-DSA-65 signature as lowercase hexadecimal. */
    signature: string }[] } | {
  /** 1–7 signatures checked against the registered policy; a single-key policy takes one with `key_index` 0. */
  sigs: {
    /** Zero-based public-key index in the registered policy. */
    key_index: number;
    /** ML-DSA-65 signature as lowercase hexadecimal. */
    signature: string }[] });
/**
 * A single-key off-chain authorization containing a hexadecimal policy and ML-DSA-65 signature.
 */
export interface Auth {
  /** Single-key policy as lowercase hexadecimal, including its two-byte prefix. */
  policy: string;
  /** ML-DSA-65 signature as lowercase hexadecimal. */
  signature: string }
/**
 * Defines the participants, atom-denominated amounts, and block-count time windows of an AI service order.
 */
export interface Terms {

  /** Raw address hash of the customer. */
  customer: Hex32;
  /** Raw address hash of the provider. */
  provider: Hex32;
  /** Raw address hash of the gateway authorizing result availability. */
  gateway: Hex32;
  /** Raw address hash of the arbitrator resolving disputes. */
  arbitrator: Hex32;

  /** Total customer escrow budget as a decimal string in atoms. */
  budget: U64;
  /** Required provider bond as a decimal string in atoms. */
  bond_required: U64;
  /** Customer dispute deposit as a decimal string in atoms. */
  dispute_deposit: U64;
  /** Maximum provider penalty as a decimal string in atoms. */
  max_penalty: U64;

  /** Challenge window for closing an order, measured in blocks. */
  challenge_blocks: number;
  /** Customer delivery review window, measured in blocks. */
  review_blocks: number;
  /** Arbitrator ruling window, measured in blocks. */
  arb_blocks: number;
}
/**
 * Defines a payment, provider bond, or AI service order escrow output lock.
 * Amounts are decimal strings in atoms; sequences and block heights are unsigned decimal strings.
 * A bond with `order: null` is unbound; escrow `closing` and `pending` are null when those states are absent.
 */
export type Lock =
  | {
  /** Lock variant discriminator. */
  type: "pay";
  /** Raw address hash authorized to spend this payment. */
  address: Hex32 }
  | {
  /** Lock variant discriminator. */
  type: "timed";
  /** Raw address hash authorized to spend this output once unlocked. */
  address: Hex32;
  /** Mining height from which the output can be spent, as an unsigned decimal string. */
  unlock: U64 }
  | {
  /** Lock variant discriminator. */
  type: "bond";
  /** Raw address hash of the provider owning the bond. */
  provider: Hex32;
  /** Bound AI service order ID, or null for an unbound bond. */
  order: Hex48 | null }
  | {

  /** Lock variant discriminator. */
  type: "escrow";
  /** AI service order ID controlled by this escrow. */
  order_id: Hex48;
  /** Participants, monetary limits, and timing windows for this order. */
  terms: Terms;
  /** Cumulative settled amount as a decimal string in atoms. */
  settled: U64;
  /** Current order sequence as an unsigned decimal string. */
  seq: U64;
  /** Accumulated provider penalty as a decimal string in atoms. */
  penalty: U64;

  /** Pending close state, or null if no close is in progress. */
  closing: {
    /** Proposed cumulative settlement as a decimal string in atoms. */
    cumulative: U64;
    /** Receipt sequence used for closing, as an unsigned decimal string. */
    seq: U64;
    /** Closing challenge deadline as a decimal block height. */
    deadline: U64 } | null;

  /** Delivered preauthorization awaiting review or arbitration, or null when absent. */
  pending: {

    /** Delivered preauthorization sequence as an unsigned decimal string. */
    seq: U64;
    /** Authorized cumulative settlement including this delivery, as a decimal string in atoms. */
    cumulative: U64;
    /** Authorized delivery price as a decimal string in atoms. */
    price: U64;
    /** Hash committing to the authorized input. */
    input_commitment: Hex48;
    /** Hash committing to the delivered result. */
    result_commitment: Hex48;

    /** Customer review deadline as a decimal block height. */
    review_deadline: U64;
    /** Arbitrator deadline as a decimal block height, or null if no dispute is pending. */
    arb_deadline: U64 | null;
      } | null;
    };
/**
 * A transaction output pairing an atom-denominated value with its spending lock.
 */
export interface Output {
  /** Output value as a decimal string in atoms; 1 BOMX = 100 000 000 atoms. */
  value: U64;
  /** Conditions controlling how the output can be spent. */
  lock: Lock }
/**
 * A customer-signed receipt authorizing cumulative settlement for an AI service order sequence.
 */
export interface Receipt {
  /** Receipt sequence as an unsigned decimal string. */
  seq: U64;
  /** Total authorized settlement as a decimal string in atoms. */
  cumulative: U64;
  /** Customer authorization over the receipt fields. */
  auth: Auth }
/**
 * An AI service order transition with the authorizations required by its action type.
 * Amounts are decimal strings in atoms; `anchor` and deadlines are block heights.
 * `deliver.batch` carries customer preauthorization, while `gateway` authorizes the delivered result.
 */
export type Action =
  | {
  /** AI service order action discriminator. */
  type: "checkpoint";
  /** Customer receipt used by this action; null where the action permits no receipt. */
  receipt: Receipt;
  /** Provider authorization over the receipt sequence and cumulative amount. */
  provider: Auth }
  | {
  /** AI service order action discriminator. */
  type: "coop_close";
  /** Agreed cumulative settlement as a decimal string in atoms. */
  cumulative: U64;
  /** Customer authorization for cooperative closing. */
  customer: Auth;
  /** Provider authorization for cooperative closing. */
  provider: Auth }
  | {
  /** AI service order action discriminator. */
  type: "start_close";
  /** Participant initiating the close. */
  initiator: "customer" | "provider";
  /** Authorization by the initiator for start-close, customer for dispute, or arbitrator for ruling. */
  auth: Auth;
  /** Customer receipt used by this action; null where the action permits no receipt. */
  receipt: Receipt | null;
  /** Anchor block height as an unsigned decimal string. */
  anchor: U64 }
  | {
  /** AI service order action discriminator. */
  type: "challenge";
  /** Customer receipt used by this action; null where the action permits no receipt. */
  receipt: Receipt;
  /** Provider authorization over the receipt sequence and cumulative amount. */
  provider: Auth }
  | {
  /** AI service order action discriminator. */
  type: "finalize" }
  | {

  /** AI service order action discriminator. */
  type: "deliver";

  /** Customer preauthorization for the delivered batch. */
  batch: {
    /** Preauthorization sequence as an unsigned decimal string. */
    seq: U64;
    /** Authorized cumulative settlement including this batch, as a decimal string in atoms. */
    cumulative: U64;
    /** Authorized batch price as a decimal string in atoms. */
    price: U64;
    /** Last permitted delivery block height as an unsigned decimal string. */
    deliver_by: U64;
    /** Hash committing to the authorized input. */
    input_commitment: Hex48;
    /** Customer signature authorizing these batch fields. */
    auth: Auth };

  /** Hash committing to the delivered result. */
  result_commitment: Hex48;
  /** Gateway authorization over the sequence and result commitment. */
  gateway: Auth;
  /** Provider authorization over the delivery and optional attached receipt. */
  provider: Auth;
  /** Customer receipt used by this action; null where the action permits no receipt. */
  receipt: Receipt | null;
  /** Anchor block height as an unsigned decimal string. */
  anchor: U64;
    }
  | {
  /** AI service order action discriminator. */
  type: "dispute";
  /** Authorization by the initiator for start-close, customer for dispute, or arbitrator for ruling. */
  auth: Auth;
  /** Anchor block height as an unsigned decimal string. */
  anchor: U64 }
  | {
  /** AI service order action discriminator. */
  type: "ruling";
  /** Whether the arbitrator rules in favor of the provider. */
  for_provider: boolean;
  /** Provider penalty imposed by the ruling, as a decimal string in atoms. */
  penalty: U64;
  /** Authorization by the initiator for start-close, customer for dispute, or arbitrator for ruling. */
  auth: Auth }
  | {
  /** AI service order action discriminator. */
  type: "expire" };
/**
 * A contract invocation with ordered accounts, hexadecimal instruction data, and gas limits.
 */
export interface Call {

  /** ID of the contract program to invoke. */
  program: Hex32;

  /** Accounts supplied to the program in instruction order. */
  accounts: {
    /** Account ID. */
    id: Hex32;
    /** Whether the call may modify this account. */
    writable: boolean }[];

  /** Instruction data as lowercase hexadecimal. */
  data: string;

  /** Optional funding deposit into one supplied account; null for no deposit. */
  deposit: {
    /** Zero-based index of the recipient in `accounts`. */
    account: number;
    /** Deposit as a decimal string in atoms. */
    amount: U64 } | null;

  /** Maximum gas units available to the call, as an unsigned decimal string. */
  gas_limit: U64;

  /** Price per gas unit in atoms, as an unsigned decimal string. */
  gas_price: U64;
}
/**
 * A decoded coinbase, transfer, AI service order, contract deployment, or contract call transaction.
 * Byte fields are lowercase hexadecimal; amounts are decimal strings in atoms.
 * `funding` supplies signed spending inputs, and deployment `code` contains WebAssembly bytes.
 */
export type Tx =
  | {
  /** Transaction variant discriminator. */
  kind: "coinbase";
  /** Coinbase block height as an unsigned decimal string. */
  height: U64;
  /** Explicit transaction outputs in encoded order. */
  outputs: Output[] }
  | {
  /** Transaction variant discriminator. */
  kind: "transfer";
  /** Transfer spending inputs and their witnesses. */
  inputs: Input[];
  /** Explicit transaction outputs in encoded order. */
  outputs: Output[] }
  | {
  /** Transaction variant discriminator. */
  kind: "order";
  /** Previous escrow output consumed by the order action. */
  escrow_in: Prev;
  /** Previous provider bond output, or null when none is supplied. */
  bond_in: Prev | null;
  /** AI service order state transition. */
  action: Action;
  /** Signed inputs funding fees, deposits, or outputs. */
  funding: Input[];
  /** Explicit transaction outputs in encoded order. */
  outputs: Output[] }
  | {
  /** Transaction variant discriminator. */
  kind: "deploy";
  /** Signed inputs funding fees, deposits, or outputs. */
  funding: Input[];
  /** Contract WebAssembly code as lowercase hexadecimal. */
  code: string;
  /** Deterministic deployment: the program ID becomes H(authority, salt, code); null derives it from the txid. */
  salt: {
  /** Address that must sign the first funding input. */
  authority: Hex32;
  /** 32-byte salt chosen by the authority. */
  salt: Hex32 } | null;
  /** Explicit transaction outputs in encoded order. */
  outputs: Output[] }
  | {
  /** Transaction variant discriminator. */
  kind: "call";
  /** Signed inputs funding fees, deposits, or outputs. */
  funding: Input[];
  /** Contract program, accounts, data, and gas settings. */
  call: Call;
  /** Explicit transaction outputs in encoded order. */
  outputs: Output[] };

/**
 * Encodes a complete transaction including its spending witnesses.
 * @param tx - Transaction with canonical decimal strings and lowercase hexadecimal byte fields.
 * @returns Canonical full transaction bytes, including the version byte.
 * @throws BombyxError - For malformed fields, invalid policies or witness structure, out-of-range values, or exceeded size limits; signatures are not cryptographically verified.
 * @example
 * ```ts
 * import { encodeTx, decodeTx, type Tx } from "@bombyx/sdk";
 *
 * function serializeSignedTransfer(tx: Extract<Tx, { kind: "transfer" }>) {
 *   const bytes = encodeTx(tx);
 *   console.log(decodeTx(bytes).kind); // "transfer"
 *   return bytes;
 * }
 * ```
 */
export const encodeTx = (tx: Tx): Uint8Array => encodeTxValue(tx).full;
/**
 * Encodes a transaction without appended spending witnesses.
 * @param tx - Complete transaction; witnesses are still validated while encoding.
 * @returns The byte prefix used to derive the transaction ID and signing digest.
 * @throws BombyxError - For malformed fields or witnesses, out-of-range values, or exceeded full-transaction size limits.
 */
export const encodeStripped = (tx: Tx): Uint8Array => encodeTxValue(tx).stripped;

/**
 * Decodes a full transaction while enforcing field encodings, size limits, and complete consumption.
 * Spending signatures and threshold witness key-index order are not verified by decoding.
 * @param bytes - Full transaction bytes or even-length lowercase hexadecimal text.
 * @returns The decoded transaction with amounts in decimal atom strings.
 * @throws BombyxError - For invalid hexadecimal, version, flags, policies, lengths, amounts, or trailing bytes.
 */
export function decodeTx(bytes: Uint8Array | string): Tx {
  return decodeTxValue(typeof bytes === "string" ? fromHex(bytes, undefined, "tx") : bytes).tx as unknown as Tx;
}

/**
 * Hashes the stripped transaction encoding to derive its transaction ID.
 * @param tx - Complete transaction whose fields and witnesses can be encoded.
 * @returns A 48-byte transaction ID as lowercase hexadecimal.
 * @throws BombyxError - If transaction encoding fails.
 */
export const txid = (tx: Tx): Hex48 => toHex(taggedHash(Tag.TX_ID, encodeStripped(tx)));
/**
 * Hashes the full transaction encoding to derive its witness transaction ID.
 * @param tx - Complete transaction including spending witnesses.
 * @returns A 48-byte witness transaction ID as lowercase hexadecimal.
 * @throws BombyxError - If transaction encoding fails.
 */
export const wtxid = (tx: Tx): Hex48 => toHex(taggedHash(Tag.WTX_ID, encodeTx(tx)));

/**
 * Selects the spending inputs that require transaction signatures.
 * @param tx - Transaction to inspect.
 * @returns The original transfer `inputs` or order/deploy/call `funding` array; a new empty array for coinbase.
 */
export function signedInputs(tx: Tx): Input[] {
  switch (tx.kind) {
    case "coinbase": return [];
    case "transfer": return tx.inputs;
    default: return tx.funding;
  }
}

/**
 * Encodes a transaction output using the canonical binary format.
 * @param o - Output with a decimal atom value and spending lock.
 * @returns The encoded output bytes.
 * @throws BombyxError - For malformed fields, invalid amounts, or invalid lock encodings.
 */
export const encodeOutput = (o: Output): Uint8Array => encode(OUTPUT, o, "output");
/**
 * Decodes one transaction output and rejects trailing bytes.
 * @param b - Output bytes or even-length lowercase hexadecimal text.
 * @returns The output with its value expressed as a decimal atom string.
 * @throws BombyxError - For invalid hexadecimal, truncated or trailing data, invalid lock tags or flags, or out-of-range amounts.
 */
export const decodeOutput = (b: Uint8Array | string): Output =>
  decode(OUTPUT, typeof b === "string" ? fromHex(b, undefined, "output") : b, "output") as unknown as Output;

/**
 * Derives the signature digest for one spending input, binding its ordered spent outputs and chain ID.
 * @param chainId - Raw chain ID bytes; the caller supplies the expected 48-byte ID.
 * @param tx - Transaction to sign, with structurally valid witnesses.
 * @param spent - Previous outputs in the same order as `signedInputs(tx)`.
 * @param index - Zero-based index into the signing inputs.
 * @returns The 48-byte domain-separated signature digest.
 * @throws BombyxError - If the spent-output count differs, the index is out of range, or transaction/output encoding fails.
 */
export function sighash(chainId: Uint8Array, tx: Tx, spent: Output[], index: number): Uint8Array {
  const n = signedInputs(tx).length;
  if (spent.length !== n) fail("format", `spent: ${spent.length} outputs for ${n} signed inputs`);
  if (!Number.isInteger(index) || index < 0 || index >= n) fail("range", `input index ${index} out of range`);
  return taggedHash(Tag.SIGHASH, chainId, encodeStripped(tx), le(n, 2), ...spent.map(encodeOutput), le(index, 2));
}

