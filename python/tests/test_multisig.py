import copy
import unittest

import bombyx as b
from bombyx import BombyxError
from bombyx.address import address_of_policy

PK, SIG = 1952, 3309


def rep(x: int, n: int) -> str:
    return bytes([x] * n).hex()


MS = "02020303" + rep(0x91, PK) + rep(0x92, PK) + rep(0x93, PK)
SINGLE = "0103" + rep(0x77, PK)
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
        self.assertEqual(MS_ADDR, "7a2908ad6811ac3845502a2213a23d22fdbf22e6c3e1d021f8ab2d4ccf37cd51")
        full = b.encode_tx(TX)
        self.assertEqual(len(full), 17_951)
        self.assertEqual(b.txid(TX), "a69757e5f4ba4aa176a030d33a55ff1c0b7db5436d3684298ba4536ab9513bd177280244bb2f0d384ec1d7387a5cef2d")
        self.assertEqual(b.wtxid(TX), "f54ea791ae06af4527f2cafb35f1bcb08d6f8688726228f302c0c499b9d04947919363705477a28a347a37dffe9f6ecd")
        self.assertEqual(b.decode_tx(full), TX)
        spent = [{"value": "800000", "lock": {"type": "pay", "address": MS_ADDR}},
                 {"value": "300000", "lock": {"type": "pay", "address": address_of_policy(bytes.fromhex(SINGLE)).hex()}}]
        self.assertEqual(b.sighash(b.chain_id("devnet"), TX, spent, 0).hex(),
                         "f7968e1fb3d479157c17edc76a81ac3b1a167aa3694fbdf440f9c49485a47cfb2d00c78d674379267250423b1cc7733d")

    def test_rejects(self):
        def s(k):
            return {"key_index": k, "signature": rep(0xA1, SIG)}

        cases = {
            "too few": ([s(0)], MS), "too many": ([s(0), s(1), s(2)], MS), "repeat": ([s(1), s(1)], MS),
            "unordered": ([s(2), s(0)], MS), "out of range": ([s(0), s(3)], MS),
            "unsorted keys": ([s(0), s(1)], "02020303" + rep(0x92, PK) + rep(0x91, PK) + rep(0x93, PK)),
            "n = 1": ([s(0)], "02010103" + rep(0x91, PK)),
            "m > n": ([s(0), s(1)], "02030203" + rep(0x91, PK) + rep(0x92, PK)),
        }
        for name, (sigs, pol) in cases.items():
            t = copy.deepcopy(TX)
            t["inputs"][0].update(policy=pol, sigs=sigs)
            with self.subTest(name), self.assertRaises(BombyxError):
                b.encode_tx(t)
        with self.assertRaises(BombyxError):
            b.decode_tx(b.encode_tx(TX)[:17_000])


if __name__ == "__main__":
    unittest.main()
