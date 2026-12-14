import { test } from "node:test";
import assert from "node:assert/strict";
import { BombyxError, addressOfPolicy, chainId, decodeTx, encodeTx, sighash, toHex, txid, wtxid, type Tx } from "../src/index.js";

const rep = (b: number, n: number) => toHex(new Uint8Array(n).fill(b));
const PK = 2592, SIG = 4627;
const ms = "02020301" + rep(0x91, PK) + rep(0x92, PK) + rep(0x93, PK);
const single = "0101" + rep(0x77, PK);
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
  assert.equal(msAddr, "2c769a8d11f27a76813db9a8d5de5a6eccc2091497e842acdf4c7d55ba05409d");
  const full = encodeTx(tx);
  assert.equal(full.length, 24_465);
  assert.equal(txid(tx), "d165de5d0bbbf8624bf9489524721a3ea613c7ff96345b596e0090189f459dd348ac1df09793ef83e59ea61a307cee2e");
  assert.equal(wtxid(tx), "c00cbcfbfb66b7deb2e6f7e9d3f850647d4be3db9aef12498737f9075f283bcac8963ea74b87dd8c2101dc1c8ebec17b");
  assert.deepEqual(decodeTx(full), tx);
  const spent = [{ value: "800000", lock: { type: "pay", address: msAddr } }, { value: "300000", lock: { type: "pay", address: toHex(addressOfPolicy(Buffer.from(single, "hex"))) } }] as const;
  assert.equal(toHex(sighash(chainId("devnet"), tx, [...spent], 0)), "95d3d6f2c9da3cd839139919dc564d9b093e45d60628c97d2981ea32730c326f01a0db1127caa503aafa83398be85a50");
});

test("encoder rejects malformed threshold witnesses and policies", () => {
  const withSigs = (sigs: { key_index: number; signature: string }[], policy = ms): Tx =>
    ({ ...tx, inputs: [{ ...tx.inputs[0]!, policy, sigs } as never, tx.inputs[1]!] }) as Tx;
  const s = (k: number) => ({ key_index: k, signature: rep(0xa1, SIG) });
  for (const [name, bad] of [
    ["too few", withSigs([s(0)])], ["too many", withSigs([s(0), s(1), s(2)])],
    ["repeat", withSigs([s(1), s(1)])], ["unordered", withSigs([s(2), s(0)])], ["out of range", withSigs([s(0), s(3)])],
    ["unsorted keys", withSigs([s(0), s(1)], "02020301" + rep(0x92, PK) + rep(0x91, PK) + rep(0x93, PK))],
    ["n = 1", withSigs([s(0)], "02010101" + rep(0x91, PK))],
    ["m > n", withSigs([s(0), s(1)], "02030201" + rep(0x91, PK) + rep(0x92, PK))],
  ] as const) assert.throws(() => encodeTx(bad), BombyxError, name);
  assert.throws(() => decodeTx(encodeTx(tx).subarray(0, 24_000)), BombyxError);
});
