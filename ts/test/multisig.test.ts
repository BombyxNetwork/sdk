import { test } from "node:test";
import assert from "node:assert/strict";
import { BombyxError, addressOfPolicy, chainId, decodeTx, encodeTx, sighash, toHex, txid, wtxid, type Tx } from "../src/index.js";

const rep = (b: number, n: number) => toHex(new Uint8Array(n).fill(b));
const PK = 1952, SIG = 3309;
const ms = "02020303" + rep(0x91, PK) + rep(0x92, PK) + rep(0x93, PK);
const single = "0103" + rep(0x77, PK);
const msAddr = toHex(addressOfPolicy(Buffer.from(ms, "hex")));
const tx: Tx = {
  kind: "transfer",
  inputs: [
    { txid: rep(0x21, 48), index: 0, policy: ms, sigs: [{ key_index: 0, signature: rep(0xa1, SIG) }, { key_index: 2, signature: rep(0xa2, SIG) }] },
    { txid: rep(0x22, 48), index: 1, policy: single, signature: rep(0x88, SIG) },
  ],
  outputs: [
    { value: "1000000", lock: { type: "pay", address: rep(0x23, 32) } },
    { value: "98000", lock: { type: "pay", address: msAddr } },
  ],
};

test("2-of-3 witness matches the Rust/Python vector", () => {
  assert.equal(msAddr, "7a2908ad6811ac3845502a2213a23d22fdbf22e6c3e1d021f8ab2d4ccf37cd51");
  const full = encodeTx(tx);
  assert.equal(full.length, 17_951);
  assert.equal(txid(tx), "a69757e5f4ba4aa176a030d33a55ff1c0b7db5436d3684298ba4536ab9513bd177280244bb2f0d384ec1d7387a5cef2d");
  assert.equal(wtxid(tx), "f54ea791ae06af4527f2cafb35f1bcb08d6f8688726228f302c0c499b9d04947919363705477a28a347a37dffe9f6ecd");
  assert.deepEqual(decodeTx(full), tx);
  const spent = [{ value: "800000", lock: { type: "pay", address: msAddr } }, { value: "300000", lock: { type: "pay", address: toHex(addressOfPolicy(Buffer.from(single, "hex"))) } }] as const;
  assert.equal(toHex(sighash(chainId("devnet"), tx, [...spent], 0)), "f7968e1fb3d479157c17edc76a81ac3b1a167aa3694fbdf440f9c49485a47cfb2d00c78d674379267250423b1cc7733d");
});

test("encoder rejects malformed threshold witnesses and policies", () => {
  const withSigs = (sigs: { key_index: number; signature: string }[], policy = ms): Tx =>
    ({ ...tx, inputs: [{ ...tx.inputs[0]!, policy, sigs } as never, tx.inputs[1]!] }) as Tx;
  const s = (k: number) => ({ key_index: k, signature: rep(0xa1, SIG) });
  for (const [name, bad] of [
    ["too few", withSigs([s(0)])], ["too many", withSigs([s(0), s(1), s(2)])],
    ["repeat", withSigs([s(1), s(1)])], ["unordered", withSigs([s(2), s(0)])], ["out of range", withSigs([s(0), s(3)])],
    ["unsorted keys", withSigs([s(0), s(1)], "02020303" + rep(0x92, PK) + rep(0x91, PK) + rep(0x93, PK))],
    ["n = 1", withSigs([s(0)], "02010103" + rep(0x91, PK))],
    ["m > n", withSigs([s(0), s(1)], "02030203" + rep(0x91, PK) + rep(0x92, PK))],
  ] as const) assert.throws(() => encodeTx(bad), BombyxError, name);
  assert.throws(() => decodeTx(encodeTx(tx).subarray(0, 17_000)), BombyxError);
});
