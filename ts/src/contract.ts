import { Tag, fail, fromHex, le, readLe, taggedHash32, toHex, utf8 } from "./bytes.js";
import { type Network, parseAddress } from "./address.js";
import type { Hex32, Hex48 } from "./tx.js";

const MAX_LEN = 16 * 1024;
const MAX_NAME = 64;
const MAX_BYTES = 255;
const MAX_ARRAY = 8192;
const TOPIC_LEN = 8;
const MAX_EVENT_DATA = 1024;
const CUSTOM_BASE = 100;
/**
 * Maximum number of seeds in a program-derived account ID: 16.
 */
export const MAX_SEEDS = 16;
/**
 * Maximum length of one program-derived account seed, in bytes: 32.
 */
export const MAX_SEED_LEN = 32;
/**
 * Account overhead included in storage deposits, in bytes: 400.
 */
export const ACCOUNT_OVERHEAD_BYTES = 400n;
/**
 * Storage deposit charged per byte, in atoms: 1000 (1 BOMX = 100 000 000 atoms).
 */
export const STORAGE_ATOMS_PER_BYTE = 1_000n;

/**
 * Calculates an account storage deposit as `(400 + len) * 1000` atoms.
 * @param len - Account data length in bytes, as a nonnegative safe integer.
 * @returns The storage deposit as a bigint in atoms.
 * @throws BombyxError with code `range` if `len` is negative, fractional, or not a safe integer.
 */
export const minBalance = (len: number): bigint => {
  if (!Number.isSafeInteger(len) || len < 0) fail("range", "length must be a nonnegative integer");
  return (ACCOUNT_OVERHEAD_BYTES + BigInt(len)) * STORAGE_ATOMS_PER_BYTE;
};
/**
 * Program metadata header length used to calculate deployment deposits, in bytes: 33.
 */
export const PROGRAM_META_HEADER = 33;
/**
 * Calculates the combined storage deposit for program code and its metadata account.
 * @param codeLen - Program code length in bytes, as a nonnegative safe integer.
 * @returns The two account deposits as a bigint in atoms.
 * @throws BombyxError with code `range` if `codeLen` is negative, fractional, or not a safe integer.
 */
export const deployDeposit = (codeLen: number): bigint => minBalance(codeLen) + minBalance(PROGRAM_META_HEADER);

/**
 * Describes an unsigned integer, boolean, 32-byte ID, bounded byte string, or fixed byte array.
 * For `bytes`, `n` is the maximum payload length; for `array`, it is the exact length, both in bytes.
 */
export type IdlType =
  | {
  /** Scalar wire type. */
  t: "u8" | "u16" | "u32" | "u64" | "bool" | "id" }
  | {
  /** Variable-length bytes with a one-byte length prefix. */
  t: "bytes";
  /** Maximum payload length in bytes. */
  n: number }
  | {
  /** Fixed-length bytes without a length prefix. */
  t: "array";
  /** Exact payload length in bytes. */
  n: number };
/**
 * Describes a named instruction argument or event field and its encoded type.
 */
export interface IdlField {
  /** Field name used in argument maps or decoded events. */
  name: string;
  /** Wire type of the field. */
  type: IdlType }
/**
 * Describes an instruction tag, ordered account requirements, and ordered arguments.
 */
export interface IdlInstruction {
  /** One-byte instruction discriminator, from 0 through 255. */
  tag: number;
  /** Name declared in the contract interface. */
  name: string;
  /** Required accounts in call order. */
  accounts: {
  /** Account role name. */
  name: string;
  /** Whether the instruction may modify the account. */
  writable: boolean;
  /** Whether the account must authorize the call. */
  signer: boolean }[];
  /** Arguments in wire encoding order. */
  args: IdlField[];
}
/**
 * Describes a fixed-width contract event identified by an eight-byte topic.
 */
export interface IdlEvent {
  /** Event name, at most eight ASCII bytes. */
  name: string;
  /** Eight-byte, zero-padded event name in lowercase hexadecimal. */
  topic: string;
  /** Fixed-width fields in encoded order. */
  fields: IdlField[] }
/**
 * Describes an account data layout declared with `#[state]`.
 */
export interface IdlState {
  /** Rust type name of the state. */
  name: string;
  /** Leading type byte, or null when the layout has none. */
  tag: number | null;
  /** Whether the account may hold bytes after the fields. */
  trailing: boolean;
  /** Fields in encoded order. */
  fields: IdlField[] }
