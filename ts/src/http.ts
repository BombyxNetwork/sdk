import { ATOMS_PER_BOMX, MAX_AMOUNT, fail, utf8 } from "./bytes.js";

/** A JSON-compatible value accepted by the HTTP clients. */
export type Json = string | number | boolean | null | Json[] | {
/** Additional fields returned by the service. */
 [k: string]: Json };
/** A fetch-compatible HTTP transport, optionally supplied instead of the global fetch function. */
 export type Fetch = typeof fetch;

/** Reports an unsuccessful HTTP response or an invalid JSON response. */
export class HttpError extends Error {
  /** HTTP response status code, including successful status codes when JSON parsing fails. */
  readonly status: number;
  /** Parsed response body, raw text when JSON parsing fails, or null for an empty body. */
  readonly body: unknown;
  /**
   * Creates an HTTP response error.
   * @param status - HTTP status code.
   * @param message - Error description to include after the status code.
   * @param body - Parsed response body or raw response text.
   */
  constructor(status: number, message: string, body: unknown) {
    super(`http ${status}: ${message}`);
    this.name = "HttpError";
    this.status = status;
    this.body = body;
  }
}

function errorText(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "error" in body) {
    const e = (body as { error: unknown }).error;
    if (typeof e === "string") return e;
    if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  }
  return fallback;
}

/**
 * Sends an HTTP request without following redirects and parses its JSON response.
 * @param f - Fetch-compatible transport.
 * @param url - Request URL.
 * @param init - Fetch request options; redirect handling is always set to error.
 * @returns The HTTP status and parsed body, or null for an empty body.
 * @throws HttpError if the response is non-successful or contains invalid JSON; transport errors propagate.
 * @internal
 */
export async function requestJson(f: Fetch, url: string, init: RequestInit): Promise<{
  /** HTTP response status code. */
  status: number;
  /** Parsed JSON response body, or null for an empty response. */
  body: unknown }> {
  const r = await f(url, { ...init, redirect: "error" });
  const text = await r.text();
  let body: unknown = null;
  if (text !== "") {
    try {
      body = JSON.parse(text);
    } catch {
      if (r.ok) throw new HttpError(r.status, "response is not JSON", text);
      body = text;
    }
  }
  if (!r.ok) throw new HttpError(r.status, errorText(body, r.statusText || text.slice(0, 200)), body);
  return { status: r.status, body };
}

/**
 * Builds a Basic authorization header from UTF-8 credentials.
 * @param user - Authentication username.
 * @param password - Authentication password.
 * @returns The complete Basic header value.
 * @internal
 */
export function basicAuth(user: string, password: string): string {
  let bin = "";
  for (const b of utf8(`${user}:${password}`)) bin += String.fromCharCode(b);
  return `Basic ${btoa(bin)}`;
}

/**
 * Removes all trailing slashes from a URL string.
 * @param u - Base URL string.
 * @returns The string without trailing slashes.
 * @internal
 */
export const trimBase = (u: string): string => u.replace(/\/+$/, "");

/**
 * Formats an integer amount in atoms as BOMX without trailing fractional zeros.
 * @param atoms - Amount as bigint, from zero through MAX_AMOUNT; 1 BOMX = 100 000 000 atoms.
 * @returns BOMX decimal text with at most eight fractional digits.
 * @throws BombyxError with code range if the value is not a bigint or is outside the permitted amount range.
 */
export function formatBomx(atoms: bigint): string {
  if (typeof atoms !== "bigint" || atoms < 0n || atoms > MAX_AMOUNT) fail("range", `amount ${String(atoms)} out of range`);
  const int = atoms / ATOMS_PER_BOMX;
  const frac = (atoms % ATOMS_PER_BOMX).toString().padStart(8, "0").replace(/0+$/, "");
  return frac === "" ? int.toString() : `${int}.${frac}`;
}

/**
 * Parses unsigned BOMX decimal text into an integer amount in atoms.
 * @param s - BOMX text with no whitespace or leading zeros, except zero itself, and at most eight fractional digits.
 * @returns The amount as bigint atoms; 1 BOMX = 100 000 000 atoms.
 * @throws BombyxError with code decimal for invalid syntax, or range when the amount exceeds MAX_AMOUNT.
 */
export function parseBomx(s: string): bigint {
  const m = typeof s === "string" ? /^(0|[1-9][0-9]*)(?:\.([0-9]{1,8}))?$/.exec(s) : null;
  if (!m) return fail("decimal", `${JSON.stringify(s)} is not a BOMX amount`);
  const v = BigInt(m[1]!) * ATOMS_PER_BOMX + BigInt((m[2] ?? "").padEnd(8, "0"));
  if (v > MAX_AMOUNT) fail("range", `amount ${s} exceeds the maximum`);
  return v;
}
