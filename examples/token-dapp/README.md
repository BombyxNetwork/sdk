# token-dapp: a BRC-1 token flow with wallet signing (TypeScript / Node)

Uses `@bombyx/sdk` (local dependency `file:../../ts`) to run a full set of operations on a BRC-1 standard token (`chain/contracts/standards/brc1`, specified in `docs/en/specs/standard-contracts.md` §2). It then reads the accounts back from the chain and checks every amount.

| Step | Signer | Instruction |
|---|---|---|
| 1 | Alice | Deploy BRC-1 (or use the program in `BRC1_PROGRAM`) |
| 2 | Alice (mint authority) | `init_mint` (tag `SILK`, 6 decimals) |
| 3 | Alice (mint authority) | `init_metadata` (name, symbol, URI) |
| 4 | Anyone (Alice pays the deposits) | `init_account` ×2: one holding account each for Alice and Bob |
| 5 | Alice (mint authority) | `mint_to` 1,000,000 → Alice |
| 6 | Alice (holder) | `transfer` 250,000 → Bob |
| 7 | Alice (holder) | `approve` an allowance of 100,000 for Bob (expected current allowance: 0) |
| 8 | Bob (delegate) | `transfer_from` 60,000: Alice → Bob |

Checks: supply 1,000,000 = the sum of holdings; Alice 690,000, Bob 310,000; remaining allowance 40,000; metadata fields and authority; each contract account holds exactly its storage deposit `min_balance(len)`; each wallet's on-chain BOMX balance = starting balance − fees − locked amount, to the atom.

## Run on devnet

```bash
examples/token-dapp/run-devnet.sh
```

Requires the Rust toolchain (with the `wasm32v1-none` target), Node ≥ 20, and `jq`. The script builds `bombyxd`, the standard contracts, the SDK, and this example. It starts a mining node and two wallets (Alice 30 BOMX, Bob 5 BOMX), each with its own `wallet serve`, then runs `dist/token-dapp.js`. It ends with `PASS token-dapp on devnet (…s)`, after about 30 seconds on the development machine.

## Step by step

```bash
(cd ts && npm install && npm run build)          # Build the SDK first; this example uses its dist
cd examples/token-dapp && npm install && npm run build

BOMBYX_RPC_URL=http://127.0.0.1:8332 BOMBYX_RPC_COOKIE=~/.bombyx/devnet.redb.cookie \
ALICE_WALLET='http://127.0.0.1:7070/#token=…' BOB_WALLET='http://127.0.0.1:7071/#token=…' \
BRC1_WASM=../../bombyx/chain/contracts/target/wasm32v1-none/release/bombyx_std_brc1.wasm \
TOKEN_TAG=SILK npm start
```

| Environment variable | Description |
|---|---|
| `BOMBYX_RPC_URL`, `BOMBYX_RPC_COOKIE` | Node JSON-RPC URL and cookie file |
| `ALICE_WALLET`, `BOB_WALLET` | URLs printed by `bombyxd wallet serve` (with `#token=`) |
| `BRC1_PROGRAM` | ID of a deployed BRC-1 program. If set, nothing is deployed |
| `BRC1_WASM` | wasm to deploy when `BRC1_PROGRAM` is not set (built by `bombyxd contract build --dir contracts`) |
| `BRC1_IDL` | Default: `chain/contracts/standards/brc1/brc1.idl.json` |
| `TOKEN_TAG` | Mint tag, default `SILK`. The mint ID is derived from (creator, tag), so use a new tag to rerun with the same wallet |

## How it works

**The SDK holds no private keys.** For each transaction, the wallet's `prepare` returns a signed transaction. The SDK decodes it independently and checks the program, accounts, instruction data, deposit, change, and fee (`maxFee`). The SDK also checks that the signer is the `fromIndex` address, and this program's `review` callback checks that the simulation succeeded. `confirm` runs only when all checks pass. Any mismatch throws an error and the wallet does not broadcast.

**All account IDs are derived from seeds** (`pda`; a 32-byte ID is one seed):

```ts
const mint  = pda(program, [utf8("mint"), fromHex(alice), utf8("SILK")]);
const acctA = pda(program, [utf8("acct"), fromHex(mint), fromHex(alice)]);
const allow = pda(program, [utf8("allow"), fromHex(acctA), fromHex(bob)]);
```

**Deposits for new accounts** are sent with the call (`deposit: { account: <account index>, amount: minBalance(len) }`): mint 42 B, holding 73 B, metadata 310 B, allowance 105 B.

**The signer is the address whose coins are spent.** In this example each wallet has one fixed identity, the address at index 0. Every call and deployment passes `fromIndex: 0`, so the wallet spends only that address's coins and returns change to it. The mint authority, holder, and delegate therefore keep the same address. Before confirm, the SDK checks that every input comes from that address and that the change and refund addresses equal it. The identity address must hold coins (`run-devnet.sh` funds index 0).