/**
 * Contains the validated contract interface used to encode instructions and decode events and accounts.
 */
export interface Idl {
  /** Name declared in the contract interface. */
  name: string;
  /** Contract package version, distinct from the IDL format version. */
  version: string;
  /** Supported instruction definitions. */
  instructions: IdlInstruction[];
  /** Account data layouts; empty for format 1. */
  accounts: IdlState[];
  /** Recognized contract event definitions. */
  events: IdlEvent[];
  /** Contract custom errors with unique names and codes. */
  errors: {
  /** Symbolic error name. */
  name: string;
  /** Integer custom error code, from 100 through 2147483647. */
  code: number }[];
}

const FIXED: Record<string, number> = { u8: 1, u16: 2, u32: 4, u64: 8, bool: 1, id: 32 };

/**
 * Returns the encoded width of a fixed-size IDL type.
 * @param ty - Parsed IDL type.
 * @returns Its width in bytes, or null for a variable-length `bytes` type.
 */
export function fixedLen(ty: IdlType): number | null {
  return ty.t === "bytes" ? null : ty.t === "array" ? ty.n : FIXED[ty.t]!;
}

function parseType(s: unknown): IdlType {
  if (typeof s !== "string") return fail("idl", "type must be a string");
  if (Object.hasOwn(FIXED, s)) return { t: s as "u8" };
  for (const [p, max] of [["bytes", MAX_BYTES], ["array", MAX_ARRAY]] as const) {
    if (!s.startsWith(p + "(") || !s.endsWith(")")) continue;
    const n = s.slice(p.length + 1, -1);
    if (!/^(0|[1-9][0-9]*)$/.test(n) || Number(n) < 1 || Number(n) > max) fail("idl", `type ${JSON.stringify(s)}: N out of range`);
    return { t: p, n: Number(n) };
  }
  return fail("idl", `unknown type ${JSON.stringify(s)}`);
}

const ident = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= MAX_NAME && /^[A-Za-z_][A-Za-z0-9_]*$/.test(s);
const pkg = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= MAX_NAME && /^[A-Za-z0-9._+-]+$/.test(s);

type O = Record<string, unknown>;
function obj(v: unknown, keys: string[], what: string): O {
  const ok = typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
  if (!ok) fail("idl", `${what}: expected exactly the keys ${keys.join(", ")}`);
  return v as O;
}
function arr(o: O, k: string, what: string): unknown[] {
  if (!Array.isArray(o[k])) fail("idl", `${what}.${k}: expected an array`);
  return o[k] as unknown[];
}
function bool(o: O, k: string, what: string): boolean {
  if (typeof o[k] !== "boolean") fail("idl", `${what}.${k}: expected a boolean`);
  return o[k] as boolean;
}
function name(o: O, what: string): string {
  if (!ident(o.name)) fail("idl", `${what}: invalid name ${JSON.stringify(o.name)}`);
  return o.name as string;
}
function unique(xs: (string | number)[], what: string): void {
  if (new Set(xs).size !== xs.length) fail("idl", `${what}: duplicate`);
}
const fields = (v: unknown[], what: string): IdlField[] =>
  v.map((x) => {
    const o = obj(x, ["name", "type"], what);
    return { name: name(o, what), type: parseType(o.type) };
  });

/**
 * Parses and validates a contract IDL JSON document in format 1 or 2.
 * Rejects unknown keys, duplicate names or tags, invalid types, oversized events, and invalid custom error codes.
 * @param json - Complete IDL JSON text, at most 16 KiB in UTF-8.
 * @returns The validated interface with parsed argument and event types.
 * @throws BombyxError with code `idl` if JSON syntax or any checked IDL constraint is invalid.
 * @example
 * ```ts
 * import { parseIdl, encodeInstruction, toHex } from "@bombyx/sdk";
 * const idl = parseIdl(JSON.stringify({
 *   bombyx_idl: 2, name: "counter", version: "1.0.0",
 *   instructions: [{ tag: 0, name: "increment", accounts: [],
 *     args: [{ name: "amount", type: "u64" }] }],
 *   accounts: [], events: [], errors: [],
 * }));
 * console.log(toHex(encodeInstruction(idl, "increment", { amount: "1" })));
 * ```
 */
