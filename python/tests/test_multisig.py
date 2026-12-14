import copy
import unittest

import bombyx as b
from bombyx import BombyxError
from bombyx.address import address_of_policy

PK, SIG = 2592, 4627


def rep(x: int, n: int) -> str:
    return bytes([x] * n).hex()


MS = "02020301" + rep(0x91, PK) + rep(0x92, PK) + rep(0x93, PK)
SINGLE = "0101" + rep(0x77, PK)
MS_ADDR = address_of_policy(bytes.fromhex(MS)).hex()
TX = {
    "kind": "transfer",
    "inputs": [
        {"txid": rep(0x21, 48), "index": 0, "policy": MS,
         "sigs": [{"key_index": 0, "signature": rep(0xA1, SIG)}, {"key_index": 2, "signature": rep(0xA2, SIG)}]},
        {"txid": rep(0x22, 48), "index": 1, "policy": SINGLE, "signature": rep(0x88, SIG)},
    ],
    "outputs": [
        {"value": "1000000", "lock": {"type": "pay", "address": rep(0x23, 32)}},
        {"value": "98000", "lock": {"type": "pay", "address": MS_ADDR}},
    ],
}


class Multisig(unittest.TestCase):
    def test_vector(self):
        self.assertEqual(MS_ADDR, "2c769a8d11f27a76813db9a8d5de5a6eccc2091497e842acdf4c7d55ba05409d")
        full = b.encode_tx(TX)
        self.assertEqual(len(full), 24_465)
        self.assertEqual(b.txid(TX), "d165de5d0bbbf8624bf9489524721a3ea613c7ff96345b596e0090189f459dd348ac1df09793ef83e59ea61a307cee2e")
        self.assertEqual(b.wtxid(TX), "c00cbcfbfb66b7deb2e6f7e9d3f850647d4be3db9aef12498737f9075f283bcac8963ea74b87dd8c2101dc1c8ebec17b")
        self.assertEqual(b.decode_tx(full), TX)
        spent = [{"value": "800000", "lock": {"type": "pay", "address": MS_ADDR}},
                 {"value": "300000", "lock": {"type": "pay", "address": address_of_policy(bytes.fromhex(SINGLE)).hex()}}]
        self.assertEqual(b.sighash(b.chain_id("devnet"), TX, spent, 0).hex(),
                         "95d3d6f2c9da3cd839139919dc564d9b093e45d60628c97d2981ea32730c326f01a0db1127caa503aafa83398be85a50")

    def test_rejects(self):
        def s(k):
            return {"key_index": k, "signature": rep(0xA1, SIG)}

        cases = {
            "too few": ([s(0)], MS), "too many": ([s(0), s(1), s(2)], MS), "repeat": ([s(1), s(1)], MS),
            "unordered": ([s(2), s(0)], MS), "out of range": ([s(0), s(3)], MS),
            "unsorted keys": ([s(0), s(1)], "02020301" + rep(0x92, PK) + rep(0x91, PK) + rep(0x93, PK)),
            "n = 1": ([s(0)], "02010101" + rep(0x91, PK)),
            "m > n": ([s(0), s(1)], "02030201" + rep(0x91, PK) + rep(0x92, PK)),
        }
        for name, (sigs, pol) in cases.items():
            t = copy.deepcopy(TX)
            t["inputs"][0].update(policy=pol, sigs=sigs)
            with self.subTest(name), self.assertRaises(BombyxError):
                b.encode_tx(t)
        with self.assertRaises(BombyxError):
            b.decode_tx(b.encode_tx(TX)[:24_000])


if __name__ == "__main__":
    unittest.main()
