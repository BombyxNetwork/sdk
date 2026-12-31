import { MAX_AMOUNT, Tag, U64_MAX, fail, fromHex, le, parseDec, taggedHash, toHex, utf8 } from "./bytes.js";
import { AUTH, PREV, TERMS, decode, encode } from "./codec.js";
import { POLICY_LEN, SIG_LEN, addressOfPolicy } from "./address.js";
import type { Auth, Hex32, Hex48, Prev, Terms } from "./tx.js";

/**
 * Derives the AI service order ID from its terms and first funding outpoint.
 * @param terms - Customer, provider, gateway, arbitrator, amounts in decimal atoms, and timing windows.
 * @param firstInput - First input of the transaction that opens the order.
 * @returns The 48-byte order ID as lowercase hexadecimal.
 * @throws BombyxError if either value has invalid fields, encodings, or numeric ranges.
 */
export function orderId(terms: Terms, firstInput: Prev): Hex48 {
  return toHex(taggedHash(Tag.ORDER_ID, encode(TERMS, terms, "terms"), encode(PREV, firstInput, "first_input")));
}

/**
 * Encodes AI service order terms in their canonical binary form.
 * @param t - Order terms; amounts are decimal strings in atoms (1 BOMX = 100 000 000 atoms).
 * @returns The encoded terms.
 * @throws BombyxError if fields, addresses, or numeric values are invalid.
 */
export const encodeTerms = (t: Terms): Uint8Array => encode(TERMS, t, "terms");
/**
 * Decodes a complete binary AI service order terms record.
 * @param b - Encoded order terms.
 * @returns Terms with amounts expressed as decimal strings in atoms.
 * @throws BombyxError if the bytes are truncated, contain trailing data, or encode an out-of-range amount.
 */
export const decodeTerms = (b: Uint8Array): Terms => decode(TERMS, b, "terms") as unknown as Terms;

/**
 * Identifies a receipt, checkpoint, challenge, batch preauthorization, close, start-close, gateway availability, dispute, or arbitrator ruling authorization.
 */
export type AuthKind = "receipt" | "checkpoint" | "challenge" | "batch" | "close" | "start" | "avail" | "deliver" | "dispute" | "ruling";
type FieldType = "u64" | "amt" | "hash" | "flag" | "party";

const KINDS: Record<AuthKind, readonly [string | null, readonly (readonly [string, FieldType])[]]> = {
  receipt: [null, [["seq", "u64"], ["cumulative", "amt"]]],
  checkpoint: ["P", [["seq", "u64"], ["cumulative", "amt"]]],
  challenge: ["H", [["seq", "u64"], ["cumulative", "amt"]]],
  batch: ["B", [["seq", "u64"], ["cumulative", "amt"], ["price", "amt"], ["deliver_by", "u64"], ["input", "hash"]]],
  close: ["C", [["cumulative", "amt"]]],
  start: ["S", [["party", "party"]]],
  avail: ["A", [["seq", "u64"], ["result", "hash"]]],
  deliver: ["L", [["seq", "u64"], ["cumulative", "amt"], ["price", "amt"], ["deliver_by", "u64"], ["input", "hash"], ["result", "hash"]]],
  dispute: ["D", [["seq", "u64"]]],
  ruling: ["R", [["seq", "u64"], ["for_provider", "flag"], ["penalty", "amt"]]],
};

/**
 * Lists the supported AI service order authorization kinds.
 */
export const AUTH_KINDS = Object.keys(KINDS) as AuthKind[];

/**
 * Maps authorization field names to their canonical text values.
 * Amounts are decimal strings in atoms; sequence numbers and block heights are unsigned decimal strings.
 * Hashes use 96 lowercase hexadecimal digits, `for_provider` is `"0"` or `"1"`, and `party` is `customer` or `provider`.
 */
export type AuthFields = Record<string, string>;