export function parseIdl(json: string): Idl {
  if (utf8(json).length > MAX_LEN) fail("idl", "IDL longer than 16 KiB");
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch (e) {
    return fail("idl", `IDL JSON: ${(e as Error).message}`);
  }
  for (const tok of json.matchAll(/"(?:\\[\s\S]|[^"\\])*"|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g)) {
    if (tok[1] !== undefined && !/^(0|[1-9][0-9]*)$/.test(tok[1])) fail("idl", "IDL numbers must be unsigned decimal integers");
  }
  const format = v !== null && typeof v === "object" ? (v as Record<string, unknown>).bombyx_idl : undefined;
  if (format !== 1 && format !== 2) fail("idl", `unsupported IDL format version ${JSON.stringify(format)}`);
  const m = obj(v, ["bombyx_idl", "name", "version", "instructions", ...(format === 2 ? ["accounts"] : []), "events", "errors"], "idl");
  if (!pkg(m.name) || !pkg(m.version)) fail("idl", "invalid package name or version");

  const instructions = arr(m, "instructions", "idl").map((ix): IdlInstruction => {
    const o = obj(ix, ["tag", "name", "accounts", "args"], "instruction");
    if (typeof o.tag !== "number" || !Number.isInteger(o.tag) || o.tag < 0 || o.tag > 255) fail("idl", "instruction.tag: expected 0..=255");
    const accounts = arr(o, "accounts", "instruction").map((a) => {
      const am = obj(a, ["name", "writable", "signer"], "account");
      return { name: name(am, "account"), writable: bool(am, "writable", "account"), signer: bool(am, "signer", "account") };
    });
    const args = fields(arr(o, "args", "instruction"), "arg");
    unique([...accounts.map((a) => a.name), ...args.map((f) => f.name)], "instruction accounts/args");
    return { tag: o.tag as number, name: name(o, "instruction"), accounts, args };
  });
  unique(instructions.map((i) => i.name), "instructions");
  unique(instructions.map((i) => i.tag), "instruction tags");

  const accounts = format === 2 ? arr(m, "accounts", "idl").map((a): IdlState => {
    const o = obj(a, ["name", "tag", "trailing", "fields"], "state");
    const n = name(o, "state");
    if (o.tag !== null && (typeof o.tag !== "number" || !Number.isInteger(o.tag) || o.tag < 0 || o.tag > 255))
      fail("idl", `state ${n}: tag must be null or 0..=255`);
    const f = fields(arr(o, "fields", "state"), "state field");
    unique(f.map((x) => x.name), "state fields");
    return { name: n, tag: o.tag as number | null, trailing: bool(o, "trailing", "state"), fields: f };
  }) : [];
  unique(accounts.map((a) => a.name), "accounts");

  const events = arr(m, "events", "idl").map((e): IdlEvent => {
    const o = obj(e, ["name", "topic", "fields"], "event");
    const n = name(o, "event");
    if (n.length > TOPIC_LEN) fail("idl", `event ${n}: name longer than 8 bytes`);
    const topic = toHex(utf8(n.padEnd(TOPIC_LEN, "\0")));
    if (o.topic !== topic) fail("idl", `event ${n}: topic does not match the name`);
    const f = fields(arr(o, "fields", "event"), "event field");
    unique(f.map((x) => x.name), "event fields");
    let total = 0;
    for (const x of f) {
      const w = fixedLen(x.type);
      if (w === null) fail("idl", `event ${n}: field ${x.name} is not fixed-size`);
      total += w!;
    }
    if (total > MAX_EVENT_DATA) fail("idl", `event ${n}: data longer than 1 KiB`);
    return { name: n, topic, fields: f };
  });
  unique(events.map((e) => e.name), "events");

  const errors = arr(m, "errors", "idl").map((e) => {
    const o = obj(e, ["name", "code"], "error");
    if (typeof o.code !== "number" || !Number.isInteger(o.code) || o.code < CUSTOM_BASE || o.code > 0x7fffffff)
      fail("idl", "error.code: expected an integer >= 100");
    return { name: name(o, "error"), code: o.code as number };
  });
  unique(errors.map((e) => e.name), "errors");
  unique(errors.map((e) => e.code), "error codes");
  return { name: m.name as string, version: m.version as string, instructions, accounts, events, errors };
}

