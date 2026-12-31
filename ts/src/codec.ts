import { MAX_AMOUNT, Reader, U64_MAX, Writer, fail, fromHex, le, parseDec, toHex } from "./bytes.js";
import { MAX_KEYS, MAX_POLICY_LEN, POLICY_LEN, SIG_LEN, checkPolicy, checkSpendPolicy } from "./address.js";

type Fields = readonly (readonly [string, Spec])[];
/**
 * Describes the canonical binary encoding of a value.
 * `hash` is a 48-byte hash and `id` a 32-byte address or account ID; both, like byte strings, use lowercase hexadecimal.
 * `u64` uses decimal strings, and `amt` uses decimal strings in atoms.
 * Small integers use numbers, optional values use `null`, and struct fields are encoded in declaration order.
 */
export type Spec =
  | "hash" | "id" | "u8" | "u16" | "u32" | "u64" | "amt" | "bool"
  | {
  /** Maximum byte-string length, encoded with a four-byte length prefix. */
  readonly bytes: number;
  /** Optional validation of a single-key policy or ML-DSA-65 signature encoding. */
  readonly kind?: "policy" | "sig" }
  | {
  /** Variant names in their one-byte discriminator order. */
  readonly enum: readonly string[] }
  | {
  /** Schema for the value following a presence flag; absent values use null. */
  readonly opt: Spec }
  | {
  /** Schema for each element of a length-prefixed list. */
  readonly list: Spec;
  /** Maximum number of list elements. */
  readonly max: number }
  /** Signing inputs: the stripped encoding holds only prev; witnesses (policy, signature) are appended in order at the end of the transaction. */
  | {
  /** Maximum signing-input count; transaction witnesses follow the stripped encoding. */
  readonly ins: number }
  | {
  /** Ordered pairs of field names and their encoding schemas. */
  readonly struct: Fields }
  | {
  /** Name of the property selecting the tagged union variant. */
  readonly union: string;
  /** Maps each variant name to its byte tag and ordered field schemas. */
  readonly variants: Readonly<Record<string, readonly [number, Fields]>> };

/**
 * A decoded codec value using JSON-compatible primitives, arrays, and objects; amounts are decimal strings in atoms.
 */
export type Value = string | number | boolean | null | Value[] | {
  /** Decoded values keyed by field name. */
  [k: string]: Value
};
type Obj = { [k: string]: Value };

export const TX_V1 = 1;
export const MAX_TX_BYTES = 1 << 20;
export const MAX_INPUTS = 1_000;
export const MAX_OUTPUTS = 4_000;
export const MAX_COINBASE_OUTPUTS = 256;
export const MAX_CODE = 512 * 1024;
export const MAX_CALL_DATA = 16 * 1024;
export const MAX_CALL_ACCOUNTS = 31;

const S = (...f: (readonly [string, Spec])[]): Spec => ({ struct: f });
const opt = (s: Spec): Spec => ({ opt: s });
const U = (key: string, ...vs: [string, number, Fields][]): Spec => ({
  union: key,
  variants: Object.fromEntries(vs.map(([n, t, f]) => [n, [t, f] as const])),
});

const POLICY: Spec = { bytes: POLICY_LEN, kind: "policy" };
const SIG: Spec = { bytes: SIG_LEN, kind: "sig" };
/**
 * Encoding schema for a previous-output reference: a 48-byte transaction ID and a 16-bit output index.
 */
export const PREV = S(["txid", "hash"], ["index", "u16"]);
/**
 * Encoding schema for AI service order participants, atom-denominated amounts, and block-count time windows.
 */
export const TERMS = S(
  ["customer", "id"], ["provider", "id"], ["gateway", "id"], ["arbitrator", "id"],
  ["budget", "amt"], ["bond_required", "amt"], ["dispute_deposit", "amt"], ["max_penalty", "amt"],
  ["challenge_blocks", "u32"], ["review_blocks", "u32"], ["arb_blocks", "u32"],
);
const CLOSING = S(["cumulative", "amt"], ["seq", "u64"], ["deadline", "u64"]);
const PENDING = S(
  ["seq", "u64"], ["cumulative", "amt"], ["price", "amt"], ["input_commitment", "hash"],
  ["result_commitment", "hash"], ["review_deadline", "u64"], ["arb_deadline", opt("u64")],
);
/**
 * Tagged encoding schema for payment, provider bond, AI service order escrow, and timed (vesting) locks.
 */
