import { readFileSync, writeFileSync } from "node:fs";
import {
  BatchClient, Wallet, deployDeposit, encodeInstruction, minBalance, parseAddress, parseIdl, pda, toHex, utf8,
} from "../dist/src/index.js";
import { rpcFromCookie } from "../dist/src/node.js";

const env = (k) => process.env[k] ?? (() => { throw new Error(`missing ${k}`); })();
const rpc = rpcFromCookie(env("E2E_RPC_URL"), env("E2E_RPC_COOKIE"));
const wallet = new Wallet({ url: env("E2E_WALLET_URL"), token: env("E2E_WALLET_TOKEN") });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (what, got, want) => {
  if (got !== want) throw new Error(`FAIL ${what}: got ${got}, want ${want}`);
  console.log(`  ok  ${what} = ${got}`);
};
async function confirmed(txid) {
  for (let i = 0; i < 600; i++) {
    const t = await rpc.getTx(txid);
    if (t && t.height !== null && t.height !== undefined) return t;
    await sleep(200);
  }
  throw new Error(`TIMEOUT waiting for ${txid}`);
}
async function onChain() {
  const { addresses } = await wallet.addresses();
  let s = 0n;
  for (const a of addresses) for (const u of await rpc.getUtxos(a.address)) s += BigInt(u.amount);
  return s;
}

async function chainPhase() {
  const { network } = await wallet.network();
  const start = await onChain();
  console.log(`[ts] wallet on chain ${start} atoms`);

  console.log("[ts] == transfer 1.5 BOMX");
  const to = env("E2E_TO");
  const before = (await rpc.getUtxos(to)).reduce((s, u) => s + BigInt(u.amount), 0n);
  const pay = await wallet.send({ to, amount: 150_000_000n }, { maxFee: 1_000_000n });
  await confirmed(pay.txid);
  ok("recipient received", (await rpc.getUtxos(to)).reduce((s, u) => s + BigInt(u.amount), 0n) - before, 150_000_000n);

  console.log("[ts] == deploy the token contract");
  const code = toHex(readFileSync(env("E2E_WASM")));
  const dep = await wallet.deploy(code, { maxFee: 50_000_000n });
  await confirmed(dep.txid);
  const program = dep.prepared.program_id;
  ok("program executable", (await rpc.getAccount(program))?.executable, true);
  ok("deploy locked = deployDeposit(code)", dep.checked.locked, deployDeposit(code.length / 2));

  console.log("[ts] == call init_mint (authority = deployment change address = only signer of the next transaction)");
  const authority = dep.checked.changeAddress;
  const idl = parseIdl(readFileSync(env("E2E_IDL"), "utf8"));
  const mint = pda(program, [utf8("mint"), parseAddress(authority, network), utf8("SILK")]);
  const data = encodeInstruction(idl, "init_mint", { tag: "text:SILK", authority, decimals: 8 });
  const deposit = { account: 0, amount: minBalance(42) };
  const call = await wallet.callContract({ program, accounts: [{ id: mint, writable: true }], data: toHex(data), deposit }, { maxFee: 50_000_000n });
  ok("simulation ok", call.prepared.simulation.ok, true);
  ok("call signer = authority", call.prepared.refund_address && toHex(parseAddress(call.prepared.refund_address, network)), authority);
  const callTx = await confirmed(call.txid);
  const acct = await rpc.getAccount(mint);
  ok("mint account balance = deposit", acct && BigInt(acct.balance), deposit.amount);
  const receipt = (await rpc.getReceipts(callTx.block)).find((r) => r.tx === callTx.index);
  const refund = BigInt(call.prepared.gas_limit - receipt.gas_used) * BigInt(call.prepared.gas_price);
  ok("unused gas refunded", receipt.appended.reduce((s, o) => s + BigInt(o.amount), 0n), refund);

  const spent = 150_000_000n + pay.checked.fee + dep.checked.locked + dep.checked.fee + call.checked.locked + call.checked.fee - refund;
  ok("wallet on chain after 3 txs", await onChain(), start - spent);

  console.log("[ts] == pair with the bridge (address holding the remaining coins)");
  const { addresses } = await wallet.addresses();
  let index = -1;
  for (const a of addresses) if ((await rpc.getUtxos(a.address)).length) index = a.index;
  const pair = await wallet.pair({ gateway: env("E2E_GATEWAY"), index, cap: BigInt(env("E2E_CAP")) });
  writeFileSync(env("E2E_BRIDGE_TOKEN_FILE"), pair.token + "\n", { mode: 0o600 });
  writeFileSync(env("E2E_STATE"), JSON.stringify({ balance: (start - spent).toString(), pairing: pair.pairing.id }));
  console.log(`[ts] paired index ${index}`);
}

async function aiPhase() {
  const st = JSON.parse(readFileSync(env("E2E_STATE"), "utf8"));
  const c = new BatchClient({ url: env("E2E_BRIDGE_URL"), apiKey: env("E2E_BRIDGE_KEY") });
  console.log("[ts] == run a batch of AI tasks through the bridge");
  const f = await c.uploadFile(readFileSync(env("E2E_INPUT")));
  const idem = `e2e-ts-${f.id}`;
  const b = await c.createBatch({ inputFileId: f.id, idempotencyKey: idem });
  ok("idempotent replay = same batch", (await c.createBatch({ inputFileId: f.id, idempotencyKey: idem })).id, b.id);
  const done = await c.waitBatch(b.id, { intervalMs: 300, timeoutMs: 240_000 });
  ok("batch status", done.status, "completed");
  const { output } = await c.results(done);
  ok("output = dev-echo", output === readFileSync(env("E2E_EXPECT"), "utf8"), true);
  const bill = await c.billing();
  ok("orders opened", bill.orders.length, 1);
  const info = await rpc.getOrder(bill.orders[0].order);
  const budget = BigInt(env("E2E_BUDGET"));
  ok("escrow holds the budget", info.escrow && BigInt(info.escrow.amount), budget);
  ok("billing authorized = metered", BigInt(bill.authorized_unsettled), BigInt(done.bombyx.metered));
  ok("wallet on chain after order", await onChain(), BigInt(st.balance) - budget);
  const p = (await wallet.pairings()).pairings.find((x) => x.id === st.pairing);
  ok("pairing spent = budget", BigInt(p.spent), budget);
  console.log("[ts] PASS");
}

const phase = process.argv[2];
await (phase === "chain" ? chainPhase() : phase === "ai" ? aiPhase() : Promise.reject(new Error("phase: chain | ai")));