/**
 * Represents a contract instruction argument before encoding.
 * Integer text is canonical unsigned decimal; booleans use `true` or `false`; byte strings use `hex:` or `text:`.
 * IDs accept 64 hexadecimal digits or, when a network is supplied, address text.
 * Bigint, safe integer number, boolean, and Uint8Array inputs are accepted for the corresponding types.
 */
export type ArgValue = string | bigint | number | boolean | Uint8Array;

/**
 * Controls address-text parsing when encoding contract instruction arguments.
 */
export interface EncodeOptions {
  /** If given, `id` arguments also accept address text for this network. */
  network?: Network;
}

function rawHex(h: string): Uint8Array {
  if (!/^([0-9a-fA-F]{2})*$/.test(h)) fail("format", `bad hex ${JSON.stringify(h)}`);
  return fromHex(h.toLowerCase());
}

function encodeValue(ty: IdlType, v: ArgValue, what: string, opts: EncodeOptions): Uint8Array {
  switch (ty.t) {
    case "u8": case "u16": case "u32": case "u64": {
      const w = FIXED[ty.t]!;
      let n: bigint;
      if (typeof v === "string") {
        if (!/^(0|[1-9][0-9]*)$/.test(v)) fail("decimal", `${what}: ${JSON.stringify(v)} is not a canonical decimal integer`);
        n = BigInt(v);
      } else if (typeof v === "bigint" || (typeof v === "number" && Number.isSafeInteger(v))) {
        n = BigInt(v);
        if (n < 0n) fail("decimal", `${what}: negative`);
      } else return fail("decimal", `${what}: expected an integer`);
      if (n >= 1n << BigInt(8 * w)) fail("range", `${what}: ${n} does not fit ${ty.t}`);
      return le(n, w);
    }
    case "bool":
      if (v === true || v === "true") return Uint8Array.of(1);
      if (v === false || v === "false") return Uint8Array.of(0);
      return fail("decimal", `${what}: expected true or false`);
    case "id":
      if (v instanceof Uint8Array) {
        if (v.length !== 32) fail("format", `${what}: id must be 32 bytes`);
        return v;
      }
      if (typeof v === "string" && /^[0-9a-fA-F]{64}$/.test(v)) return rawHex(v);
      if (typeof v === "string" && opts.network) return parseAddress(v, opts.network);
      return fail("format", `${what}: bad id`);
    default: {
      let b: Uint8Array;
      if (v instanceof Uint8Array) b = v;
      else if (typeof v === "string" && v.startsWith("hex:")) b = rawHex(v.slice(4));
      else if (typeof v === "string" && v.startsWith("text:")) b = utf8(v.slice(5));
      else return fail("format", `${what}: expected hex:<…> or text:<…>`);
      if (ty.t === "bytes" ? b.length > ty.n : b.length !== ty.n) fail("size", `${what}: ${b.length} bytes does not fit ${ty.t}(${ty.n})`);
      return ty.t === "bytes" ? Uint8Array.of(b.length, ...b) : b;
    }
  }
}

/**
 * Encodes an instruction as its one-byte tag followed by its ordered argument values.
 * @param idl - Parsed contract interface.
 * @param ix - Instruction name to encode.
 * @param args - Exactly the named arguments declared by the instruction; numeric units are defined by the contract.
 * @param opts - Optional network for parsing address-text ID arguments.
 * @returns Instruction data bytes, excluding account IDs and signatures.
 * @throws BombyxError if the instruction is absent, arguments are missing or extra, or values have invalid types, sizes, ranges, or address encodings.
 */
