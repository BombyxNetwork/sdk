# Bombyx SDK

TypeScript and Python libraries for Bombyx: addresses, canonical transaction encoding, order authorizations, contract calls, node RPC, the explorer API, the local wallet and the client bridge.

| Directory | Contents |
| --- | --- |
| [ts](ts/) | `@bombyx/sdk` for Node.js and browsers |
| [python](python/) | `bombyx` for Python 3.10 and later |
| [examples](examples/) | Example applications |

Install from [npm](https://www.npmjs.com/package/@bombyx/sdk) or [PyPI](https://pypi.org/project/bombyx/).

```sh
npm install @bombyx/sdk
pip install bombyx
```

To develop the SDKs, clone with submodules. The tests check both SDKs byte for byte against the canonical vectors in the [bombyx](https://github.com/BombyxNetwork/bombyx) repository.

```sh
git clone --recurse-submodules https://github.com/BombyxNetwork/sdk.git
cd sdk/ts
npm ci && npm test
cd ../python
python -m unittest discover -s tests
```

Read the [SDK guide](https://developers.bombyx.network/sdks) and the [TypeScript](https://developers.bombyx.network/reference/sdk-typescript) and [Python](https://developers.bombyx.network/reference/sdk-python) references.

## License

Licensed under the [Apache License 2.0](LICENSE).
