import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { deriveSigner, recover, recoveryWords, messageDigest, verifyMessage } from "../src/signing.js";
import {
  chainId,
  fromHex,
  toHex,
  txid,
  encodeOutput,
  encodeTx,
  decodeTx,
  signedInputs,
  sighash,
  utf8,
  type Tx,
  type Output,
  SIG_LEN,
} from "../src/index.js";

test("wallet HD Rust vector and network separation", async () => {
  const words = recoveryWords(new Uint8Array(32).fill(127));
  const { seed } = await recover(words, "TREZOR");
  const signer = deriveSigner(seed, "dev");
  assert.equal(signer.owner, "fe30d1281bfc73c8da37880a4f3b2db7b8b68291e40bd98c3da52cebd6cc1029");
  assert.equal(signer.address.length, 63);
  assert.equal(deriveSigner(seed, "main").address.length, 62);
  assert.notEqual(deriveSigner(seed, "dev", 0, 1).owner, signer.owner);
  await assert.rejects(recover(words.split(" ").slice(0, 12).join(" ")));
  const net = "bombyx-devnet",
    origin = "https://example.org";
  const proof = signer.signMessage(net, origin, "test");
  assert.ok(verifyMessage(net, origin, "test", signer.address, proof));
  assert.ok(!verifyMessage(net, origin, "other", signer.address, proof));
  assert.ok(!verifyMessage(net, "https://example.com", "test", signer.address, proof));
  assert.ok(!verifyMessage(net + "-2", origin, "test", signer.address, proof));
  assert.throws(() => signer.signMessage("bombyx-mainnet", origin, "test"));
  assert.ok(!verifyMessage(net, origin, "test", "ff".repeat(32), proof));
  assert.ok(!verifyMessage(net, origin, "test", signer.address, { ...proof, policy: "ff" }));
  assert.ok(
    !ml_dsa65.verify(fromHex(proof.signature), messageDigest(net, origin, "test"), fromHex(proof.policy).subarray(2), {
      context: utf8("bombyx/v1/ml-dsa-65"),
    }),
  );
  assert.throws(() => deriveSigner(seed, "dev", -1));
  assert.throws(() => deriveSigner(seed, "dev", 0, 2 ** 32));
  assert.equal(deriveSigner(seed, "main").owner, "c490ac19e19b9aa8c0181770ed553a3f7a8ec9c38d839d9754aae52adbdfd158");
  assert.equal(deriveSigner(seed, "test").owner, "7b42683715965a5aaaf509e7e39d6390011c558635716a9ccfd1cc551ebd9e6d");
  signer.close();
  assert.throws(() => signer.signMessage(net, origin, "test"));
});
test("Rust ACVP ML-DSA-65 key generation and deterministic signature", () => {
  const vectors = readFileSync("../bombyx/chain/crates/bombyx-crypto/src/acvp_mldsa65.txt", "utf8").split("\n");
  const field = (name: string) =>
    fromHex(
      vectors
        .find((l) => l.startsWith(name + " "))!
        .split(" ")[1]!
        .toLowerCase(),
    );
  assert.equal(toHex(ml_dsa65.keygen(field("keygen.seed")).publicKey), toHex(field("keygen.pk")));
  const signature = ml_dsa65.sign(field("siggen.message"), field("siggen.sk"), {
    context: field("siggen.context"),
    extraEntropy: false,
  });
  assert.ok(toHex(signature) === toHex(field("siggen.signature")));
});
test("payment checks change, fee, network and signature context", () => {
  const s = deriveSigner(crypto.getRandomValues(new Uint8Array(64)), "dev");
  const net = "bombyx-devnet",
    to = "55".repeat(32);
  const pay = (value: string, address: string): Output => ({ value, lock: { type: "pay", address } });
  const spent = [pay("10000", s.owner)];
  const prepare = (change: string) => {
    const tx: Tx = {
      kind: "transfer",
      inputs: [{ policy: s.policy, txid: "42".repeat(48), index: 0, signature: "00".repeat(SIG_LEN) }],
      outputs: [pay("1000", to), pay("8000", change)],
    };
    return { tx_hex: toHex(encodeTx(tx)), txid: txid(tx), spent_hex: spent.map((o) => toHex(encodeOutput(o))) };
  };
  const intent = { to, amount: 1000n, maxFee: 1000n };
  assert.throws(() => s.signPayment(net, prepare("66".repeat(32)), intent));
  assert.throws(() => s.signPayment(net, prepare(s.owner), { ...intent, maxFee: 999n }));
  const tx = decodeTx(s.signPayment(net, prepare(s.owner), intent).tx_hex);
  const input = signedInputs(tx)[0]!;
  assert.ok(
    "signature" in input &&
      ml_dsa65.verify(
        fromHex(input.signature),
        sighash(chainId(net), tx, spent, 0),
        fromHex(input.policy).subarray(2),
        { context: utf8("bombyx/v1/ml-dsa-65") },
      ),
  );
  const prepareRef = (owner: string) => {
    const tx: Tx = {
      kind: "transfer",
      inputs: [{ txid: "42".repeat(48), index: 0, sigs: [{ key_index: 0, signature: "00".repeat(SIG_LEN) }] }],
      outputs: [pay("1000", to), pay("8000", s.owner)],
    };
    return { tx_hex: toHex(encodeTx(tx)), txid: txid(tx), spent_hex: [pay("10000", owner)].map((o) => toHex(encodeOutput(o))) };
  };
  assert.throws(() => s.signPayment(net, prepareRef("66".repeat(32)), intent));
  const ref = signedInputs(decodeTx(s.signPayment(net, prepareRef(s.owner), intent).tx_hex))[0]!;
  assert.ok(
    !("policy" in ref) &&
      ml_dsa65.verify(fromHex(ref.sigs[0]!.signature), sighash(chainId(net), tx, spent, 0), fromHex(s.policy).subarray(2), {
        context: utf8("bombyx/v1/ml-dsa-65"),
      }),
  );
  s.close();
});

