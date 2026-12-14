import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type CallPrepared, type Hex32, type Hex48, type Idl, type Network, type TxResult,
  Wallet, encodeInstruction, formatBomx, fromHex, minBalance, parseAddress, parseIdl, pda,
  readLe, toHex, utf8,
} from "@bombyx/sdk";
import { rpcFromCookie } from "@bombyx/sdk/node";

const env = (k: string, dflt?: string): string => {
  const v = process.env[k] ?? dflt;
  if (v === undefined) throw new Error(`missing environment variable ${k}`);
  return v;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_FEE = 50_000_000n;
const IDENTITY = 0;

const rpc = rpcFromCookie(env("BOMBYX_RPC_URL"), env("BOMBYX_RPC_COOKIE"));
const defaultIdl = fileURLToPath(new URL("../../../bombyx/chain/contracts/standards/brc1/brc1.idl.json", import.meta.url));
const idl: Idl = parseIdl(readFileSync(env("BRC1_IDL", defaultIdl), "utf8"));

function ok<T>(what: string, got: T, want: T): void {
  if (got !== want) throw new Error(`FAIL ${what}: got ${String(got)}, want ${String(want)}`);
  console.log(`  ok  ${what} = ${String(got)}`);
}

async function confirmed(txid: Hex48): Promise<void> {
  for (let i = 0; i < 600; i++) {
    const t = await rpc.getTx(txid);
    if (t && t.height !== null && t.height !== undefined) return;
    await sleep(200);
  }
  throw new Error(`TIMEOUT waiting for ${txid}`);
}

class Party {
  spent = 0n;
  start = 0n;
  constructor(readonly name: string, readonly wallet: Wallet, readonly network: Network, readonly id: Hex32) {}

  static async open(name: string, url: string): Promise<Party> {
    const wallet = Wallet.fromUrl(url);
    const { network } = await wallet.network();
    const first = (await wallet.addresses()).addresses.find((a) => a.index === IDENTITY);
    if (!first) throw new Error(`${name}: wallet has no address 0`);
    const p = new Party(name, wallet, network, toHex(parseAddress(first.address, network)));
    p.start = await p.onChain();
    console.log(`[${name}] identity ${first.address}, ${formatBomx(p.start)} BOMX on chain`);
    return p;
  }

  async onChain(): Promise<bigint> {
    let s = 0n;
    for (const a of (await this.wallet.addresses()).addresses) for (const u of await rpc.getUtxos(a.address)) s += BigInt(u.amount);
    return s;
  }

  async call(program: Hex32, ix: string, accounts: [Hex32, boolean][], args: Record<string, string | bigint | number>,
    o: { deposit?: { index: number; len: number } } = {}): Promise<TxResult<CallPrepared>> {
    const data = encodeInstruction(idl, ix, args);
    const deposit = o.deposit ? { account: o.deposit.index, amount: minBalance(o.deposit.len) } : null;
    const r = await this.wallet.callContract(
      { program, accounts: accounts.map(([id, writable]) => ({ id, writable })), data: toHex(data), deposit, fromIndex: IDENTITY },
      {
        maxFee: MAX_FEE,
        review: (p) => {
          if ((p.simulation as { ok?: boolean } | null)?.ok !== true) throw new Error(`${ix}: simulation failed ${JSON.stringify(p.simulation)}`);
          return true;
        },
      },
    );
    await confirmed(r.txid);
    this.spent += r.checked.fee + r.checked.locked;
    console.log(`[${this.name}] ${ix} ${r.txid.slice(0, 16)}… fee ${r.checked.fee} locked ${r.checked.locked}`);
    return r;
  }
}

async function data(id: Hex32): Promise<Uint8Array> {
  const a = await rpc.getAccount(id);
  if (!a) throw new Error(`account ${id} not found`);
  return fromHex(a.data_hex);
}
const u64At = (b: Uint8Array, at: number) => readLe(b.slice(at, at + 8));
const idAt = (b: Uint8Array, at: number) => toHex(b.slice(at, at + 32));
const strAt = (b: Uint8Array, at: number) => new TextDecoder().decode(b.slice(at + 1, at + 1 + b[at]!));

async function readMint(id: Hex32) {
  const b = await data(id);
  return { kind: String.fromCharCode(b[0]!), authority: idAt(b, 1), supply: u64At(b, 33), decimals: b[41]! };
}
async function readHolding(id: Hex32) {
  const b = await data(id);
  return { kind: String.fromCharCode(b[0]!), mint: idAt(b, 1), owner: idAt(b, 33), amount: u64At(b, 65) };
}
async function readAllowance(id: Hex32) {
  const b = await data(id);
  return { account: idAt(b, 1), owner: idAt(b, 33), spender: idAt(b, 65), amount: u64At(b, 97) };
}
async function readMeta(id: Hex32) {
  const b = await data(id);
  return { mint: idAt(b, 1), authority: idAt(b, 33), name: strAt(b, 65), symbol: strAt(b, 98), uri: strAt(b, 109) };
}
const balanceOf = async (id: Hex32) => BigInt((await rpc.getAccount(id))?.balance ?? -1);

async function main() {
  const alice = await Party.open("alice", env("ALICE_WALLET"));
  const bob = await Party.open("bob", env("BOB_WALLET"));

  let program = process.env.BRC1_PROGRAM as Hex32 | undefined;
  if (!program) {
    const code = toHex(readFileSync(env("BRC1_WASM")));
    const dep = await alice.wallet.deploy(code, { maxFee: MAX_FEE, fromIndex: IDENTITY });
    await confirmed(dep.txid);
    alice.spent += dep.checked.fee + dep.checked.locked;
    program = dep.prepared.program_id;
    console.log(`[alice] deployed BRC-1 program ${program}`);
  }
  ok("program executable", (await rpc.getAccount(program))?.executable, true);

  const tag = env("TOKEN_TAG", "SILK");
  const A = alice.id, B = bob.id;
  const mint = pda(program, [utf8("mint"), fromHex(A), utf8(tag)]);
  const meta = pda(program, [utf8("meta"), fromHex(mint)]);
  const acctA = pda(program, [utf8("acct"), fromHex(mint), fromHex(A)]);
  const acctB = pda(program, [utf8("acct"), fromHex(mint), fromHex(B)]);
  const allowance = pda(program, [utf8("allow"), fromHex(acctA), fromHex(B)]);

  await alice.call(program, "init_mint", [[mint, true]], { tag: `text:${tag}`, authority: A, decimals: 6 },
    { deposit: { index: 0, len: 42 } });
  await alice.call(program, "init_metadata", [[mint, false], [meta, true]],
    { name: "text:Silk Token", symbol: `text:${tag}`, uri: "text:https://example.invalid/silk.json" },
    { deposit: { index: 1, len: 310 } });

  await alice.call(program, "init_account", [[mint, false], [acctA, true]], { owner: A }, { deposit: { index: 1, len: 73 } });
  await alice.call(program, "init_account", [[mint, false], [acctB, true]], { owner: B }, { deposit: { index: 1, len: 73 } });

  await alice.call(program, "mint_to", [[mint, true], [acctA, true]], { amount: 1_000_000n });
  await alice.call(program, "transfer", [[acctA, true], [acctB, true]], { amount: 250_000n });
  await alice.call(program, "approve", [[acctA, false], [allowance, true]], { spender: B, expected: 0n, amount: 100_000n },
    { deposit: { index: 1, len: 105 } });

  await bob.call(program, "transfer_from", [[allowance, true], [acctA, true], [acctB, true]], { amount: 60_000n });

  console.log("== on-chain state");
  const m = await readMint(mint);
  ok("mint layout", m.kind, "M");
  ok("mint authority = alice", m.authority, A);
  ok("total supply", m.supply, 1_000_000n);
  ok("decimals", m.decimals, 6);
  const md = await readMeta(meta);
  ok("metadata mint", md.mint, mint);
  ok("metadata authority = alice", md.authority, A);
  ok("metadata name", md.name, "Silk Token");
  ok("metadata symbol", md.symbol, tag);
  const ha = await readHolding(acctA), hb = await readHolding(acctB);
  ok("alice holding owner", ha.owner, A);
  ok("bob holding owner", hb.owner, B);
  ok("alice balance", ha.amount, 1_000_000n - 250_000n - 60_000n);
  ok("bob balance", hb.amount, 250_000n + 60_000n);
  ok("supply = sum of holdings", ha.amount + hb.amount, m.supply);
  const al = await readAllowance(allowance);
  ok("allowance account/spender", `${al.account === acctA}/${al.spender === B}`, "true/true");
  ok("allowance left", al.amount, 100_000n - 60_000n);
  ok("mint deposit", await balanceOf(mint), minBalance(42));
  ok("metadata deposit", await balanceOf(meta), minBalance(310));
  ok("holding deposits", (await balanceOf(acctA)) + (await balanceOf(acctB)), 2n * minBalance(73));
  ok("allowance deposit", await balanceOf(allowance), minBalance(105));
  ok("alice BOMX on chain", await alice.onChain(), alice.start - alice.spent);
  ok("bob BOMX on chain", await bob.onChain(), bob.start - bob.spent);

  console.log(JSON.stringify({ program, mint, meta, accounts: { alice: acctA, bob: acctB }, allowance }));
  console.log("PASS token-dapp");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