export function encodeInstruction(idl: Idl, ix: string, args: Record<string, ArgValue>, opts: EncodeOptions = {}): Uint8Array {
  const def = idl.instructions.find((i) => i.name === ix);
  if (!def) return fail("instruction", `no instruction ${JSON.stringify(ix)} in IDL ${idl.name}`);
  const extra = Object.keys(args).filter((k) => !def.args.some((f) => f.name === k));
  if (extra.length) fail("argument", `${ix}: unknown argument ${extra.join(", ")}`);
  const parts: Uint8Array[] = [Uint8Array.of(def.tag)];
  for (const f of def.args) {
    if (!Object.hasOwn(args, f.name)) fail("argument", `${ix}: missing argument ${f.name}`);
    parts.push(encodeValue(f.type, args[f.name]!, `${ix}.${f.name}`, opts));
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
}

/**
 * Contains a recognized contract event name and its ordered text field values.
 */
export interface DecodedEvent {
  /** Name declared in the contract interface. */
  name: string;
  /** Ordered name/value pairs: unsigned integers in decimal, booleans as `true`/`false`, IDs and arrays in lowercase hexadecimal. */
  fields: [string, string][];
}

/**
 * Decodes a contract log with the `EVT` prefix and an eight-byte event topic.
 * @param idl - Parsed interface containing event definitions.
 * @param log - Raw log bytes.
 * @returns The decoded event, or null if the prefix, topic, length, or boolean encoding is invalid.
 */
export function decodeEvent(idl: Idl, log: Uint8Array): DecodedEvent | null {
  if (log.length < 3 + TOPIC_LEN || log[0] !== 0x45 || log[1] !== 0x56 || log[2] !== 0x54) return null;
  const topic = toHex(log.subarray(3, 3 + TOPIC_LEN));
  const ev = idl.events.find((e) => e.topic === topic);
  if (!ev) return null;
  let data = log.subarray(3 + TOPIC_LEN);
  if (data.length !== ev.fields.reduce((n, f) => n + fixedLen(f.type)!, 0)) return null;
  const out: [string, string][] = [];
  for (const f of ev.fields) {
    const w = fixedLen(f.type)!;
    const b = data.subarray(0, w);
    data = data.subarray(w);
    if (f.type.t === "bool") {
      if (b[0]! > 1) return null;
      out.push([f.name, b[0] ? "true" : "false"]);
    } else if (f.type.t.startsWith("u")) out.push([f.name, readLe(b).toString()]);
    else out.push([f.name, toHex(b)]);
  }
  return { name: ev.name, fields: out };
}

const stateWidth = (ty: IdlType): number => (ty.t === "bytes" ? ty.n + 1 : fixedLen(ty)!);

function decodeValue(ty: IdlType, b: Uint8Array): string | null {
  if (ty.t === "bool") return b[0]! > 1 ? null : b[0] ? "true" : "false";
  if (ty.t.startsWith("u")) return readLe(b).toString();
  if (ty.t !== "bytes") return toHex(b);
  if (b[0]! > ty.n) return null;
  const v = b.subarray(1, 1 + b[0]!);
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(v);
    if (!/\p{Cc}/u.test(text)) return `text:${text}`;
  } catch {}
  return `hex:${toHex(v)}`;
}

/**
 * Decoded account data.
 */
export interface DecodedAccount {
  /** State type name from the IDL. */
  name: string;
  /** Ordered name/value pairs: unsigned integers in decimal, booleans as `true`/`false`, IDs and arrays in lowercase hexadecimal, bytes as `text:` or `hex:`. */
  fields: [string, string][];
}

/**
 * Decodes account data by the IDL state layout it matches.
 * A single tagged layout whose type byte matches wins; otherwise exactly one untagged layout must match the length.
 * @param idl - Parsed interface containing account layouts.
 * @param data - Raw account data.
 * @returns The decoded state, or null if no single layout matches.
 */
export function decodeAccount(idl: Idl, data: Uint8Array): DecodedAccount | null {
  const fits = (s: IdlState): boolean => {
    const n = (s.tag === null ? 0 : 1) + s.fields.reduce((a, f) => a + stateWidth(f.type), 0);
    return (data.length === n || (s.trailing && data.length > n)) && (s.tag === null || data[0] === s.tag);
  };
  const hits = idl.accounts.filter(fits);
  const tagged = hits.filter((s) => s.tag !== null);
  const st = tagged.length === 1 ? tagged[0] : tagged.length === 0 && hits.length === 1 ? hits[0] : undefined;
  if (!st) return null;
  let rest = data.subarray(st.tag === null ? 0 : 1);
  const out: [string, string][] = [];
  for (const f of st.fields) {
    const w = stateWidth(f.type);
    const v = decodeValue(f.type, rest.subarray(0, w));
    if (v === null) return null;
    out.push([f.name, v]);
    rest = rest.subarray(w);
  }
  return { name: st.name, fields: out };
}