test("payments spend timed outputs of the signer", () => {
  const s = deriveSigner(crypto.getRandomValues(new Uint8Array(64)), "dev");
  const net = "bombyx-devnet",
    to = "55".repeat(32);
  const pay = (value: string, address: string): Output => ({ value, lock: { type: "pay", address } });
  const timed = (value: string, address: string): Output => ({ value, lock: { type: "timed", address, unlock: "7" } });
  const prepare = (spent: Output[]) => {
    const tx: Tx = {
      kind: "transfer",
      inputs: spent.map((_, i) => ({ policy: s.policy, txid: "42".repeat(48), index: i, signature: "00".repeat(SIG_LEN) })),
      outputs: [pay("1000", to), pay("15000", s.owner)],
    };
    return { tx_hex: toHex(encodeTx(tx)), txid: txid(tx), spent_hex: spent.map((o) => toHex(encodeOutput(o))) };
  };
  const intent = { to, amount: 1000n, maxFee: 1000n };
  const spent = [pay("10000", s.owner), timed("7000", s.owner)];
  const signed = s.signPayment(net, prepare(spent), intent);
  assert.deepEqual(signed.spent_hex, spent.map((o) => toHex(encodeOutput(o))));
  const tx = decodeTx(signed.tx_hex);
  for (const [i, input] of signedInputs(tx).entries()) {
    assert.ok(
      "signature" in input &&
        ml_dsa65.verify(fromHex(input.signature), sighash(chainId(net), tx, spent, i), fromHex(input.policy).subarray(2), {
          context: utf8("bombyx/v1/ml-dsa-65"),
        }),
    );
  }
  const asPay = [pay("10000", s.owner), pay("7000", s.owner)];
  const input1 = signedInputs(tx)[1]!;
  assert.ok("signature" in input1 && !ml_dsa65.verify(fromHex(input1.signature), sighash(chainId(net), tx, asPay, 1), fromHex(input1.policy).subarray(2), { context: utf8("bombyx/v1/ml-dsa-65") }));
  assert.throws(() => s.signPayment(net, prepare([pay("10000", s.owner), timed("7000", "66".repeat(32))]), intent));
  s.close();
});

test("contract calls sign only the checked call with change to the signer", () => {
  const s = deriveSigner(crypto.getRandomValues(new Uint8Array(64)), "dev");
  const net = "bombyx-devnet";
  const pay = (value: string, address: string): Output => ({ value, lock: { type: "pay", address } });
  const spent = [pay("50000", s.owner), pay("7000", s.owner)];
  const call = {
    program: "ab".repeat(32),
    accounts: [
      { id: "01".repeat(32), writable: true },
      { id: "02".repeat(32), writable: false },
    ],
    data: "03" + "00".repeat(8),
    deposit: { account: 0, amount: "4000" },
    gas_limit: "20000",
    gas_price: "1",
  };
  const prepare = (change: string, data = call.data) => {
    const tx: Tx = {
      kind: "call",
      funding: spent.map((_, i) => ({ policy: s.policy, txid: "42".repeat(48), index: i, signature: "00".repeat(SIG_LEN) })),
      call: { ...call, data },
      outputs: [pay("30000", change)],
    };
    return { tx_hex: toHex(encodeTx(tx)), txid: txid(tx), spent_hex: spent.map((o) => toHex(encodeOutput(o))) };
  };
  const intent = {
    program: call.program,
    accounts: call.accounts,
    data: call.data,
    deposit: { account: 0, amount: 4000n },
    gas_limit: 20000n,
    gas_price: 1n,
    maxFee: 23000n,
  };
  assert.throws(() => s.signCall(net, prepare("66".repeat(32)), intent), /change/i);
  assert.throws(() => s.signCall(net, prepare(s.owner, "04"), intent), /intent/);
  assert.throws(() => s.signCall(net, prepare(s.owner), { ...intent, maxFee: 22999n }), /fee/);
  assert.throws(() => s.signCall(net, prepare(s.owner), { ...intent, deposit: null }), /deposit/);
  assert.throws(() => s.signCall("bombyx-mainnet", prepare(s.owner), intent));
  const signed = s.signCall(net, prepare(s.owner), intent);
  const tx = decodeTx(signed.tx_hex);
  assert.equal(signed.txid, txid(tx));
  for (const [i, input] of signedInputs(tx).entries())
    assert.ok(
      "signature" in input &&
        ml_dsa65.verify(fromHex(input.signature), sighash(chainId(net), tx, spent, i), fromHex(input.policy).subarray(2), {
          context: utf8("bombyx/v1/ml-dsa-65"),
        }),
    );
  s.close();
  assert.throws(() => s.signCall(net, prepare(s.owner), intent));
});

test("message digests match the independent Rust framing vectors", () => {
  const digest = (site: string, text: string) => toHex(messageDigest("bombyx-devnet", site, text));
  const origin = "https://xn--bcher-kva.example";
  assert.equal(
    digest(origin, "café\n\u8776"),
    "c02ebe5799aa55755bbc2bf12e0cf05188b23ee9eb6ddd01036d075f4a7bcbd4ab3d6138fb495da297fe6cdb8023555a",
  );
  assert.equal(
    digest("http://localhost:3000", "x".repeat(4096)),
    "d1efca9d40d4bce816679e88abc01a4e063b915623229fff629be547ebe0e5e3fbe29ff2744e341e3d2b4cc5bbdcfcd4",
  );
  assert.throws(() => digest(origin, ""));
  assert.throws(() => digest(origin, "x".repeat(4097)));
});
