import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BombyxError, HttpError, Wallet, addressToText, checkCall, checkDeploy, checkPayment, encodeOutput, encodeTx, parseAddress,
  programId, toHex, txid, type Checked, type Output, type Tx,
} from "../src/index.js";
import { mock, type Seen } from "./mock.js";

const dir = new URL("../../../bombyx/chain/vectors/", import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = (n: string): any => JSON.parse(readFileSync(new URL(n, dir), "utf8"));
const txs = new Map<string, Tx>(load("tx.json").txs.map((t: { name: string; decoded: Tx }) => [t.name, t.decoded]));
const spentOf = (name: string): Output[] => load("sighash.json").cases.find((c: { tx: string }) => c.tx === name).spent;

const TOKEN = "t0ken";
const amt = (v: bigint) => ({ atoms: v.toString(), bomx: `${v / 100_000_000n}.${(v % 100_000_000n).toString().padStart(8, "0")}` });
const isMismatch = (e: unknown) => e instanceof BombyxError && (e.code === "mismatch" || e.code === "fee");

const call = txs.get("call") as Extract<Tx, { kind: "call" }>;
const spent = spentOf("call");
const owner = (spent[0]!.lock as { address: string }).address;
const TO = "22".repeat(32);

function transfer(outs: [string, bigint][]): Tx {
  return { kind: "transfer", inputs: call.funding, outputs: outs.map(([a, v]) => ({ value: v.toString(), lock: { type: "pay" as const, address: a } })) };
}
const honestTx = transfer([[TO, 1_500_000_000n], [owner, 3_499_990_000n]]);

function summary(tx: Tx, sp: Output[], c: Pick<Checked, "fee" | "change" | "inputsTotal">, extra: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "p1", txid: txid(tx), tx_hex: toHex(encodeTx(tx)), spent_hex: sp.map((o) => toHex(encodeOutput(o))),
    fee: amt(c.fee), change: amt(c.change), change_address: addressToText("dev", parseAddress(owner, "dev")), inputs: sp.length,
    inputs_total: amt(c.inputsTotal), size: 1, expires_in_secs: 120, ...extra,
  };
}
function sendSummary(tx: Tx, shown: { to?: string; amount?: bigint; fee?: bigint } = {}): Record<string, unknown> {
  const c = checkPayment({ tx_hex: toHex(encodeTx(tx)), spent_hex: spent.map((o) => toHex(encodeOutput(o))), txid: txid(tx) }, {
    to: (tx.outputs[0]!.lock as { address: string }).address, amount: BigInt(tx.outputs[0]!.value),
  });
  return summary(tx, spent, { ...c, fee: shown.fee ?? c.fee }, {
    to: addressToText("dev", parseAddress(shown.to ?? TO, "dev")), amount: amt(shown.amount ?? c.paid),
  });
}

interface WalletMock { url: string; wallet: Wallet; seen: Seen[]; confirms: () => number; close: () => Promise<void> }

async function walletMock(routes: Record<string, (s: Seen) => unknown>): Promise<WalletMock> {
  const m = await mock((s) => {
    if (s.headers.authorization !== `Bearer ${TOKEN}`) return { status: 401, json: { error: "bad token" } };
    if (s.method === "POST" && s.headers["content-type"] !== "application/json") return { status: 415, json: { error: "json" } };
    if (s.url === "/api/status") return { json: { network: "bombyx-devnet-pouw", locked: false, watch_only: false, next_index: 1 } };
    const h = routes[`${s.method} ${s.url}`];
    return h ? { json: h(s) } : { status: 404, json: { error: "not found" } };
  });
  return {
    url: m.url, wallet: new Wallet({ url: m.url, token: TOKEN }), seen: m.seen,
    confirms: () => m.seen.filter((s) => s.url.endsWith("/confirm")).length, close: m.close,
  };
}

async function sendWith(prep: Record<string, unknown>, confirmTxid?: string) {
  return walletMock({
    "POST /api/send/prepare": () => prep,
    "POST /api/send/confirm": () => ({ txid: confirmTxid ?? prep.txid }),
  });
}