/** Built-in contract SDK error codes (`1..=10`). */
export const BUILTIN_ERRORS: Readonly<Record<number, string>> = {
  1: "BAD_INSTRUCTION",
  2: "MISSING_SIGNER",
  3: "WRONG_ACCOUNT",
  4: "ALREADY_INITIALIZED",
  5: "INSUFFICIENT",
  6: "OVERFLOW",
  7: "NOT_WRITABLE",
  8: "BAD_TIMING",
  9: "BAD_ARGUMENT",
  10: "BUFFER_FULL",
};

/**
 * Looks up a contract custom or built-in SDK error name by its numeric code.
 * @param idl - Parsed interface containing error definitions (or null for built-in codes only).
 * @param code - Error code returned by the contract.
 * @returns The declared name, or null when the code is unknown.
 */
export const errorName = (idl: Idl | null, code: number): string | null =>
  idl?.errors.find((e) => e.code === code)?.name ?? BUILTIN_ERRORS[code] ?? null;

/**
 * Extracts the `bombyx.idl` custom section bytes from a WebAssembly module, or null if absent.
 * @param wasm - Raw WebAssembly module bytes.
 */
export function wasmIdlSection(wasm: Uint8Array): Uint8Array | null {
  if (wasm.length < 8 || wasm[0] !== 0x00 || wasm[1] !== 0x61 || wasm[2] !== 0x73 || wasm[3] !== 0x6d) return null;
  let p = 8;
  const uleb = (): number | null => {
    let val = 0, shift = 0;
    while (p < wasm.length) {
      const b = wasm[p++]!;
      val += (b & 0x7f) * (2 ** shift);
      if ((b & 0x80) === 0) return val;
      shift += 7;
      if (shift > 35) return null;
    }
    return null;
  };
  const dec = new TextDecoder("utf-8", { fatal: true });
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const size = uleb();
    if (size === null || p + size > wasm.length) return null;
    const end = p + size;
    if (id === 0) {
      const nameLen = uleb();
      if (nameLen === null || p + nameLen > end) return null;
      try {
        if (dec.decode(wasm.subarray(p, p + nameLen)) === "bombyx.idl") {
          return wasm.subarray(p + nameLen, end);
        }
      } catch {}
    }
    p = end;
  }
  return null;
}

/**
 * Decodes receipt or simulation logs across multiple programs (including CPI callees).
 * @param logsHex - Raw log entries encoded as lowercase hexadecimal.
 * @param logPrograms - Emitting program ID for each log entry, matching `logsHex` by index.
 * @param idls - Map or record of program ID -> parsed Idl.
 * @returns Ordered entries containing `program`, `hex`, and optional decoded `event`.
 */
export function decodeReceiptEvents(
  logsHex: readonly string[],
  logPrograms: readonly Hex32[],
  idls: ReadonlyMap<string, Idl> | Readonly<Record<string, Idl>>,
): Array<{ program: Hex32; hex: string; event: DecodedEvent | null }> {
  const get = (p: string): Idl | undefined =>
    idls instanceof Map ? idls.get(p) : (idls as Readonly<Record<string, Idl>>)[p];
  return logsHex.map((h, i) => {
    const program = (logPrograms[i] ?? "") as Hex32;
    const idl = get(program);
    let event: DecodedEvent | null = null;
    if (idl) {
      try { event = decodeEvent(idl, fromHex(h)); } catch {}
    }
    return { program, hex: h, event };
  });
}

/**
 * Derives the built-in contract loader ID.
 * @returns The loader ID as 64 lowercase hexadecimal digits.
 */
export const loaderId = (): Hex32 => toHex(taggedHash32(Tag.LOADER));
/**
 * Derives the metadata account ID for a program.
 * @param program - Program ID as 64 lowercase hexadecimal digits.
 * @returns The metadata account ID as 64 lowercase hexadecimal digits.
 * @throws BombyxError if the program ID is not a valid 32-byte lowercase hexadecimal value.
 */
export const programMetaId = (program: Hex32): Hex32 => toHex(taggedHash32(Tag.PROGRAM_META, fromHex(program, 32, "program")));
/**
 * Derives a program ID from its deployment transaction ID and index.
 * @param txid - Deployment transaction ID as 96 lowercase hexadecimal digits.
 * @param index - Unsigned 16-bit program index in the deployment transaction.
 * @returns The program ID as 64 lowercase hexadecimal digits.
 * @throws BombyxError if the transaction ID is malformed or the index is outside 0 through 65535.
 * @throws RangeError if the index is fractional or nonfinite.
 */