/**
 * Computes the domain-separated digest to sign for an AI service order authorization.
 * Fields must match the kind exactly: receipt (`seq`, `cumulative`), batch preauthorization
 * (`seq`, `cumulative`, `price`, `deliver_by`, `input`), close (`cumulative`), start (`party`),
 * avail (`seq`, `result`), dispute (`seq`), or ruling (`seq`, `for_provider`, `penalty`).
 * The start authorization validates `party` but does not include it in the digest.
 * @param chainId - Chain ID bytes, expected to be 48 bytes; length is not checked here.
 * @param order - Order ID as 96 lowercase hexadecimal digits.
 * @param kind - Authorization purpose.
 * @param fields - Exact fields for that purpose; amounts are decimal atoms and `deliver_by` is a block height.
 * @returns The 48-byte digest; this function does not create or verify a signature.
 * @throws BombyxError if the kind, field set, value format, order ID, or numeric range is invalid.
 * @example
 * ```ts
 * import { authMessage, chainId, toHex } from "@bombyx/sdk";
 * const order = "12".repeat(48);
 * const digest = authMessage(chainId("bombyx-mainnet"), order, "receipt", {
 *   seq: "1", cumulative: "100000000",
 * });
 * console.log(toHex(digest));
 * ```
 */
export function authMessage(chainId: Uint8Array, order: Hex48, kind: AuthKind, fields: AuthFields): Uint8Array {
  const def = KINDS[kind];
  if (!def) return fail("format", `unknown authorization kind ${JSON.stringify(kind)}`);
  const [tag, baseSpec] = def;
  let spec = baseSpec;
  if (kind === "start" && (Object.hasOwn(fields, "seq") || Object.hasOwn(fields, "cumulative"))) {
    if (fields.party !== "provider") fail("format", "start receipt fields are only valid for provider");
    spec = [["party", "party"], ["seq", "u64"], ["cumulative", "amt"]];
  } else if (kind === "deliver" && (Object.hasOwn(fields, "receipt_seq") || Object.hasOwn(fields, "receipt_cumulative"))) {
    spec = [["seq", "u64"], ["cumulative", "amt"], ["price", "amt"], ["deliver_by", "u64"], ["input", "hash"], ["result", "hash"], ["receipt_seq", "u64"], ["receipt_cumulative", "amt"]];
  }
  const names = spec.map(([n]) => n);
  if (Object.keys(fields).length !== names.length || !names.every((n) => Object.hasOwn(fields, n)))
    fail("format", `${kind} fields: expected ${names.join(",")}`);
  const body: Uint8Array[] = [];
  for (const [n, t] of spec) {
    const v = fields[n]!;
    if (t === "u64" || t === "amt") body.push(le(parseDec(v, n, t === "amt" ? MAX_AMOUNT : U64_MAX), 8));
    else if (t === "hash") body.push(fromHex(v, 48, n));
    else if (t === "flag") {
      if (v !== "0" && v !== "1") fail("format", `${n}: ${JSON.stringify(v)} is not 0/1`);
      body.push(Uint8Array.of(Number(v)));
    } else if (v !== "customer" && v !== "provider") fail("format", `party: ${JSON.stringify(v)}`);
  }
  const o = fromHex(order, 48, "order");
  return tag === null
    ? taggedHash(Tag.RECEIPT, chainId, o, ...body)
    : taggedHash(Tag.ORDER_MSG, chainId, o, utf8(tag), ...body);
}

/**
 * Encodes a single-key policy and signature with their byte-length prefixes.
 * @param a - Lowercase hexadecimal policy and ML-DSA-65 signature.
 * @returns The binary authorization.
 * @throws BombyxError if fields, hexadecimal text, policy format, or signature length are invalid.
 */
export const encodeAuth = (a: Auth): Uint8Array => encode(AUTH, a, "auth");
/**
 * Decodes a complete single-key authorization without verifying its signature.
 * @param b - Binary authorization or lowercase hexadecimal encoding.
 * @returns The policy and signature as lowercase hexadecimal strings.
 * @throws BombyxError if the encoding, policy, or signature length is invalid, truncated, or has trailing bytes.
 */
export const decodeAuth = (b: Uint8Array | string): Auth =>
  decode(AUTH, typeof b === "string" ? fromHex(b, undefined, "auth") : b, "auth") as unknown as Auth;

/**
 * Derives the address of the single-key policy revealed by an authorization.
 * @param a - Authorization containing the policy; its signature is not inspected.
 * @returns The signer address as 64 lowercase hexadecimal digits.
 * @throws BombyxError if the policy hexadecimal encoding, length, or format is invalid.
 */
export const authSigner = (a: Auth): Hex32 => toHex(addressOfPolicy(fromHex(a.policy, POLICY_LEN, "policy")));