test("send: honest wallet is confirmed", async () => {
  const w = await sendWith(sendSummary(honestTx));
  try {
    let reviewed = false;
    const r = await w.wallet.send({ to: addressToText("dev", parseAddress(TO, "dev")), amount: 1_500_000_000n }, { maxFee: 10_000n, review: () => (reviewed = true) });
    assert.equal(r.txid, txid(honestTx));
    assert.equal(r.checked.fee, 10_000n);
    assert.ok(reviewed);
    assert.equal(w.confirms(), 1);
    const prep = w.seen.find((s) => s.url === "/api/send/prepare")!;
    assert.deepEqual(prep.json, { to: addressToText("dev", parseAddress(TO, "dev")), amount: "15" });
    assert.deepEqual(w.seen.find((s) => s.url === "/api/send/confirm")!.json, { id: "p1" });
    await w.wallet.send({ to: TO, amount: 1_500_000_000n });
    assert.equal(w.confirms(), 2);
  } finally {
    await w.close();
  }
});

test("send: dishonest wallet is never confirmed", async () => {
  const cases: [string, Record<string, unknown>][] = [
    ["amount", sendSummary(transfer([[TO, 1_400_000_000n], [owner, 3_599_990_000n]]), { amount: 1_500_000_000n })],
    ["recipient", sendSummary(transfer([["33".repeat(32), 1_500_000_000n], [owner, 3_499_990_000n]]), { to: TO })],
    ["shown recipient", sendSummary(honestTx, { to: "44".repeat(32) })],
    ["fee", sendSummary(transfer([[TO, 1_500_000_000n], [owner, 3_499_980_000n]]), { fee: 10_000n })],
    ["shown amount", sendSummary(honestTx, { amount: 1_600_000_000n })],
    ["bomx", { ...sendSummary(honestTx), amount: { atoms: "1500000000", bomx: "16.00000000" } }],
    ["txid", { ...sendSummary(honestTx), txid: "00".repeat(48) }],
    ["change address", { ...sendSummary(honestTx), change_address: addressToText("dev", parseAddress("55".repeat(32), "dev")) }],
  ];
  for (const [name, prep] of cases) {
    const w = await sendWith(prep);
    try {
      await assert.rejects(w.wallet.send({ to: TO, amount: 1_500_000_000n }), isMismatch, name);
      assert.equal(w.confirms(), 0, name);
    } finally {
      await w.close();
    }
  }
  const w = await sendWith(sendSummary(honestTx));
  try {
    await assert.rejects(w.wallet.send({ to: TO, amount: 1_500_000_000n }, { maxFee: 9_999n }), isMismatch);
    await assert.rejects(w.wallet.send({ to: TO, amount: 1_500_000_000n }, { review: () => false }), (e: unknown) => e instanceof BombyxError && e.code === "rejected");
    await assert.rejects(w.wallet.send({ to: addressToText("main", parseAddress(TO, "dev")), amount: 1n }), BombyxError);
    assert.equal(w.confirms(), 0);
  } finally {
    await w.close();
  }
  const w2 = await sendWith(sendSummary(honestTx), "ab".repeat(48));
  try {
    await assert.rejects(w2.wallet.send({ to: TO, amount: 1_500_000_000n }), isMismatch);
  } finally {
    await w2.close();
  }
});