export const LOCK = U("type",
  ["pay", 0, [["address", "id"]]],
  ["bond", 1, [["provider", "id"], ["order", opt("hash")]]],
  ["timed", 3, [["address", "id"], ["unlock", "u64"]]],
  ["escrow", 2, [["order_id", "hash"], ["terms", TERMS], ["settled", "amt"], ["seq", "u64"],
    ["penalty", "amt"], ["closing", opt(CLOSING)], ["pending", opt(PENDING)]]],
);
/**
 * Encoding schema for an atom-denominated output value and its spending lock.
 */
export const OUTPUT = S(["value", "amt"], ["lock", LOCK]);
/**
 * Encoding schema for a single-key authorization policy and ML-DSA-65 signature.
 */
export const AUTH = S(["policy", POLICY], ["signature", SIG]);
const RECEIPT = S(["seq", "u64"], ["cumulative", "amt"], ["auth", AUTH]);
const BATCH = S(["seq", "u64"], ["cumulative", "amt"], ["price", "amt"], ["deliver_by", "u64"],
  ["input_commitment", "hash"], ["auth", AUTH]);
const ACTION = U("type",
  ["checkpoint", 0, [["receipt", RECEIPT], ["provider", AUTH]]],
  ["coop_close", 1, [["cumulative", "amt"], ["customer", AUTH], ["provider", AUTH]]],
  ["start_close", 2, [["initiator", { enum: ["customer", "provider"] }], ["auth", AUTH],
    ["receipt", opt(RECEIPT)], ["anchor", "u64"]]],
  ["challenge", 3, [["receipt", RECEIPT], ["provider", AUTH]]],
  ["finalize", 4, []],
  ["deliver", 5, [["batch", BATCH], ["result_commitment", "hash"], ["gateway", AUTH],
    ["provider", AUTH], ["receipt", opt(RECEIPT)], ["anchor", "u64"]]],
  ["dispute", 6, [["auth", AUTH], ["anchor", "u64"]]],
  ["ruling", 7, [["for_provider", "bool"], ["penalty", "amt"], ["auth", AUTH]]],
  ["expire", 8, []],
);
const CALL = S(
  ["program", "id"],
  ["accounts", { list: S(["id", "id"], ["writable", "bool"]), max: MAX_CALL_ACCOUNTS }],
  ["data", { bytes: MAX_CALL_DATA }],
  ["deposit", opt(S(["account", "u8"], ["amount", "amt"]))],
  ["gas_limit", "u64"], ["gas_price", "u64"],
);
const OUTS: Spec = { list: OUTPUT, max: MAX_OUTPUTS };
const INS: Spec = { ins: MAX_INPUTS };
/**
 * Tagged schema for transaction contents; use `encodeTx` and `decodeTx` for version bytes and spending witnesses.
 */
export const TX = U("kind",
  ["coinbase", 0, [["height", "u64"], ["outputs", { list: OUTPUT, max: MAX_COINBASE_OUTPUTS }]]],
  ["transfer", 1, [["inputs", INS], ["outputs", OUTS]]],
  ["order", 2, [["escrow_in", PREV], ["bond_in", opt(PREV)], ["action", ACTION], ["funding", INS], ["outputs", OUTS]]],
  ["deploy", 3, [["funding", INS], ["code", { bytes: MAX_CODE }], ["salt", opt(S(["authority", "id"], ["salt", "id"]))], ["outputs", OUTS]]],
  ["call", 4, [["funding", INS], ["call", CALL], ["outputs", OUTS]]],
);

const UINT_W = { u8: 1, u16: 2, u32: 4 } as const;