export const programId = (txid: Hex48, index: number): Hex32 => toHex(taggedHash32(Tag.PROGRAM, fromHex(txid, 48, "txid"), le(index, 2)));
/**
 * Derives the ID of a program deployed with a salt; the same on every network for the same deployer, salt and code.
 * @param authority - Deployer address hash as 64 lowercase hexadecimal digits.
 * @param salt - 32-byte salt as 64 lowercase hexadecimal digits.
 * @param code - Deployed WebAssembly code.
 * @returns The program ID as 64 lowercase hexadecimal digits.
 * @throws BombyxError if the authority or salt is not a valid 32-byte lowercase hexadecimal value.
 */
export const saltedProgramId = (authority: Hex32, salt: Hex32, code: Uint8Array): Hex32 =>
  toHex(taggedHash32(Tag.PROGRAM_SALTED, fromHex(authority, 32, "authority"), fromHex(salt, 32, "salt"), code));
/**
 * Derives the ID of a system program preset in the genesis state of every network.
 * @param name - System program name.
 * @returns The program ID as 64 lowercase hexadecimal digits.
 */
export const systemProgramId = (name: string): Hex32 => toHex(taggedHash32(Tag.SYSTEM_PROGRAM, new TextEncoder().encode(name)));
/**
 * IDs of the system programs preset in the genesis state: BRC-1 tokens, multisig vaults, escrow offers, Merkle airdrops and Wrapped BOMX.
 */
export const SYSTEM_PROGRAMS = {
  /** BRC-1 fungible tokens. */
  brc1: systemProgramId("brc1"),
  /** Multisig vaults with member and threshold changes by proposal. */
  multisig: systemProgramId("multisig"),
  /** Escrow offers taken against fixed terms. */
  escrow: systemProgramId("escrow"),
  /** Merkle airdrop claims. */
  airdrop: systemProgramId("airdrop"),
  /** Wrapped BOMX as a BRC-1 token. */
  wbomx: systemProgramId("wbomx"),
} as const;

/**
 * Encodes seeds with a one-byte count and a one-byte length before each seed.
 * @param seeds - At most 16 seeds, each at most 32 bytes; empty seeds are allowed.
 * @returns The complete seed encoding.
 * @throws BombyxError with code `size` if there are too many seeds or a seed is too long.
 */
export function encodeSeeds(seeds: Uint8Array[]): Uint8Array {
  if (seeds.length > MAX_SEEDS || seeds.some((s) => s.length > MAX_SEED_LEN)) fail("size", "too many seeds or seed longer than 32 bytes");
  return Uint8Array.from([seeds.length, ...seeds.flatMap((s) => [s.length, ...s])]);
}

/**
 * Decodes a complete seed encoding and enforces seed count and length limits.
 * @param b - Encoded count followed by length-prefixed seeds.
 * @returns Seed views into the supplied buffer.
 * @throws BombyxError with code `decode` for empty, truncated, or trailing data, or `size` when a limit is exceeded.
 */
export function decodeSeeds(b: Uint8Array): Uint8Array[] {
  const n = b[0];
  if (n === undefined) return fail("decode", "empty seeds");
  if (n > MAX_SEEDS) fail("size", "too many seeds");
  const out: Uint8Array[] = [];
  let at = 1;
  for (let i = 0; i < n; i++) {
    const l = b[at];
    if (l === undefined) return fail("decode", "truncated seeds");
    if (l > MAX_SEED_LEN) fail("size", "seed too long");
    if (at + 1 + l > b.length) fail("decode", "truncated seeds");
    out.push(b.subarray(at + 1, at + 1 + l));
    at += 1 + l;
  }
  if (at !== b.length) fail("decode", "trailing bytes after seeds");
  return out;
}

/**
 * Derives an account ID from a program ID and its ordered seeds.
 * @param program - Program ID as 64 lowercase hexadecimal digits.
 * @param seeds - At most 16 seeds, each at most 32 bytes.
 * @returns The program-derived account ID as 64 lowercase hexadecimal digits.
 * @throws BombyxError if the program ID is malformed or seed count or length limits are exceeded.
 */
export function pda(program: Hex32, seeds: Uint8Array[]): Hex32 {
  return toHex(taggedHash32(Tag.PDA, fromHex(program, 32, "program"), encodeSeeds(seeds)));
}