test("callContract and deploy", async () => {
  const c = call.call;
  const callPrep = (() => {
    const p = { tx_hex: toHex(encodeTx(call)), spent_hex: spent.map((o) => toHex(encodeOutput(o))), txid: txid(call) };
    const k = checkCall(p, { program: c.program, accounts: c.accounts, data: c.data, deposit: c.deposit ? { account: c.deposit.account, amount: BigInt(c.deposit.amount) } : null });
    return summary(call, spent, k, {
      kind: "call", locked: amt(k.locked), refund_address: null, signers: [], program: c.program, accounts: c.accounts, data_hex: c.data,
      deposit: c.deposit ? { account: c.deposit.account, amount: amt(BigInt(c.deposit.amount)) } : null,
      fuel_limit: Number(c.fuel_limit), fuel_price: Number(c.fuel_price), simulation: { ok: true },
      change_address: k.changeAddress ? addressToText("dev", parseAddress(k.changeAddress, "dev")) : "",
    });
  })();
  const intent = {
    program: c.program, accounts: c.accounts, data: c.data,
    deposit: c.deposit ? { account: c.deposit.account, amount: BigInt(c.deposit.amount) } : null, fuel_limit: BigInt(c.fuel_limit),
  };
  const dep = txs.get("deploy") as Extract<Tx, { kind: "deploy" }>;
  const ds = spentOf("deploy");
  const depPrep = (() => {
    const p = { tx_hex: toHex(encodeTx(dep)), spent_hex: ds.map((o) => toHex(encodeOutput(o))), txid: txid(dep) };
    const k = checkDeploy(p, { code: dep.code });
    return summary(dep, ds, k, {
      kind: "deploy", locked: amt(k.locked), refund_address: null, signers: [], program_id: programId(txid(dep), 0), code_bytes: dep.code.length / 2,
      change_address: k.changeAddress ? addressToText("dev", parseAddress(k.changeAddress, "dev")) : "",
    });
  })();
  const run = async (cp: Record<string, unknown>, dp: Record<string, unknown>) =>
    walletMock({
      "POST /api/contract/call/prepare": () => cp,
      "POST /api/contract/call/confirm": () => ({ txid: cp.txid }),
      "POST /api/contract/deploy/prepare": () => dp,
      "POST /api/contract/deploy/confirm": () => ({ txid: dp.txid }),
    });

  const w = await run(callPrep, depPrep);
  try {
    assert.equal((await w.wallet.callContract(intent)).txid, txid(call));
    const body = w.seen.find((s) => s.url === "/api/contract/call/prepare")!.json as Record<string, unknown>;
    assert.equal(body.data_hex, c.data);
    assert.equal(body.fuel_limit, Number(c.fuel_limit));
    assert.equal((await w.wallet.deploy(dep.code)).txid, txid(dep));
    assert.equal(w.confirms(), 2);
    const realCall = (await w.wallet.callContract(intent)).checked.fee;
    assert.equal((await w.wallet.callContract({ ...intent, fee: realCall })).txid, txid(call));
    await assert.rejects(w.wallet.callContract({ ...intent, fee: realCall + 1n }), isMismatch);
    const realDep = (await w.wallet.deploy(dep.code)).checked.fee;
    assert.equal((await w.wallet.deploy(dep.code, { fee: realDep })).txid, txid(dep));
    await assert.rejects(w.wallet.deploy(dep.code, { fee: realDep - 1n }), isMismatch);
    assert.equal(w.confirms(), 6);
    await assert.rejects(w.wallet.callContract({ ...intent, data: c.data + "00" }), isMismatch);
    await assert.rejects(w.wallet.deploy(dep.code + "00"), isMismatch);
    assert.equal(w.confirms(), 6);
  } finally {
    await w.close();
  }
  const bad: [Record<string, unknown>, Record<string, unknown>][] = [
    [{ ...callPrep, locked: amt(BigInt((callPrep.locked as { atoms: string }).atoms) + 1n) }, { ...depPrep, program_id: "00".repeat(32) }],
    [{ ...callPrep, fee: amt(1n) }, { ...depPrep, locked: amt(1n) }],
    [{ ...callPrep, fuel_limit: 1 }, { ...depPrep, code_bytes: 1 }],
  ];
  for (const [cp, dp] of bad) {
    const w2 = await run(cp, dp);
    try {
      await assert.rejects(w2.wallet.callContract(intent), isMismatch);
      await assert.rejects(w2.wallet.deploy(dep.code), isMismatch);
      assert.equal(w2.confirms(), 0);
    } finally {
      await w2.close();
    }
  }
});