function checkKind(b: Uint8Array, kind: "policy" | "sig" | undefined, what: string): void {
  if (kind === "policy") checkPolicy(b, what);
  if (kind === "sig" && b.length !== SIG_LEN) fail("format", `${what}: signature must be ${SIG_LEN} bytes`);
}

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function keysExact(v: unknown, names: readonly string[], what: string): asserts v is Obj {
  const ok = isObj(v) && Object.keys(v).length === names.length && names.every((n) => Object.hasOwn(v, n));
  if (!ok) fail("format", `${what}: keys ${isObj(v) ? Object.keys(v).sort().join(",") : JSON.stringify(v)}, expected ${[...names].sort().join(",")}`);
}

function enc(spec: Spec, v: unknown, out: Writer, wit: Obj[], what: string): void {
  if (spec === "hash") {
    out.push(fromHex(v as string, 48, what));
  } else if (spec === "id") {
    out.push(fromHex(v as string, 32, what));
  } else if (spec === "u8" || spec === "u16" || spec === "u32") {
    const w = UINT_W[spec];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v >= 2 ** (8 * w)) fail("range", `${what}: ${JSON.stringify(v)} is not a ${spec}`);
    out.push(le(v as number, w));
  } else if (spec === "u64" || spec === "amt") {
    out.push(le(parseDec(v as string, what, spec === "amt" ? MAX_AMOUNT : U64_MAX), 8));
  } else if (spec === "bool") {
    if (typeof v !== "boolean") fail("format", `${what}: ${JSON.stringify(v)} is not a boolean`);
    out.byte(v ? 1 : 0);
  } else if ("bytes" in spec) {
    const b = fromHex(v as string, undefined, what);
    if (b.length > spec.bytes) fail("size", `${what}: ${b.length} bytes exceeds ${spec.bytes}`);
    checkKind(b, spec.kind, what);
    out.push(le(b.length, 4)).push(b);
  } else if ("enum" in spec) {
    const i = spec.enum.indexOf(v as string);
    if (i < 0) fail("format", `${what}: ${JSON.stringify(v)} not in ${spec.enum.join("|")}`);
    out.byte(i);
  } else if ("opt" in spec) {
    out.byte(v === null ? 0 : 1);
    if (v !== null) enc(spec.opt, v, out, wit, what);
  } else if ("list" in spec || "ins" in spec) {
    const max = "list" in spec ? spec.max : spec.ins;
    if (!Array.isArray(v) || v.length > max) fail("size", `${what}: expected a list of at most ${max}`);
    out.push(le(v.length, 2));
    v.forEach((x: unknown, i: number) => {
      const w = `${what}[${i}]`;
      if ("ins" in spec) {
        const multi = isObj(x) && Object.hasOwn(x, "sigs");
        const ref = isObj(x) && !Object.hasOwn(x, "policy");
        keysExact(x, ref ? ["txid", "index", "sigs"] : ["txid", "index", "policy", multi ? "sigs" : "signature"], w);
        enc(PREV, { txid: x.txid, index: x.index }, out, wit, w);
        wit.push(ref ? { sigs: x.sigs! } : multi ? { policy: x.policy!, sigs: x.sigs! } : { policy: x.policy!, signature: x.signature! });
      } else {
        enc(spec.list, x, out, wit, w);
      }
    });
  } else if ("struct" in spec) {
    keysExact(v, spec.struct.map(([n]) => n), what);
    for (const [n, s] of spec.struct) enc(s, v[n], out, wit, `${what}.${n}`);
  } else {
    const key = spec.union;
    const name = isObj(v) ? v[key] : undefined;
    if (typeof name !== "string" || !Object.hasOwn(spec.variants, name)) fail("format", `${what}: unknown ${key} ${JSON.stringify(name)}`);
    const [tag, fields] = spec.variants[name as string]!;
    keysExact(v, [key, ...fields.map(([n]) => n)], what);
    out.byte(tag);
    for (const [n, s] of fields) enc(s, v[n], out, wit, `${what}<${name}>.${n}`);
  }
}

