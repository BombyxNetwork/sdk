import { sha256, sha384 } from "@noble/hashes/sha2.js";

/**
 * Reports an SDK validation failure with a machine-readable reason code.
 */
export class BombyxError extends Error {
  /**
   * Validation reason, such as `format`, `range`, or `checksum`.
   */
  readonly code: string;
  /**
   * Creates a validation error whose message is prefixed with its code.
   * @param code - Machine-readable validation reason.
   * @param detail - Human-readable explanation.
   */
  constructor(code: string, detail: string) {
    super(`${code}: ${detail}`);
    this.name = "BombyxError";
    this.code = code;
  }
}

/**
 * Throws an SDK validation error.
 * @param code - Machine-readable validation reason.
 * @param detail - Human-readable explanation.
 * @returns Never returns.
 * @throws BombyxError - Always, with the supplied code and detail.
 * @internal
 */
export function fail(code: string, detail: string): never {
  throw new BombyxError(code, detail);
}

/**
 * Largest unsigned 64-bit integer, represented as a bigint.
 */
export const U64_MAX = (1n << 64n) - 1n;
/**
 * Maximum encoded amount in atoms as a bigint: 1 billion BOMX, with 100 000 000 atoms per BOMX.
 */
export const MAX_AMOUNT = 1_000_000_000n * 100_000_000n;
/**
 * Number of atoms in 1 BOMX: 100 000 000, represented as a bigint.
 */
export const ATOMS_PER_BOMX = 100_000_000n;

const HEX = "0123456789abcdef";

/**
 * Encodes bytes as lowercase hexadecimal without a prefix.
 * @param b - Bytes to encode.
 * @returns Two hexadecimal characters per byte, or an empty string for no bytes.
 */
export function toHex(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += HEX[x >> 4]! + HEX[x & 15]!;
  return s;
}

/**
 * Parses an even-length lowercase hexadecimal string without a prefix.
 * @param s - Hexadecimal text; an empty string encodes no bytes.
 * @param len - Required byte length, if supplied.
 * @param what - Label included in validation errors; defaults to `hex`.
 * @returns The decoded bytes.
 * @throws BombyxError - With code `format` for invalid hexadecimal or a mismatched length.
 */
export function fromHex(s: string, len?: number, what = "hex"): Uint8Array {
  if (typeof s !== "string" || s.length % 2 !== 0 || !/^[0-9a-f]*$/.test(s)) fail("format", `${what}: not lowercase hex`);
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  if (len !== undefined && out.length !== len) fail("format", `${what}: ${out.length} bytes, expected ${len}`);
  return out;
}

/**
 * Copies byte arrays into one contiguous array.
 * @param parts - Arrays in concatenation order.
 * @returns A new array containing all bytes, or an empty array when none are supplied.
 */
export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Compares two byte arrays for equal length and contents.
 * @param a - First array.
 * @param b - Second array.
 * @returns Whether both arrays contain the same bytes.
 */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

/**
 * Encodes text as UTF-8 bytes.
 * @param s - Text to encode.
 * @returns A new UTF-8 byte array.
 */
export const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/**
 * Encodes an unsigned integer in little-endian byte order.
 * @param v - Integer value as a bigint or integral number.
 * @param w - Nonnegative integer output width in bytes.
 * @returns Exactly `w` bytes.
 * @throws BombyxError - With code `range` if the value is negative or does not fit.
 * @throws RangeError - If conversion to bigint or allocation fails, including fractional numeric inputs.
 */
export function le(v: bigint | number, w: number): Uint8Array {
  let n = BigInt(v);
  if (n < 0n || n >= 1n << BigInt(8 * w)) fail("range", `${v} does not fit ${w} bytes`);
  const out = new Uint8Array(w);
  for (let i = 0; i < w; i++) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

/**
 * Decodes an unsigned little-endian integer.
 * @param b - Integer bytes, least significant byte first.
 * @returns The integer as a bigint; an empty array yields zero.
 */
export function readLe(b: Uint8Array): bigint {
  let n = 0n;
  for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i]!);
  return n;
}

/**
 * Parses a canonical unsigned decimal string within an upper bound.
 * @param s - Decimal digits with no sign or leading zeros, except `0` itself.
 * @param what - Label included in errors; defaults to `u64`.
 * @param max - Inclusive upper bound; defaults to the unsigned 64-bit maximum.
 * @returns The parsed bigint, in the same units as the input.
 * @throws BombyxError - With code `decimal` for noncanonical text or `range` when above the bound.
 */
export function parseDec(s: string, what = "u64", max: bigint = U64_MAX): bigint {
  if (typeof s !== "string" || !/^(0|[1-9][0-9]*)$/.test(s)) fail("decimal", `${what}: ${JSON.stringify(s)} is not a canonical decimal string`);
  const v = BigInt(s);
  if (v > max) fail("range", `${what}: ${v} exceeds ${max}`);
  return v;
}

/**
 * Computes SHA-384 over a length-prefixed UTF-8 domain tag followed by the supplied bytes.
 * @param tag - Domain tag, at most 255 UTF-8 bytes.
 * @param data - Byte arrays appended after the tag in order.
 * @returns The 48-byte digest.
 * @throws BombyxError - With code `range` when the tag exceeds 255 bytes.
 */
export function taggedHash(tag: string, ...data: Uint8Array[]): Uint8Array {
  const t = utf8(tag);
  if (t.length > 255) fail("range", "tag longer than 255 bytes");
  return sha384(concat(Uint8Array.of(t.length), t, ...data));
}