/**
 * Represents a parsed AI service order authorization file without asserting signature validity.
 */
export interface AuthFile {
  /** Purpose of the signed authorization. */
  kind: AuthKind;
  /** AI service order ID as 96 lowercase hexadecimal digits. */
  order: Hex48;
  /** Message fields encoded as canonical text for the selected kind. */
  fields: AuthFields;
  /** Revealed single-key policy and signature; parsing does not verify the signature. */
  auth: Auth;
}

const HEADER = "bombyx-auth v1";
const byteOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Parses and validates the structure of a `bombyx-auth v1` authorization file.
 * Accepts LF or CRLF lines and an optional final newline; keys may be reordered but cannot repeat.
 * @param text - Complete authorization file text.
 * @returns Its kind, normalized order ID, fields, policy, and signature; no signature verification is performed.
 * @throws BombyxError if the header, keys, required fields, values, or authorization encoding are invalid.
 */
export function parseAuthFile(text: string): AuthFile {
  const lines = text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  if (lines.at(-1) === "") lines.pop();
  if (lines[0] !== HEADER) fail("format", "not a bombyx authorization file");
  const kv = new Map<string, string>();
  for (const l of lines.slice(1)) {
    const sp = l.indexOf(" ");
    if (sp < 0) fail("format", `bad line ${JSON.stringify(l.slice(0, 40))}`);
    const k = l.slice(0, sp);
    if (kv.has(k)) fail("format", `duplicate key ${k}`);
    kv.set(k, l.slice(sp + 1));
  }
  const take = (k: string): string => {
    const v = kv.get(k);
    if (v === undefined) return fail("format", `missing ${k}`);
    kv.delete(k);
    return v;
  };
  const kind = take("kind") as AuthKind;
  if (!Object.hasOwn(KINDS, kind)) fail("format", `unknown authorization kind ${JSON.stringify(kind)}`);
  const order = toHex(fromHex(take("order"), 48, "order"));
  const ab = fromHex(take("auth"), 8 + POLICY_LEN + SIG_LEN, "auth");
  const fields = Object.fromEntries(kv);
  authMessage(new Uint8Array(48), order, kind, fields);
  return { kind, order, fields, auth: decodeAuth(ab) };
}

/**
 * Formats an authorization file with field keys in lexical order and a final newline.
 * Only the policy and signature encoding is validated; other supplied fields are written unchanged.
 * @param f - Authorization file data to serialize.
 * @returns `bombyx-auth v1` text with kind and order first, sorted fields next, and authorization last.
 * @throws BombyxError if the policy or signature cannot be encoded.
 */
export function formatAuthFile(f: AuthFile): string {
  const keys = Object.keys(f.fields).sort(byteOrder);
  return (
    `${HEADER}\nkind ${f.kind}\norder ${f.order}\n` +
    keys.map((k) => `${k} ${f.fields[k]}\n`).join("") +
    `auth ${toHex(encodeAuth(f.auth))}\n`
  );
}

/**
 * Checks an authorization file against the intended signer and message, then returns its digest.
 * Compares kind, order, and fields exactly and derives the address of the revealed policy; it does not verify the signature.
 * @param f - Parsed authorization file to inspect.
 * @param chainId - Chain ID bytes, expected to be 48 bytes; length is not checked here.
 * @param signer - Expected signer address as 64 lowercase hexadecimal digits.
 * @param order - Expected AI service order ID.
 * @param kind - Expected authorization purpose.
 * @param fields - Expected canonical fields; amounts are decimal atoms.
 * @returns The 48-byte digest for verification by an ML-DSA-65 implementation.
 * @throws BombyxError with code `mismatch` if the request or signer differs, or a validation code if the policy or message fields are invalid.
 */
export function checkAuthFile(f: AuthFile, chainId: Uint8Array, signer: Hex32, order: Hex48, kind: AuthKind, fields: AuthFields): Uint8Array {
  const same = (a: AuthFields, b: AuthFields): boolean =>
    Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
  if (f.kind !== kind || f.order !== order || !same(f.fields, fields)) fail("mismatch", `authorization does not match the request (${f.kind} vs ${kind})`);
  if (authSigner(f.auth) !== signer) fail("mismatch", "authorization policy does not belong to the signer");
  return authMessage(chainId, order, kind, fields);
}