function flag(r: Reader, what: string): boolean {
  const f = r.small(1);
  if (f > 1) fail("decode", `${what}: flag byte ${f} (only 0/1)`);
  return f === 1;
}

function dcd(spec: Spec, r: Reader, ins: Obj[], what: string): Value {
  if (spec === "hash") return toHex(r.take(48));
  if (spec === "id") return toHex(r.take(32));
  if (spec === "u8" || spec === "u16" || spec === "u32") return r.small(UINT_W[spec]);
  if (spec === "u64" || spec === "amt") {
    const v = r.uint(8);
    if (spec === "amt" && v > MAX_AMOUNT) fail("range", `${what}: amount ${v} exceeds MAX_AMOUNT`);
    return v.toString();
  }
  if (spec === "bool") return flag(r, what);
  if ("bytes" in spec) {
    const n = r.small(4);
    if (n > spec.bytes) fail("size", `${what}: length ${n} exceeds ${spec.bytes}`);
    const b = r.take(n);
    checkKind(b, spec.kind, what);
    return toHex(b);
  }
  if ("enum" in spec) {
    const i = r.small(1);
    if (i >= spec.enum.length) fail("decode", `${what}: enum value ${i}`);
    return spec.enum[i]!;
  }
  if ("opt" in spec) return flag(r, what) ? dcd(spec.opt, r, ins, what) : null;
  if ("list" in spec || "ins" in spec) {
    const max = "list" in spec ? spec.max : spec.ins;
    const n = r.small(2);
    if (n > max) fail("size", `${what}: count ${n} exceeds ${max}`);
    const items: Obj[] = [];
    for (let i = 0; i < n; i++) items.push(dcd("list" in spec ? spec.list : PREV, r, ins, `${what}[${i}]`) as Obj);
    if ("ins" in spec) ins.push(...items);
    return items;
  }
  if ("struct" in spec) {
    const o: Obj = {};
    for (const [n, s] of spec.struct) o[n] = dcd(s, r, ins, `${what}.${n}`);
    return o;
  }
  const tag = r.small(1);
  for (const [name, [t, fields]] of Object.entries(spec.variants)) {
    if (t !== tag) continue;
    const o: Obj = { [spec.union]: name };
    for (const [n, s] of fields) o[n] = dcd(s, r, ins, `${what}<${name}>.${n}`);
    return o;
  }
  return fail("decode", `${what}: unknown ${spec.union} tag ${tag}`);
}

/**
 * Encodes a value according to a schema and validates its fields.
 * @param spec - Schema describing the binary representation.
 * @param v - Value with exactly the fields required by the schema.
 * @param what - Label included in validation errors; defaults to `value`.
 * @returns Encoded bytes without a transaction version prefix or appended spending witnesses.
 * @throws BombyxError - For malformed values, exceeded limits, or any nonempty signing-input list.
 */
export function encode(spec: Spec, v: unknown, what = "value"): Uint8Array {
  const w = new Writer();
  const wit: Obj[] = [];
  enc(spec, v, w, wit, what);
  if (wit.length) fail("format", `${what}: signed inputs only appear in transactions`);
  return w.bytes();
}

/**
 * Decodes one schema-defined value and requires all input bytes to be consumed.
 * @param spec - Schema describing the binary representation.
 * @param b - Encoded value bytes, without a transaction version prefix.
 * @param what - Label included in validation errors; defaults to `value`.
 * @returns The decoded value; signing-input schemas yield previous-output references without witnesses.
 * @throws BombyxError - For truncated or trailing data, invalid tags or flags, malformed policies or signatures, or exceeded limits.
 */
export function decode(spec: Spec, b: Uint8Array, what = "value"): Value {
  const r = new Reader(b);
  const v = dcd(spec, r, [], what);
  r.finish();
  return v;
}