test("authorize", async () => {
  const f = load("auth.json");
  const order: string = f.order_id.order_id;
  const fileText: string = f.file.text;
  const fields = Object.fromEntries(fileText.trimEnd().split("\n").slice(1).map((l) => [l.slice(0, l.indexOf(" ")), l.slice(l.indexOf(" ") + 1)]));
  assert.equal(fields.kind, "receipt");
  const req = { kind: "receipt" as const, seq: Number(fields.seq), cumulative: BigInt(fields.cumulative!) };
  const preview = (o: Record<string, unknown> = {}) => ({
    order, kind: "receipt", role: "customer", signer: f.file.signer, counterparty: "11".repeat(32), seq: req.seq,
    cumulative: req.cumulative.toString(), delta: "0", price: null, deliver_by: null, input: null, budget: "0", settled: "0", ...o,
  });
  const run = (prep: unknown, done: unknown) =>
    walletMock({
      [`POST /api/order/${order}/authorize/prepare`]: () => ({ id: "a1", preview: prep, expires_in_secs: 120 }),
      [`POST /api/order/${order}/authorize/confirm`]: () => done,
    });

  const w = await run(preview(), { auth: fileText, preview: preview() });
  try {
    const r = await w.wallet.authorize(order, req);
    assert.equal(r.file.order, order);
    assert.deepEqual(r.file.fields, { seq: fields.seq, cumulative: fields.cumulative });
    assert.equal(r.message.length, 48);
    assert.deepEqual(w.seen.find((s) => s.url.endsWith("/prepare"))!.json, { kind: "receipt", seq: req.seq, cumulative: req.cumulative.toString() });
    await assert.rejects(w.wallet.authorize(order, { ...req, cumulative: req.cumulative + 1n }), isMismatch);
  } finally {
    await w.close();
  }
  const bad: [string, unknown, unknown][] = [
    ["preview cumulative", preview({ cumulative: "1" }), { auth: fileText, preview: preview() }],
    ["confirmed preview", preview(), { auth: fileText, preview: preview({ seq: req.seq + 1 }) }],
    ["signer", preview({ signer: "77".repeat(32) }), { auth: fileText, preview: preview({ signer: "77".repeat(32) }) }],
    ["file fields", preview(), { auth: fileText.replace(`cumulative ${fields.cumulative}`, `cumulative ${BigInt(fields.cumulative!) + 1n}`), preview: preview() }],
    ["file kind", preview(), { auth: fileText.replace("kind receipt", "kind close").replace(/^seq .*\n/m, ""), preview: preview() }],
  ];
  for (const [name, prep, done] of bad) {
    const w2 = await run(prep, done);
    try {
      await assert.rejects(w2.wallet.authorize(order, req), BombyxError, name);
    } finally {
      await w2.close();
    }
  }
});

test("wallet plain endpoints and bridge session", async () => {
  const w = await walletMock({
    "POST /api/unlock": (s) => ({ locked: false, got: s.json }),
    "POST /api/bridge/pair": (s) => ({ token: "bt", pairing: s.json }),
    "POST /api/bridge/approve": (s) => ({ id: "r1", result: "approved", got: s.json }),
    "GET /api/bridge/pending": () => ({ pending: [] }),
  });
  try {
    assert.deepEqual(await w.wallet.unlock("pw"), { locked: false, got: { password: "pw" } } as unknown);
    const p = await w.wallet.pair({ gateway: "dbx1g", index: 0, cap: 5_000_000_000n });
    assert.deepEqual(p.pairing as unknown, { gateway: "dbx1g", index: 0, cap: "5000000000" });
    assert.deepEqual(await w.wallet.pending(), { pending: [] });
    assert.deepEqual(((await w.wallet.approve("r1", false)) as unknown as { got: unknown }).got, { id: "r1", approve: false });
    await assert.rejects(new Wallet({ url: w.url, token: "wrong" }).status(), (e: unknown) => e instanceof HttpError && e.status === 401);
  } finally {
    await w.close();
  }
});

test("fromUrl", async () => {
  const seen: { url: string; auth: string | null }[] = [];
  const f = (async (u: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(u), auth: new Headers(init?.headers).get("authorization") });
    return new Response(JSON.stringify({ locked: false }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  await Wallet.fromUrl("http://127.0.0.1:8091/#token=ab12", f).status();
  assert.deepEqual(seen, [{ url: "http://127.0.0.1:8091/api/status", auth: "Bearer ab12" }]);
  for (const bad of ["http://127.0.0.1:8091/", "http://127.0.0.1:8091/#token=", "http://127.0.0.1:8091/?token=ab12"]) {
    assert.throws(() => Wallet.fromUrl(bad), /no #token=/);
  }
});
