# @bombyx/sdk

Bombyx TypeScript SDK (ESM, Node ≥ 20.19 / browsers). The main entry uses `@noble/hashes`. The separate signer imports `@noble/post-quantum` and `@scure/bip39`.

```sh
# Not published on npm. Use it from this repository:
cd ts && npm ci && npm run build   # Output goes to dist/; other packages depend on "file:../sdk/ts"
npm test        # Build, then test canonical vectors and networking modules
```

## Modules

| Category | Module | Contents |
|---|---|---|
| Core | `address` `codec` `tx` `auth` `contract` `verify` | Addresses/Bech32m, transaction encoding, txid/sighash, order authorization files, contract IDL, intent checks; checked byte for byte against `chain/vectors` |
| Network | `rpc` | Node JSON-RPC 2.0 (HTTP, batches ≤ 50, WebSocket subscriptions `newtip`/`newtx`/`addr:`) |
| Network | `explorer` | Read-only explorer API |
| Network | `wallet` | Local wallet `bombyxd wallet serve` (two-step signing with checks) |
| Network | `client` | Client bridge `bombyx-client serve` (compatible with OpenAI Batch) |
| Node only | `@bombyx/sdk/node` | Reads cookie and passphrase files (uses `node:fs`; not exported from the main entry point) |

Amounts are `bigint` atoms (or decimal strings), never floating point. `formatBomx(atoms)` returns BOMX text without trailing zeros (`150000000n → "1.5"`, `0n → "0"`). `parseBomx` does the reverse.

## Local signing for wallets

Only import `@bombyx/sdk/signing` in the wallet context. The entry provides 24-word recovery and ML-DSA-87 signing. Clear the returned entropy and seed after use, and close the signer on lock. Browser apps should request signatures from a wallet.

Use `verifyMessage(expectedNetwork, expectedOrigin, exactText, expectedAddress, proof)` with independently chosen values. Include a single-use challenge in the text. The digest binds the chain ID, canonical origin and unnormalized UTF-8 text with little-endian byte lengths. Messages use the separate `bombyx/v1/dapp-message/ml-dsa-87` context. The Rust digest fixture in [message-vector.rs](test/message-vector.rs) uses the existing primitives crate. Run it against a release build of the node from this directory.

```sh
deps=../bombyx/chain/target/release/deps
rustc --edition=2021 test/message-vector.rs -L dependency="$deps" --extern bombyx_primitives="$(ls "$deps"/libbombyx_primitives-*.rlib | head -1)" -o /tmp/bombyx-message-vector
/tmp/bombyx-message-vector
```

## Remote wallet checks

The wallet signs, and the SDK checks before `confirm`. `send` / `callContract` / `deploy` work as follows:

1. `prepare` returns the signed transaction `tx_hex` and the spent outputs `spent_hex`.
2. `checkPayment` / `checkCall` / `checkDeploy` decode the transaction independently and recompute the txid, payment, locked amount, change, and fee.
3. Each value is compared with the wallet's summary (`amount`, `fee`, `change`, `locked`, change address, …).
4. `confirm` runs only if everything matches, and the returned txid is checked. Any mismatch before this step throws `BombyxError` (`mismatch` / `fee`) without confirming.

Known limit: the SDK can confirm that all change goes to one address, but not that the address belongs to the wallet. Change uses the next unassigned index, which the SDK cannot derive without the seed.
The wallet is the signer and is already trusted. The checks catch wallet bugs and transactions that differ from what the wallet displays. By default, fees have no cap and only need to match the summary. Pass `maxFee` for automated calls.

Fixed signing address: with `callContract({..., fromIndex})` / `deploy(code, { fromIndex })`, the wallet spends only coins from the address at that index and returns change to it.
An identity in contracts (mint authority, holder, delegate) can then sign successive transactions. The SDK also checks that every input, the change address, and the refund address belong to that address.

Order authorization with `authorize` works the same way: the preview must match the request, and `checkAuthFile` checks the kind, order, fields, and signer of the returned `bombyx-auth v1` file.

## Example

```ts
import { NodeRpc, Explorer, Wallet, BatchClient } from "@bombyx/sdk";
import { rpcFromCookie } from "@bombyx/sdk/node";

// Node RPC
const rpc = rpcFromCookie("http://127.0.0.1:8332/", "/data/bombyx.redb.cookie");
const info = await rpc.getInfo();
const ws = await rpc.socket();                 // Node 22 global WebSocket
for await (const tip of await ws.subscribeTips()) console.log(tip.height);

// Explorer
const ex = new Explorer({ url: "http://127.0.0.1:8094" });
const tx = await ex.tx(txid);                  // null if not found

// Wallet: confirms only after the SDK's checks pass
const w = new Wallet({ url: "http://127.0.0.1:8091", token });
const { txid } = await w.send({ to: "dbx1…", amount: 150_000_000n }, { maxFee: 100_000n });
const { file } = await w.authorize(orderId, { kind: "receipt", seq: 5, cumulative: 300_000_000n });

// Client bridge
const c = new BatchClient({ url: "http://127.0.0.1:8090", apiKey: "bx-…" });
const f = await c.uploadFile(jsonl);
const b = await c.waitBatch((await c.createBatch({ inputFileId: f.id })).id);
const { output } = await c.results(b);
```

To avoid creating a batch twice, pass `createBatch({ inputFileId, idempotencyKey })`, which sends the `Idempotency-Key` header. The SDK does not generate a key. Reuse the same key when retrying the same logical request. The same key with different parameters returns 409.

Browsers cannot set the WebSocket `Authorization` header. Supply your own connection through `rpc.socket({ connect })`, for example through a same-origin reverse proxy.

## Local signing

Import `recoveryWords`, `recover`, and `deriveSigner` from `@bombyx/sdk/signing` only in a trusted wallet context. The default account and address indexes are zero. Call `close()` after use and wipe the entropy and seed buffers. JavaScript cannot guarantee erasure of strings or intermediate copies.

`signPayment` checks an explicit recipient, amount and maximum fee. The caller must obtain the ordered spent outputs from its configured node and confirm the chain name. Payment signatures use the chain sighash and ML-DSA-87 context. Application messages use a separate proposed domain, `bombyx/v1/dapp-message`, followed by the 48-byte chain ID, the origin and the message. Each UTF-8 string is prefixed by its byte length as a little-endian u32. Relying parties must issue and consume a fresh challenge. Use `verifyMessage` and check the returned policy against the expected address.