function encReference(sigs: unknown, out: Writer, what: string): void {
  if (!Array.isArray(sigs) || sigs.length < 1 || sigs.length > MAX_KEYS) fail("format", `${what}: reference witness takes 1..=${MAX_KEYS} signatures`);
  out.push(le(0, 4)).byte(sigs.length);
  sigs.forEach((s, j) => {
    keysExact(s, ["key_index", "signature"], `${what}.sigs[${j}]`);
    const k = s.key_index;
    if (typeof k !== "number" || !Number.isInteger(k) || k < 0 || k > 255) fail("format", `${what}.sigs[${j}]: key_index must be a byte`);
    out.byte(k);
    enc(SIG, s.signature, out, [], `${what}.sigs[${j}].signature`);
  });
}

function encWitness(x: Obj, out: Writer, what: string): void {
  if (!("policy" in x)) return encReference(x.sigs, out, what);
  const p = fromHex(x.policy as string, undefined, `${what}.policy`);
  if (p.length > MAX_POLICY_LEN) fail("size", `${what}.policy: too long`);
  const t = checkSpendPolicy(p, `${what}.policy`);
  out.push(le(p.length, 4)).push(p);
  if (!t) {
    if (!("signature" in x)) fail("format", `${what}: single-key witness takes signature`);
    return void enc(SIG, x.signature, out, [], `${what}.signature`);
  }
  const sigs = x.sigs;
  if (!Array.isArray(sigs) || sigs.length !== t.m) fail("format", `${what}: expected exactly m = ${t.m} signatures`);
  let last = -1;
  sigs.forEach((s, j) => {
    keysExact(s, ["key_index", "signature"], `${what}.sigs[${j}]`);
    const k = s.key_index;
    if (typeof k !== "number" || !Number.isInteger(k) || k <= last || k >= t.n) fail("format", `${what}.sigs[${j}]: key_index must increase and be below n`);
    last = k;
    out.byte(k);
    enc(SIG, s.signature, out, [], `${what}.sigs[${j}].signature`);
  });
}

function decWitness(r: Reader, what: string): Obj {
  const n = r.small(4);
  if (n > MAX_POLICY_LEN) fail("size", `${what}.policy: length ${n} exceeds ${MAX_POLICY_LEN}`);
  if (n === 0) {
    const c = r.small(1);
    if (c < 1 || c > MAX_KEYS) fail("format", `${what}: reference witness signature count ${c} not in 1..=${MAX_KEYS}`);
    const sigs: Obj[] = [];
    for (let j = 0; j < c; j++) sigs.push({ key_index: r.small(1), signature: dcd(SIG, r, [], `${what}.sigs[${j}]`) });
    return { sigs };
  }
  const p = r.take(n);
  const t = checkSpendPolicy(p, `${what}.policy`);
  if (!t) return { policy: toHex(p), signature: dcd(SIG, r, [], `${what}.signature`) };
  const sigs: Obj[] = [];
  for (let j = 0; j < t.m; j++) sigs.push({ key_index: r.small(1), signature: dcd(SIG, r, [], `${what}.sigs[${j}]`) });
  return { policy: toHex(p), sigs };
}

export function encodeTxValue(v: unknown, what = "tx"): {
  full: Uint8Array;
  stripped: Uint8Array } {
  const out = new Writer().byte(TX_V1);
  const wit: Obj[] = [];
  enc(TX, v, out, wit, what);
  const stripped = out.bytes();
  wit.forEach((x, i) => encWitness(x, out, `${what}.witness[${i}]`));
  const full = out.bytes();
  if (full.length > MAX_TX_BYTES) fail("size", "transaction too large");
  return { full, stripped };
}

export function decodeTxValue(b: Uint8Array): {
  tx: Obj;
  strippedLen: number } {
  if (b.length > MAX_TX_BYTES) fail("size", "transaction too large");
  const r = new Reader(b);
  if (r.small(1) !== TX_V1) fail("decode", "tx version");
  const ins: Obj[] = [];
  const tx = dcd(TX, r, ins, "tx") as Obj;
  const strippedLen = r.pos;
  ins.forEach((i, k) => Object.assign(i, decWitness(r, `witness[${k}]`)));
  r.finish();
  return { tx, strippedLen };
}
