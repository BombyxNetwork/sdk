<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/logo-dark.svg">
  <img src="assets/readme/logo-light.svg" width="96" height="96" alt="Bombyx logo">
</picture>

<h1>Bombyx SDK</h1>

**TypeScript and Python libraries for Bombyx apps, wallets and AI services.**

[![npm](https://img.shields.io/npm/v/@bombyx/sdk.svg?label=npm&color=cb3837)](https://www.npmjs.com/package/@bombyx/sdk) [![PyPI](https://img.shields.io/pypi/v/bombyx.svg?label=pypi&color=3776ab)](https://pypi.org/project/bombyx/) [![crates.io](https://img.shields.io/crates/v/bombyx.svg?label=crates.io)](https://crates.io/crates/bombyx) [![TypeScript: types included](https://img.shields.io/badge/types-included-3178c6.svg)](https://developers.bombyx.network/reference/sdk-typescript) [![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-3776ab.svg)](python/pyproject.toml) [![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

[**SDK guide**](https://developers.bombyx.network/sdks) · [TypeScript reference](https://developers.bombyx.network/reference/sdk-typescript) · [Python reference](https://developers.bombyx.network/reference/sdk-python) · [Examples](examples/)

</div>

## Why the SDK

<table>
<tr><td width="50%" valign="top"><b>Byte for byte with the chain</b><br>Addresses, transaction encoding, txids and authorizations are checked against the canonical vectors in <a href="https://github.com/BombyxNetwork/bombyx">bombyx</a>.</td><td width="50%" valign="top"><b>The wallet signs, the SDK checks</b><br>Every payment, contract call and deployment is decoded and recomputed before the SDK confirms it.</td></tr>
<tr><td width="50%" valign="top"><b>Integer amounts only</b><br>Amounts are <code>bigint</code> or <code>int</code> atoms, never floating point.</td><td width="50%" valign="top"><b>Small footprint</b><br>The Python package uses only the standard library; the TypeScript package ships ES modules with type declarations.</td></tr>
</table>

## Install

```sh
npm install @bombyx/sdk
pip install bombyx
```

## Quick start

<table>
<tr><th width="50%">TypeScript</th><th width="50%">Python</th></tr>
<tr><td valign="top">

```ts
import { NodeRpc, Wallet } from "@bombyx/sdk";

const rpc = new NodeRpc({ url, user, password });
const { height } = await rpc.getInfo();

const wallet = new Wallet({ url, token });
const { txid } = await wallet.send(
  { to: "dbx1…", amount: 150_000_000n },
  { maxFee: 100_000n },
);
```

</td><td valign="top">

```python
import bombyx as b

rpc = b.NodeRpc(url, cookie_file=cookie)
height = rpc.getinfo()["height"]

wallet = b.Wallet.from_url(wallet_url)
r = wallet.send(
    "dbx1…", 150_000_000,
    max_fee=100_000,
)
```

</td></tr>
</table>

## Modules

| Module | Contents |
| --- | --- |
| `address` `tx` `auth` `contract` `verify` | Addresses, transaction encoding, order authorizations, contract IDL, intent checks |
| `rpc` | Node JSON-RPC, batches and WebSocket subscriptions |
| `explorer` | Read-only explorer API |
| `wallet` | Local wallet served by `bombyxd wallet serve` |
| `client` | OpenAI Batch compatible client bridge |

| Directory | Package |
| --- | --- |
| [ts](ts/) | `@bombyx/sdk` for Node.js and browsers |
| [python](python/) | `bombyx` for Python 3.10 and later |
| [examples](examples/) | Example applications |

## Develop

```sh
git clone --recurse-submodules https://github.com/BombyxNetwork/sdk.git
cd sdk/ts && npm ci && npm test
cd ../python && python -m unittest discover -s tests
```

## License

Licensed under the [Apache License 2.0](LICENSE).