/**
 * Computes SHA-256 over a length-prefixed UTF-8 domain tag followed by the supplied bytes.
 * Addresses, program IDs and program-derived account IDs use this hash.
 * @param tag - Domain tag, at most 255 UTF-8 bytes.
 * @param data - Byte arrays appended after the tag in order.
 * @returns The 32-byte digest.
 * @throws BombyxError - With code `range` when the tag exceeds 255 bytes.
 */
export function taggedHash32(tag: string, ...data: Uint8Array[]): Uint8Array {
  const t = utf8(tag);
  if (t.length > 255) fail("range", "tag longer than 255 bytes");
  return sha256(concat(Uint8Array.of(t.length), t, ...data));
}

/**
 * Domain-separation tags used for chain, address, transaction, AI service order, and contract hashes.
 */
export const Tag = {

  /** Hash domain for chain identifiers. */
  CHAIN_ID: "bombyx/v1/chain-id",

  /** Hash domain for spending-policy addresses. */
  ADDRESS: "bombyx/v1/address32",

  /** Hash domain for stripped transaction IDs. */
  TX_ID: "bombyx/v1/tx-id",

  /** Hash domain for full witness transaction IDs. */
  WTX_ID: "bombyx/v1/wtx-id",

  /** Hash domain for spending signature digests. */
  SIGHASH: "bombyx/v1/sighash",

  /** Hash domain for AI service order IDs. */
  ORDER_ID: "bombyx/v1/order-id",

  /** Hash domain for AI service order authorizations other than receipts. */
  ORDER_MSG: "bombyx/v1/order-msg",

  /** Hash domain for customer receipts. */
  RECEIPT: "bombyx/v1/receipt",

  /** Hash domain for the contract loader ID. */
  LOADER: "bombyx/v1/loader32",

  /** Hash domain for program metadata account IDs. */
  PROGRAM_META: "bombyx/v1/program-meta32",

  /** Hash domain for deployed program IDs. */
  PROGRAM: "bombyx/v1/program32",

  /** Hash domain for deterministic (salted) program IDs. */
  PROGRAM_SALTED: "bombyx/v1/program-salted32",

  /** Hash domain for system program IDs preset in the genesis state. */
  SYSTEM_PROGRAM: "bombyx/v1/system-program32",

  /** Hash domain for program-derived account IDs. */
  PDA: "bombyx/v1/pda32",
} as const;

/**
 * Reads sequential byte slices and little-endian integers from a shared buffer.
 */
export class Reader {
  /**
   * Current byte offset; initially zero.
   * @internal
   */
  pos = 0;
  /**
   * Creates a reader without copying the input bytes.
   * @param buf - Input bytes shared with the reader.
   */
  constructor(
    /** Shared source bytes.
     * @internal
     */
    readonly buf: Uint8Array) {}
  /**
   * Advances the cursor and returns a view of the requested bytes.
   * @param n - Number of bytes to read; callers must supply a nonnegative integer.
   * @returns A view of the original input, without copying.
   * @throws BombyxError - With code `decode` if the requested end exceeds the buffer.
   */
  take(n: number): Uint8Array {
    if (this.pos + n > this.buf.length) fail("decode", "unexpected end of input");
    this.pos += n;
    return this.buf.subarray(this.pos - n, this.pos);
  }
  /**
   * Reads an unsigned little-endian integer and advances the cursor.
   * @param w - Nonnegative integer width in bytes.
   * @returns The decoded bigint.
   * @throws BombyxError - With code `decode` if the requested bytes exceed the buffer.
   */
  uint(w: number): bigint {
    return readLe(this.take(w));
  }
  /**
   * Reads an unsigned 8-, 16-, or 32-bit little-endian integer.
   * @param w - Integer width in bytes: 1, 2, or 4.
   * @returns The decoded number, advancing the cursor by `w`.
   * @throws BombyxError - With code `decode` if the requested bytes exceed the buffer.
   */
  small(w: 1 | 2 | 4): number {
    return Number(this.uint(w));
  }
  /**
   * Checks that the cursor is exactly at the end of the buffer.
   * @returns Nothing when all bytes have been consumed.
   * @throws BombyxError - With code `decode` if the cursor differs from the buffer length.
   */
  finish(): void {
    if (this.pos !== this.buf.length) fail("decode", `${this.buf.length - this.pos} trailing bytes`);
  }
}

/**
 * Accumulates references to byte arrays and copies them when producing output.
 */
export class Writer {
  private parts: Uint8Array[] = [];
  private n = 0;
  /**
   * Appends a byte-array reference to the pending output.
   * @param b - Bytes to append; later changes remain visible until output is copied.
   * @returns This writer for chaining.
   */
  push(b: Uint8Array): this {
    this.parts.push(b);
    this.n += b.length;
    return this;
  }
  /**
   * Appends a number using JavaScript unsigned-byte conversion.
   * @param v - Value converted to an unsigned byte; no range validation is performed.
   * @returns This writer for chaining.
   */
  byte(v: number): this {
    return this.push(Uint8Array.of(v));
  }
  /**
   * Returns the total number of appended bytes.
   * @returns Current output length in bytes.
   */
  get length(): number {
    return this.n;
  }
  /**
   * Copies all appended bytes into a single array without clearing the writer.
   * @returns A new contiguous output array.
   */
  bytes(): Uint8Array {
    return concat(...this.parts);
  }
}
