import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { NodeRpc } from "./rpc.js";
import type { Fetch } from "./http.js";

/**
 * Reads Basic authentication credentials from the first line of a UTF-8 cookie file.
 * @param path - Cookie file path; the first colon separates username and password.
 * @returns The username and password, with a trailing carriage return removed.
 * @throws Error if the first line has no colon after a nonempty username; file-system read errors propagate.
 */
export function readCookie(path: string): {
  /** Username before the first colon on the cookie file’s first line. */
  user: string;
  /** Password following the first colon, excluding the line ending. */
  password: string } {
  const line = readFileSync(path, "utf8").split("\n")[0]!.replace(/\r$/, "");
  const at = line.indexOf(":");
  if (at <= 0) throw new Error(`${path}: not a cookie file`);
  return { user: line.slice(0, at), password: line.slice(at + 1) };
}

/**
 * Reads the first line of a UTF-8 password file.
 * @param path - Password file path.
 * @returns The first line without its line ending, or an empty string for an empty file.
 * @throws File-system read errors if the file cannot be read.
 */
export function readPasswordFile(path: string): string {
  return readFileSync(path, "utf8").split("\n")[0]!.replace(/\r$/, "");
}

/**
 * Creates a node RPC client using credentials read from a cookie file.
 * @param url - HTTP node RPC endpoint.
 * @param cookiePath - Path to the cookie file containing username:password on its first line.
 * @param fetch - Optional fetch-compatible transport; defaults to global fetch.
 * @returns A client ready to send requests; creation does not contact the node.
 * @throws Error for a malformed cookie; file-system read errors propagate.
 */
export function rpcFromCookie(url: string, cookiePath: string, fetch?: Fetch): NodeRpc {
  return new NodeRpc({ url, ...readCookie(cookiePath), fetch });
}

/**
 * Creates a node RPC client using a username and a password file.
 * @param url - HTTP node RPC endpoint.
 * @param user - Basic authentication username.
 * @param passwordPath - Path to a UTF-8 file whose first line contains the password.
 * @param fetch - Optional fetch-compatible transport; defaults to global fetch.
 * @returns A client ready to send requests; creation does not contact the node.
 * @throws File-system read errors if the password file cannot be read.
 */
export function rpcFromPasswordFile(url: string, user: string, passwordPath: string, fetch?: Fetch): NodeRpc {
  return new NodeRpc({ url, user, password: readPasswordFile(passwordPath), fetch });
}

/**
 * Returns the cookie file that `reel node` writes for its RPC port.
 * @param port - RPC port of the local node; `reel node` uses 18545.
 * @returns `$XDG_CACHE_HOME/bombyx/reel/rpc-<port>.cookie` when `XDG_CACHE_HOME` is absolute, otherwise the same path under `~/Library/Caches` on macOS or `~/.cache` elsewhere.
 */
export function localNodeCookie(port = 18545): string {
  const xdg = process.env.XDG_CACHE_HOME;
  const root = xdg && isAbsolute(xdg) ? xdg : join(homedir(), process.platform === "darwin" ? "Library/Caches" : ".cache");
  return join(root, "bombyx", "reel", `rpc-${port}.cookie`);
}

/**
 * Creates a node RPC client for the local devnet started by `reel node`.
 * @param port - RPC port of the local node; `reel node` uses 18545.
 * @param fetch - Optional fetch-compatible transport; defaults to global fetch.
 * @returns A client for `http://127.0.0.1:<port>` authenticated with the node's cookie; creation does not contact the node.
 * @throws Error if the cookie file is missing because no `reel node` runs on that port, or if it is malformed.
 */
export function localNode(port = 18545, fetch?: Fetch): NodeRpc {
  const path = localNodeCookie(port);
  if (!existsSync(path)) throw new Error(`no local node on port ${port}: ${path} not found; start one with \`reel node\``);
  return rpcFromCookie(`http://127.0.0.1:${port}`, path, fetch);
}
