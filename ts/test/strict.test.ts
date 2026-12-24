import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BombyxError, OUTPUT, addressToText, checkCall, checkDeploy, checkPayment, decode, decodeEvent, decodeOutput, decodeSeeds,
  decodeTx, deployDeposit, encodeOutput, encodeTx, minBalance, programMetaId, networkOf, pda, utf8, parseAddress, parseIdl, toHex, txid,
  type Output, type Prepared, type Tx,
} from "../src/index.js";

const dir = new URL("../../../bombyx/chain/vectors/", import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = (n: string): any => JSON.parse(readFileSync(new URL(n, dir), "utf8"));
const txs = new Map<string, Tx>(load("tx.json").txs.map((t: { name: string; decoded: Tx }) => [t.name, t.decoded]));
const spentOf = (name: string): Output[] => load("sighash.json").cases.find((c: { tx: string }) => c.tx === name).spent;
const rejects = (fn: () => unknown, code: string): void => {
  assert.throws(fn, (e: unknown) => e instanceof BombyxError && e.code === code, `expected ${code}`);
};
const prepared = (tx: Tx, spent: Output[]): Prepared => ({ tx_hex: toHex(encodeTx(tx)), spent_hex: spent.map((o) => toHex(encodeOutput(o))), txid: txid(tx) });

test("strict output decoding", () => {
  const o = encodeOutput({ value: "1", lock: { type: "bond", provider: "11".repeat(32), order: null } });
  const flag = Uint8Array.from(o);
  flag[o.length - 1] = 2;
  rejects(() => decode(OUTPUT, flag), "decode");
  const big = Uint8Array.from(o);
  big.set([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f], 0);
  rejects(() => decodeOutput(big), "range");
  rejects(() => decodeOutput(o.subarray(0, o.length - 1)), "decode");
});

test("deploy code length prefix over the limit is rejected", () => {
  const t = txs.get("deploy") as Extract<Tx, { kind: "deploy" }>;
  const b = encodeTx(t);
  const at = 1 + 1 + 2 + t.funding.length * 50;
  assert.equal(toHex(b.subarray(at, at + 4)), toHex(Uint8Array.of(...[0, 1, 2, 3].map((i) => ((t.code.length / 2) >> (8 * i)) & 0xff))));
  const huge = Uint8Array.from(b);
  huge.set([0x01, 0x00, 0x08, 0x00], at);
  rejects(() => decodeTx(huge), "size");
});

test("network class of chain names", () => {
  assert.deepEqual(["bombyx-devnet", "bombyx-devnet-pouw", "bombyx-testnet", "bombyx-testnet-2", "bombyx-mainnet"].map(networkOf),
    ["dev", "dev", "test", "test", "main"]);
  for (const bad of ["bombyx-mainnet-x", "bombyx-devnetx", "bombyx", ""]) rejects(() => networkOf(bad), "network");
});

test("address network and seeds and events", () => {
  const a = new Uint8Array(32).fill(7);
  assert.equal(toHex(parseAddress(addressToText("dev", a), "dev")), toHex(a));
  rejects(() => parseAddress(addressToText("main", a), "dev"), "prefix");
  assert.equal(toHex(parseAddress(toHex(a), "main")), toHex(a));
  assert.equal(addressToText("main", a).length, 62);
  assert.equal(addressToText("dev", a).length, 63);
  rejects(() => parseAddress("07".repeat(48), "dev"), "length");
  rejects(() => addressToText("dev", new Uint8Array(48)), "length");
  rejects(() => decodeSeeds(Uint8Array.of(1, 2, 0xaa, 0xbb, 0xcc)), "decode");
  rejects(() => decodeSeeds(Uint8Array.of(2, 1, 0xaa)), "decode");
  rejects(() => decodeSeeds(Uint8Array.of(17)), "size");
  const id = Uint8Array.from({ length: 32 }, (_, i) => i);
  assert.match(pda("11".repeat(32), [utf8("mint"), id]), /^[0-9a-f]{64}$/);
  rejects(() => pda("11".repeat(32), [new Uint8Array(33)]), "size");
  rejects(() => pda("11".repeat(48), [id]), "format");
  const idl = parseIdl(JSON.stringify({
    bombyx_idl: 1, name: "t", version: "1", instructions: [], errors: [],
    events: [{ name: "flag", topic: toHex(new TextEncoder().encode("flag\0\0\0\0")), fields: [{ name: "on", type: "bool" }] }],
  }));
  const log = (b: number) => Uint8Array.of(0x45, 0x56, 0x54, ...new TextEncoder().encode("flag\0\0\0\0"), b);
  assert.deepEqual(decodeEvent(idl, log(1)), { name: "flag", fields: [["on", "true"]] });
  assert.equal(decodeEvent(idl, log(2)), null);
  assert.equal(decodeEvent(idl, log(1).subarray(0, 11)), null);
});

test("checkPayment", () => {
  const call = txs.get("call") as Extract<Tx, { kind: "call" }>;
  const spent = spentOf("call");
  const owner = (spent[0]!.lock as { address: string }).address;
  const to = "22".repeat(32);
  const tx: Tx = {
    kind: "transfer",
    inputs: call.funding,
    outputs: [
      { value: "1500000000", lock: { type: "pay", address: to } },
      { value: "3499990000", lock: { type: "pay", address: owner } },
    ],
  };
  const p = prepared(tx, spent);
  const c = checkPayment(p, { to, amount: 1_500_000_000n, maxFee: 10_000n });
  assert.deepEqual([c.paid, c.change, c.fee, c.inputsTotal, c.changeAddress], [1_500_000_000n, 3_499_990_000n, 10_000n, 5_000_000_000n, owner]);
  rejects(() => checkPayment(p, { to, amount: 1_500_000_001n }), "mismatch");
  rejects(() => checkPayment(p, { to, amount: 1_500_000_000n, maxFee: 9_999n }), "fee");
  rejects(() => checkPayment({ ...p, txid: "00".repeat(48) }, { to, amount: 1_500_000_000n }), "mismatch");
  rejects(() => checkPayment({ ...p, spent_hex: [] }, { to, amount: 1_500_000_000n }), "mismatch");
  const foreign = [{ value: "5000000000", lock: { type: "pay", address: "33".repeat(32) } } as Output];
  rejects(() => checkPayment(prepared(tx, foreign), { to, amount: 1_500_000_000n }), "mismatch");
  const two = structuredClone(tx) as Extract<Tx, { kind: "transfer" }>;
  two.outputs.push({ value: "1", lock: { type: "pay", address: "44".repeat(32) } });
  rejects(() => checkPayment(prepared(two, spent), { to, amount: 1_500_000_000n }), "mismatch");
  const over = structuredClone(tx) as Extract<Tx, { kind: "transfer" }>;
  over.outputs[1]!.value = "3500000001";
  rejects(() => checkPayment(prepared(over, spent), { to, amount: 1_500_000_000n }), "mismatch");
  const bond = structuredClone(tx) as Extract<Tx, { kind: "transfer" }>;
  bond.outputs[1]!.lock = { type: "bond", provider: owner, order: null };
  rejects(() => checkPayment(prepared(bond, spent), { to, amount: 1_500_000_000n }), "mismatch");
  rejects(() => checkPayment(prepared(call, spent), { to, amount: 0n }), "mismatch");
});

test("checkCall and checkDeploy", () => {
  const call = txs.get("call") as Extract<Tx, { kind: "call" }>;
  const spent = spentOf("call");
  const c = call.call;
  const intent = {
    program: c.program, accounts: c.accounts, data: c.data,
    deposit: c.deposit ? { account: c.deposit.account, amount: BigInt(c.deposit.amount) } : null,
    gas_limit: BigInt(c.gas_limit),
  };
  const r = checkCall(prepared(call, spent), intent);
  const outs = call.outputs.reduce((n, o) => n + BigInt(o.value), 0n);
  assert.equal(r.fee + r.locked + outs, r.inputsTotal);
  assert.equal(r.locked, c.deposit ? BigInt(c.deposit.amount) : 0n);
  rejects(() => checkCall(prepared(call, spent), { ...intent, data: c.data + "00" }), "mismatch");
  rejects(() => checkCall(prepared(call, spent), { ...intent, gas_limit: 1n }), "mismatch");
  rejects(() => checkCall(prepared(call, spent), { ...intent, deposit: c.deposit ? null : { account: 0, amount: 1n } }), "mismatch");
  rejects(() => checkCall(prepared(call, spent), { ...intent, accounts: c.accounts.map((a) => ({ ...a, writable: !a.writable })) }), "mismatch");

  const dep = txs.get("deploy") as Extract<Tx, { kind: "deploy" }>;
  const ds = spentOf("deploy");
  const d = checkDeploy(prepared(dep, ds), { code: dep.code });
  assert.equal(d.locked, deployDeposit(dep.code.length / 2));
  assert.equal(d.fee, 5_000_000_000n - 4_000_000_000n - d.locked);
  rejects(() => checkDeploy(prepared(dep, ds), { code: dep.code + "00" }), "mismatch");
  rejects(() => checkDeploy(prepared(dep, ds), { code: dep.code, maxFee: d.fee - 1n }), "fee");
});


test("reference witness signature count", () => {
  const r = txs.get("transfer_reference")!;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sig = (r as any).inputs[1].sigs[0];
  for (const n of [0, 8]) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bad = structuredClone(r) as any;
    bad.inputs[1].sigs = Array(n).fill(sig);
    rejects(() => encodeTx(bad), "format");
  }
  const b = Uint8Array.from(encodeTx(r));
  b[b.length - 3315] = 0;
  rejects(() => decodeTx(b), "format");
});
