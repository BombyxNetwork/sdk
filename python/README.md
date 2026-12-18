# Bombyx Python SDK

Requires Python ≥ 3.10 and **only the standard library** at runtime. `openai` is an optional extra.

```bash
pip install bombyx            # Base package
pip install 'bombyx[openai]'  # Also install the official openai package, for openai_compat
```

Read the [SDK guide](https://developers.bombyx.network/sdks) and the [API reference](https://developers.bombyx.network/reference/sdk-python).

## Modules

| Category | Module | Purpose |
|---|---|---|
| Core (checked byte for byte against the canonical vectors) | `address` `tx` `auth` `contract` `verify` | Addresses/Bech32m, transaction encoding and txid, order authorization files, contract IDL, intent checks |
| Network | `rpc.NodeRpc` | [Node JSON-RPC 2.0](https://developers.bombyx.network/specs/node-rpc): all methods, batches (≤ 50), WebSocket subscriptions |
| | `explorer.Explorer` | Read-only [explorer API](https://developers.bombyx.network/specs/explorer-api) |
| | `wallet.Wallet` | Local wallet `bombyxd wallet serve` ([wallet API](https://developers.bombyx.network/specs/wallet-api)) |
| | `client.BatchClient`, `openai_compat.openai_client` | Client bridge `bombyx-client serve` (compatible with OpenAI Batch) |

Amounts are integer atoms, or decimal strings returned unchanged by the API. They never use floating point. `format_bomx(atoms)` converts atoms to BOMX text
without trailing zeros (`150000000 → "1.5"`, `100000000 → "1"`). With `fixed=True` it keeps 8 decimals (`"1.50000000"`).

## Security model: the wallet signs, the SDK checks before confirming

The SDK holds no private keys. `Wallet.send / call_contract / deploy` work as follows:

1. Call the wallet's `prepare`. It returns the signed transaction `tx_hex`, the spent outputs `spent_hex`, and the summary shown to the user.
2. The SDK decodes the transaction independently, recomputes the txid, and uses `check_payment` / `check_call` / `check_deploy` to check that it does only what was requested.
3. The wallet's `amount`/`locked`, `fee`, `change`, `inputs_total`, recipient address, change address, program ID, and other summary fields must equal the values computed from the transaction.
4. Only if everything matches does the SDK call `confirm`. The txid returned by `confirm` must equal the checked txid.

Fixed signing address: with `call_contract(..., from_index=i)` / `deploy(code, from_index=i)`, the wallet spends only coins from the address at index `i` and returns change to it.
An identity in contracts (mint authority, holder, delegate) can then sign successive transactions. The SDK also checks that every input, the change address, and the refund address belong to that address.

Any mismatch before step 4 raises `BombyxError` **without calling confirm**. `authorize` works the same way: it checks that the preview matches the request and that the signer is an address of this wallet.
After confirming, `AuthFile.check` checks that the authorization file is that signer's authorization of the order, kind, and fields.

## Example

```python
import bombyx as b

# Node
rpc = b.NodeRpc("http://127.0.0.1:8332", cookie_file="/data/bombyx.redb.cookie")
print(rpc.getinfo()["height"])
for ev in rpc.subscribe("newtip"):        # WebSocket events
    print(ev["height"])

# Wallet (the URL printed at startup includes #token=)
w = b.Wallet.from_url("http://127.0.0.1:8091/#token=…")
r = w.send("dbx1…", 150_000_000, max_fee=100_000)   # 1.5 BOMX; confirms only after the checks pass
print(r.txid)
a = w.authorize(order_id, "receipt", seq=3, cumulative=1_200_000)
print(a.text)

# Client bridge
c = b.BatchClient("http://127.0.0.1:8090", api_key="bx-…")
f = c.upload_file("requests.jsonl")
bt = c.wait_batch(c.create_batch(f["id"], max_price_atoms=500_000_000)["id"])
out, errors = c.results(bt)

oa = b.openai_client("http://127.0.0.1:8090", api_key="bx-…")  # Requires the [openai] extra
```

To avoid creating a batch twice, pass `create_batch(..., idempotency_key="…")`, which sends the `Idempotency-Key` header. The SDK does not generate a key. Reuse the same key when retrying the same logical request. The same key with different parameters returns 409.

## Develop

Clone the [sdk repository](https://github.com/BombyxNetwork/sdk) with submodules. The tests check every encoder byte for byte against the canonical vectors in the `bombyx` submodule.

```bash
git clone --recurse-submodules https://github.com/BombyxNetwork/sdk.git
cd sdk/python
python3 -m unittest discover -s tests
```

## License

Licensed under the Apache License 2.0.
