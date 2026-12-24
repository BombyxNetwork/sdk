import { Tag, fail, fromHex, taggedHash, taggedHash32, utf8 } from "./bytes.js";

/**
 * Address network class: main, test, or development.
 */
export type Network = "main" | "test" | "dev";
/**
 * Supported address network classes in main, test, development order.
 */
export const NETWORKS: readonly Network[] = ["main", "test", "dev"];
/**
 * Base chain name for each address network class; test and development names may have a hyphenated suffix.
 */
export const NETWORK_NAME: Record<Network, string> = { main: "bombyx-mainnet", test: "bombyx-testnet", dev: "bombyx-devnet" };
/**
 * Bech32m address prefixes: `bx` for main, `tbx` for test, and `dbx` for development.
 */
export const HRP: Record<Network, string> = { main: "bx", test: "tbx", dev: "dbx" };

/**
 * Policy algorithm number of ML-DSA-65: 3.
 */
export const ALG_ML_DSA_65 = 3;
/**
 * ML-DSA-65 public-key length in bytes: 1952.
 */
export const PUBKEY_LEN = 1952;
/**
 * Single-key policy length in bytes, including the two-byte `01 03` prefix.
 */
export const POLICY_LEN = 2 + PUBKEY_LEN;
/**
 * ML-DSA-65 signature length in bytes: 3309.
 */
export const SIG_LEN = 3309;

/**
 * Derives a 48-byte chain ID from the full UTF-8 chain name.
 * @param name - Full chain name reported by node RPC or the wallet API, including any suffix.
 * @returns The domain-separated chain-name hash.
 */
export const chainId = (name: string): Uint8Array => taggedHash(Tag.CHAIN_ID, utf8(name));

/**
 * Resolves a full chain name to its address network class.
 * @param name - Exact main chain name, or a test/development base name with an optional hyphenated suffix.
 * @returns The matching network class.
 * @throws BombyxError - With code `network` for an unrecognized chain name.
 */
export function networkOf(name: string): Network {
  if (name === "bombyx-mainnet") return "main";
  for (const n of ["dev", "test"] as const) if (name === NETWORK_NAME[n] || name.startsWith(`${NETWORK_NAME[n]}-`)) return n;
  return fail("network", `unknown network class for ${JSON.stringify(name)}`);
}

/**
 * Validates the length and prefix of a single-key authorization policy.
 * @param policy - Bytes in the form `01 03` followed by a 1952-byte ML-DSA-65 public key.
 * @param what - Label included in validation errors; defaults to `policy`.
 * @returns Nothing if the policy has the required encoding.
 * @throws BombyxError - With code `format` for an incorrect length or prefix.
 */
export function checkPolicy(policy: Uint8Array, what = "policy"): void {
  if (policy.length !== POLICY_LEN || policy[0] !== 1 || policy[1] !== ALG_ML_DSA_65) fail("format", `${what}: policy must be 01 03 ‖ ${PUBKEY_LEN}-byte key`);
}

/**
 * Maximum number of public keys in a threshold spending policy: 7.
 */
export const MAX_KEYS = 7;
/**
 * Maximum threshold spending policy length in bytes, including its four-byte header.
 */
export const MAX_POLICY_LEN = 4 + MAX_KEYS * PUBKEY_LEN;

/**
 * Validates a single-key or threshold spending policy encoding.
 * @param p - Policy bytes; threshold policies require 2–7 strictly increasing keys and a threshold from 1 to the key count.
 * @param what - Label included in validation errors; defaults to `policy`.
 * @returns `null` for a single-key policy, or the required signature count `m` and key count `n`.
 * @throws BombyxError - With code `format` for an invalid version, algorithm, length, threshold, key count, or key order.
 */
export function checkSpendPolicy(p: Uint8Array, what = "policy"): {
  /** Required number of signatures. */
  m: number;
  /** Total number of keys in the threshold policy. */
  n: number } | null {
  if (p[0] === 1) return (checkPolicy(p, what), null);
  if (p[0] !== 2 || p.length < 4) return fail("format", `${what}: unknown policy version`);
  const [m, n, alg] = [p[1]!, p[2]!, p[3]!];
  if (alg !== ALG_ML_DSA_65) fail("format", `${what}: unknown signature algorithm ${alg}`);
  if (n < 2 || n > MAX_KEYS) fail("format", `${what}: n must be 2..=7`);
  if (m < 1 || m > n) fail("format", `${what}: m must be 1..=n`);
  if (p.length !== 4 + n * PUBKEY_LEN) fail("format", `${what}: threshold policy length ${p.length}`);
  for (let i = 1; i < n; i++) {
    const a = p.subarray(4 + (i - 1) * PUBKEY_LEN, 4 + i * PUBKEY_LEN), b = p.subarray(4 + i * PUBKEY_LEN, 4 + (i + 1) * PUBKEY_LEN);
    if (cmpBytes(a, b) >= 0) fail("format", `${what}: keys must be strictly increasing`);
  }
  return { m, n };
}

function cmpBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/**
 * Derives the raw address hash of a validated spending policy.
 * @param policy - Single-key or threshold spending policy bytes.
 * @returns The 32-byte address hash.
 * @throws BombyxError - With code `format` if the spending policy is malformed.
 */
export function addressOfPolicy(policy: Uint8Array): Uint8Array {
  checkSpendPolicy(policy);
  return taggedHash32(Tag.ADDRESS, policy);
}

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32M = 0x2bc830a3;
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const DATA_CHARS = 52;

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = (((chk & 0x1ffffff) << 5) ^ v) >>> 0;
    for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk = (chk ^ GEN[i]!) >>> 0;
  }
  return chk;
}

function hrpExpand(hrp: string): number[] {
  const c = [...hrp].map((x) => x.charCodeAt(0));
  return [...c.map((x) => x >> 5), 0, ...c.map((x) => x & 31)];
}

/**
 * Encodes a raw address as version-zero Bech32m text for a network.
 * @param net - Address network class selecting the prefix.
 * @param addr - Exactly 32 raw address bytes.
 * @returns The lowercase Bech32m address.
 * @throws BombyxError - With code `length` if the address is not 32 bytes.
 */
export function addressToText(net: Network, addr: Uint8Array): string {
  if (addr.length !== 32) fail("length", "address must be 32 bytes");
  const hrp = HRP[net];
  const data = [0];
  let acc = 0,
    bits = 0;
  for (const b of addr) {
    acc = ((acc << 8) | b) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      data.push((acc >> bits) & 31);
    }
  }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const pm = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ BECH32M;
  for (let i = 0; i < 6; i++) data.push((pm >>> (5 * (5 - i))) & 31);
  return hrp + "1" + data.map((d) => CHARSET[d]).join("");
}

/**
 * Decodes and validates a version-zero Bech32m address.
 * @param text - All-lowercase or all-uppercase address text; mixed case is rejected.
 * @returns The detected network class and 32 raw address bytes.
 * @throws BombyxError - For invalid length, characters, case, separator, checksum, prefix, version, or padding.
 */
export function addressFromText(text: string): {
  /** Network class identified by the address prefix. */
  network: Network;
  /** Decoded 32-byte raw address. */
  address: Uint8Array } {
  if (typeof text !== "string") fail("charset", "not a string");
  if (text.length > 90) fail("length", "text longer than 90");
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c < 33 || c > 126) fail("charset", "invalid character");
  }
  if (text.toLowerCase() !== text && text.toUpperCase() !== text) fail("case", "mixed upper and lower case");
  const s = text.toLowerCase();
  const pos = s.lastIndexOf("1");
  if (pos < 1 || pos + 7 > s.length) fail("separator", "missing separator, empty prefix or short checksum");
  const hrp = s.slice(0, pos);
  const data: number[] = [];
  for (const c of s.slice(pos + 1)) {
    const d = CHARSET.indexOf(c);
    if (d < 0) fail("charset", "invalid data character");
    data.push(d);
  }
  if (polymod([...hrpExpand(hrp), ...data]) !== BECH32M) fail("checksum", "Bech32m checksum mismatch");
  const network = NETWORKS.find((n) => HRP[n] === hrp);
  if (!network) return fail("prefix", `unknown prefix ${JSON.stringify(hrp)}`);
  const body = data.slice(0, -6);
  if (body.length === 0 || body[0] !== 0) fail("version", "text version must be 0");
  if (body.length - 1 !== DATA_CHARS) fail("length", `${body.length - 1} data characters, expected ${DATA_CHARS}`);
  const out = new Uint8Array(32);
  let acc = 0,
    bits = 0,
    at = 0;
  for (const d of body.slice(1)) {
    acc = ((acc << 5) | d) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (acc >> bits) & 0xff;
    }
  }
  if (bits !== 4 || (acc & 15) !== 0) fail("padding", "non-zero padding bits");
  return { network, address: out };
}

/**
 * Parses network-specific Bech32m text or a raw lowercase hexadecimal address.
 * @param s - Bech32m address or exactly 64 lowercase hexadecimal characters.
 * @param net - Required network for Bech32m text; raw hexadecimal has no network check.
 * @returns The 32 raw address bytes.
 * @throws BombyxError - For malformed address text or a Bech32m network mismatch.
 */
export function parseAddress(s: string, net: Network): Uint8Array {
  if (/^[0-9a-f]{64}$/.test(s)) return fromHex(s, 32);
  const { network, address } = addressFromText(s);
  if (network !== net) fail("prefix", `address is for ${network}, expected ${net}`);
  return address;
}
