import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BombyxError, NETWORKS, NETWORK_NAME, Tag, addressFromText, addressOfPolicy, addressToText, authMessage, authSigner,
  chainId, decode, decodeAccount, decodeAuth, decodeEvent, decodeOutput, decodeSeeds, decodeTerms, decodeTx, encode, encodeAuth,
  encodeInstruction, encodeOutput, encodeStripped, encodeTerms, encodeTx, formatAuthFile, fromHex, loaderId, deployDeposit, minBalance, programMetaId, LOCK,
  networkOf, orderId, parseAuthFile, parseIdl, pda, programId, saltedProgramId, SYSTEM_PROGRAMS, sighash, taggedHash, taggedHash32, toHex, txid, utf8, wtxid,
  type AuthKind, type Network, type Tx,
} from "../src/index.js";

const dir = new URL("../../../bombyx/chain/vectors/", import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = (n: string): any => {
  const f = JSON.parse(readFileSync(new URL(n, dir), "utf8"));
  assert.equal(f.format, "bombyx-vectors/1");
  return f;
};

function rejects(fn: () => unknown, code?: string): void {
  assert.throws(fn, (e: unknown) => e instanceof BombyxError && (code === undefined || e.code === code), `expected rejection${code ? ` (${code})` : ""}`);
}

test("address.json", () => {
  const f = load("address.json");
  for (const c of f.chain_ids) {
    assert.equal(toHex(chainId(c.network)), c.chain_id);
    assert.equal(NETWORK_NAME[networkOf(c.network)], c.network);
  }
  for (const c of f.tagged_hash) assert.equal(toHex(taggedHash(c.tag, fromHex(c.data))), c.hash);
  for (const c of f.tagged_hash32) assert.equal(toHex(taggedHash32(c.tag, fromHex(c.data))), c.hash);
  const texts = (addr: Uint8Array, t: Record<Network, string>): void => {
    for (const net of NETWORKS) {
      assert.equal(addressToText(net, addr), t[net]);
      const d = addressFromText(t[net]);
      assert.equal(d.network, net);
      assert.equal(toHex(d.address), toHex(addr));
    }
  };
  for (const p of f.policies) {
    const a = addressOfPolicy(fromHex(p.policy));
    assert.equal(toHex(a), p.address);
    texts(a, p.text);
  }
  for (const a of f.addresses) texts(fromHex(a.address, 32), a.text);
  const why: Record<string, string> = {
    "bad checksum": "checksum", "mixed case": "case", "unknown prefix": "prefix", truncated: "checksum", empty: "separator",
    "bech32 (not m) checksum": "checksum", "text version 1": "version", "non-zero padding": "padding", "31-byte payload": "length", "48-byte payload": "length",
  };
  for (const c of f.invalid_text) rejects(() => addressFromText(c.text), why[c.why]);
  assert.equal(f.invalid_text.length, Object.keys(why).length);
  const alice = f.policies.find((p: { name: string }) => p.name === "alice");
  const u = addressFromText(f.uppercase_valid);
  assert.deepEqual([u.network, toHex(u.address)], ["dev", alice.address]);
});

test("tx.json", () => {
  const f = load("tx.json");
  for (const t of f.txs) {
    const tx = t.decoded as Tx;
    const full = encodeTx(tx);
    assert.equal(toHex(full), t.hex, t.name);
    const stripped = encodeStripped(tx);
    assert.equal(stripped.length, t.stripped_len, t.name);
    assert.equal(toHex(full.subarray(0, t.stripped_len)), toHex(stripped));
    assert.equal(txid(tx), t.txid, t.name);
    assert.equal(wtxid(tx), t.wtxid, t.name);
    assert.deepEqual(decodeTx(t.hex), t.decoded, t.name);
  }
});

test("tx strict decoding rejects malformed bytes", () => {
  const f = load("tx.json");
  const t = f.txs.find((x: { decoded: Tx }) => x.decoded.kind === "transfer");
  const b = fromHex(t.hex);
  rejects(() => decodeTx(Uint8Array.of(...b, 0)), "decode");
  rejects(() => decodeTx(b.subarray(0, b.length - 1)), "decode");
  const v = Uint8Array.from(b);
  v[0] = 2;
  rejects(() => decodeTx(v), "decode");
  const k = Uint8Array.from(b);
  k[1] = 9;
  rejects(() => decodeTx(k), "decode");
  const bad = structuredClone(t.decoded);
  bad.outputs[0].value = "100000000000000001";
  rejects(() => encodeTx(bad), "range");
  bad.outputs[0].value = "01";
  rejects(() => encodeTx(bad), "decimal");
  const extra = structuredClone(t.decoded);
  extra.outputs[0].lock.extra = 1;
  rejects(() => encodeTx(extra), "format");
});

test("sighash.json", () => {
  const f = load("sighash.json");
  const chain = chainId(f.network);
  assert.equal(toHex(chain), f.chain_id);
  const txs = new Map<string, Tx>(load("tx.json").txs.map((t: { name: string; decoded: Tx }) => [t.name, t.decoded]));
  for (const c of f.cases) {
    assert.deepEqual(c.spent.map((o: never) => toHex(encodeOutput(o))), c.spent_hex);
    assert.deepEqual(c.spent_hex.map((h: string) => decodeOutput(h)), c.spent);
    assert.equal(toHex(sighash(chain, txs.get(c.tx)!, c.spent, c.input_index)), c.sighash, `${c.tx}#${c.input_index}`);
  }
});

test("auth.json", () => {
  const f = load("auth.json");
  const chain = chainId(f.network);
  assert.equal(toHex(chain), f.chain_id);
  const o = f.order_id;
  assert.equal(toHex(encodeTerms(o.terms)), o.terms_hex);
  assert.deepEqual(decodeTerms(fromHex(o.terms_hex)), o.terms);
  assert.equal(orderId(o.terms, o.first_input), o.order_id);
  const esc = decode(LOCK, fromHex(f.escrow_hex)) as { type: string; order_id: string; terms: unknown };
  assert.equal(toHex(encode(LOCK, esc)), f.escrow_hex);
  assert.deepEqual([esc.type, esc.order_id, esc.terms], ["escrow", o.order_id, o.terms]);
  for (const m of f.messages) assert.equal(toHex(authMessage(chain, o.order_id, m.kind as AuthKind, m.fields)), m.message, m.kind);

  const file = parseAuthFile(f.file.text);
  assert.equal(formatAuthFile(file), f.file.text);
  assert.equal(file.order, o.order_id);
  assert.equal(toHex(encodeAuth(file.auth)), f.file.auth_hex);
  assert.deepEqual(decodeAuth(f.file.auth_hex), file.auth);
  assert.equal(authSigner(file.auth), f.file.signer);
  assert.equal(toHex(authMessage(chain, file.order, file.kind, file.fields)), f.file.message);
  const lines = f.file.text.trimEnd().split("\n");
  const shuffled = [lines[0], ...lines.slice(1).reverse()].join("\n") + "\n";
  assert.equal(formatAuthFile(parseAuthFile(shuffled)), f.file.text);
  rejects(() => parseAuthFile(f.file.text + `${lines[1]}\n`), "format");
  rejects(() => parseAuthFile(f.file.text.replace(/^seq .*\n/m, "")), "format");
  rejects(() => parseAuthFile(f.file.text.replace("kind receipt\n", "kind receipt\nprice 1\n")), "format");
  rejects(() => authMessage(chain, o.order_id, "ruling", { seq: "1", for_provider: "2", penalty: "0" }), "format");
});

test("idl.json", () => {
  const f = load("idl.json");
  const idl = parseIdl(f.idl);
  for (const c of f.encode) assert.equal(toHex(encodeInstruction(idl, c.instruction, c.args)), c.data, JSON.stringify(c));
  const why: Record<string, string> = {
    "missing argument": "argument", "unknown argument": "argument", sign: "decimal", "leading zero": "decimal", empty: "decimal",
    "not decimal": "decimal", "u64 overflow": "range", "u8 overflow": "range", "bytes without hex:/text: prefix": "format",
    "bytes(32) too long": "size", "unknown instruction": "instruction",
  };
  for (const c of f.types) {
    const text = f.idl.replace('"type":"bytes(32)"', `"type":"${c.type}"`);
    if (c.valid) parseIdl(text);
    else rejects(() => parseIdl(text), "idl");
  }
  for (const c of f.invalid) rejects(() => encodeInstruction(idl, c.instruction, c.args), why[c.why]);
  for (const c of f.events) assert.deepEqual(decodeEvent(idl, fromHex(c.log)), c.event);
  for (const c of f.accounts) assert.deepEqual(decodeAccount(idl, fromHex(c.data)), c.account);
  assert.equal(loaderId(), f.ids.loader);
  for (const p of f.ids.program_meta) assert.equal(programMetaId(p.program), p.id);
  for (const c of f.deposits.account) assert.equal(minBalance(c.data_len), BigInt(c.atoms));
  for (const c of f.deposits.deploy) assert.equal(deployDeposit(c.code_len), BigInt(c.atoms));
  for (const n of [-1, 1.5, NaN, Infinity, 2 ** 53]) assert.throws(() => deployDeposit(n), (e: unknown) => e instanceof BombyxError && e.code === "range");
  assert.equal(toHex(taggedHash32(Tag.LOADER)), f.ids.loader);
  for (const p of f.ids.program_id) assert.equal(programId(p.txid, p.index), p.id);
  for (const p of f.ids.pda) {
    const seeds = p.seeds.map((s: string) => fromHex(s));
    assert.deepEqual(decodeSeeds(fromHex(p.seeds_hex)).map(toHex), p.seeds);
    assert.equal(pda(p.program, seeds), p.id);
  }
  const ix = f.encode.find((c: { instruction: string }) => c.instruction === "transfer");
  assert.equal(toHex(encodeInstruction(idl, "transfer", { amount: BigInt(ix.args.amount) })), ix.data);
  rejects(() => parseIdl(f.idl.replace('"bombyx_idl":2', '"bombyx_idl":3')), "idl");
  rejects(() => parseIdl(f.idl.replace('"bombyx_idl":2', '"bombyx_idl":1')), "idl");
  rejects(() => parseIdl(f.idl.replace('"tag":77', '"tag":256')), "idl");
  const v1 = f.idl.replace('"bombyx_idl":2', '"bombyx_idl":1').replace(/,"accounts":\[\{"name":"Mint".*?\}\]\}\](?=,"events")/, "");
  assert.deepEqual(parseIdl(v1).accounts, []);
  rejects(() => decodeSeeds(Uint8Array.of(1, 33, ...new Uint8Array(33))), "size");
  assert.equal(toHex(utf8("EVT")), "455654");
});

test("system and salted program ids match the chain", () => {
  assert.equal(SYSTEM_PROGRAMS.brc1, "219e270215571df4e34537b6ac6dbe878d0089864d55dc039de92e6790c89a1b");
  assert.equal(SYSTEM_PROGRAMS.wbomx, "35a45e1d124b4799269eb8bada34c0251756758c2158856a4554c85d64ce258d");
  assert.equal(saltedProgramId("45".repeat(32), "46".repeat(32), new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])), "7c843ac7873b56fede9eecb3edccf8dc7b5cef2f37ec83a009ececde184cc128");
});
