import copy
import json
import unittest
from pathlib import Path

import bombyx as b
from bombyx import BombyxError

VEC = Path(__file__).resolve().parents[2] / "bombyx" / "chain" / "vectors"


def load(name):
    f = json.loads((VEC / name).read_text(encoding="utf-8"))
    assert f["format"] == "bombyx-vectors/1"
    return f


TXS = {t["name"]: t["decoded"] for t in load("tx.json")["txs"]}
SIG = load("sighash.json")


def spent_of(name):
    return next(c for c in SIG["cases"] if c["tx"] == name)["spent"]


def prepared(tx, spent):
    return {"tx_hex": b.encode_tx(tx).hex(), "spent_hex": [b.encode_output(o).hex() for o in spent], "txid": b.txid(tx)}


class Base(unittest.TestCase):
    def rejects(self, fn, code=None):
        with self.assertRaises(BombyxError) as cm:
            fn()
        if code:
            self.assertEqual(cm.exception.code, code, str(cm.exception))


class Vectors(Base):
    def test_address(self):
        f = load("address.json")
        for c in f["chain_ids"]:
            self.assertEqual(b.chain_id(c["network"]).hex(), c["chain_id"])
        for c in f["tagged_hash"]:
            self.assertEqual(b.tagged_hash(c["tag"], bytes.fromhex(c["data"])).hex(), c["hash"])
        for c in f["tagged_hash32"]:
            self.assertEqual(b.tagged_hash32(c["tag"], bytes.fromhex(c["data"])).hex(), c["hash"])

        def texts(addr, t):
            for net in b.NETWORKS:
                self.assertEqual(b.address_to_text(net, addr), t[net])
                self.assertEqual(b.address_from_text(t[net]), (net, addr))

        for p in f["policies"]:
            a = b.address_of_policy(bytes.fromhex(p["policy"]))
            self.assertEqual(a.hex(), p["address"])
            texts(a, p["text"])
        for a in f["addresses"]:
            texts(bytes.fromhex(a["address"]), a["text"])
        why = {"bad checksum": "checksum", "mixed case": "case", "unknown prefix": "prefix", "truncated": "checksum",
               "empty": "separator", "bech32 (not m) checksum": "checksum", "text version 1": "version",
               "non-zero padding": "padding", "31-byte payload": "length", "48-byte payload": "length"}
        self.assertEqual(len(f["invalid_text"]), len(why))
        for c in f["invalid_text"]:
            self.rejects(lambda: b.address_from_text(c["text"]), why[c["why"]])
        alice = next(p for p in f["policies"] if p["name"] == "alice")
        self.assertEqual(b.address_from_text(f["uppercase_valid"]), ("dev", bytes.fromhex(alice["address"])))

    def test_tx(self):
        for t in load("tx.json")["txs"]:
            full = b.encode_tx(t["decoded"])
            self.assertEqual(full.hex(), t["hex"], t["name"])
            stripped = b.encode_stripped(t["decoded"])
            self.assertEqual(len(stripped), t["stripped_len"])
            self.assertEqual(full[:t["stripped_len"]], stripped)
            self.assertEqual(b.txid(t["decoded"]), t["txid"])
            self.assertEqual(b.wtxid(t["decoded"]), t["wtxid"])
            self.assertEqual(b.decode_tx(t["hex"]), t["decoded"], t["name"])

    def test_reference_witness_count(self):
        r = TXS["transfer_reference"]
        sig = r["inputs"][1]["sigs"][0]
        for n in (0, 8):
            bad = {**r, "inputs": [r["inputs"][0], {**r["inputs"][1], "sigs": [sig] * n}]}
            self.rejects(lambda: b.encode_tx(bad), "format")
        full = bytearray(b.encode_tx(r))
        full[-3315] = 0
        self.rejects(lambda: b.decode_tx(full.hex()), "format")

    def test_sighash(self):
        chain = b.chain_id(SIG["network"])
        self.assertEqual(chain.hex(), SIG["chain_id"])
        for c in SIG["cases"]:
            self.assertEqual([b.encode_output(o).hex() for o in c["spent"]], c["spent_hex"])
            self.assertEqual([b.decode_output(h) for h in c["spent_hex"]], c["spent"])
            self.assertEqual(b.sighash(chain, TXS[c["tx"]], c["spent"], c["input_index"]).hex(), c["sighash"])

    def test_auth(self):
        f = load("auth.json")
        chain = b.chain_id(f["network"])
        self.assertEqual(chain.hex(), f["chain_id"])
        o = f["order_id"]
        self.assertEqual(b.encode_terms(o["terms"]).hex(), o["terms_hex"])
        self.assertEqual(b.decode_terms(bytes.fromhex(o["terms_hex"])), o["terms"])
        self.assertEqual(b.order_id(o["terms"], o["first_input"]), o["order_id"])
        esc = b.decode(b.LOCK, bytes.fromhex(f["escrow_hex"]))
        self.assertEqual(b.encode(b.LOCK, esc).hex(), f["escrow_hex"])
        self.assertEqual((esc["type"], esc["order_id"], esc["terms"]), ("escrow", o["order_id"], o["terms"]))
        for m in f["messages"]:
            self.assertEqual(b.auth_message(chain, o["order_id"], m["kind"], m["fields"]).hex(), m["message"])
        fl = f["file"]
        af = b.parse_auth_file(fl["text"])
        self.assertEqual(af.format(), fl["text"])
        self.assertEqual(af.order, o["order_id"])
        self.assertEqual(b.encode_auth(af.auth).hex(), fl["auth_hex"])
        self.assertEqual(b.decode_auth(fl["auth_hex"]), af.auth)
        self.assertEqual(b.auth_signer(af.auth), fl["signer"])
        self.assertEqual(b.auth_message(chain, af.order, af.kind, af.fields).hex(), fl["message"])
        self.assertEqual(af.check(chain, fl["signer"], af.order, af.kind, dict(af.fields)).hex(), fl["message"])
        self.rejects(lambda: af.check(chain, "00" * 32, af.order, af.kind, dict(af.fields)), "mismatch")
        self.rejects(lambda: af.check(chain, fl["signer"], af.order, af.kind, {**af.fields, "seq": "999"}), "mismatch")
        lines = fl["text"].rstrip("\n").split("\n")
        shuffled = "\n".join([lines[0]] + lines[1:][::-1]) + "\n"
        self.assertEqual(b.parse_auth_file(shuffled).format(), fl["text"])
        self.rejects(lambda: b.parse_auth_file(fl["text"] + lines[1] + "\n"), "format")
        self.rejects(lambda: b.parse_auth_file("\n".join(x for x in lines if not x.startswith("seq ")) + "\n"), "format")
        self.rejects(lambda: b.parse_auth_file(fl["text"].replace("kind receipt\n", "kind receipt\nprice 1\n")), "format")
        self.rejects(lambda: b.auth_message(chain, o["order_id"], "ruling", {"seq": "1", "for_provider": "2", "penalty": "0"}),
                     "format")

    def test_idl(self):
        f = load("idl.json")
        idl = b.parse_idl(f["idl"])
        for c in f["types"]:
            text = f["idl"].replace('"type":"bytes(32)"', '"type":"' + c["type"] + '"')
            if c["valid"]:
                b.parse_idl(text)
            else:
                self.rejects(lambda: b.parse_idl(text), "idl")
        for c in f["encode"]:
            self.assertEqual(b.encode_instruction(idl, c["instruction"], c["args"]).hex(), c["data"])
        why = {"missing argument": "argument", "unknown argument": "argument", "sign": "decimal", "leading zero": "decimal",
               "empty": "decimal", "not decimal": "decimal", "u64 overflow": "range", "u8 overflow": "range",
               "bytes without hex:/text: prefix": "format", "bytes(32) too long": "size", "unknown instruction": "instruction"}
        for c in f["invalid"]:
            self.rejects(lambda: b.encode_instruction(idl, c["instruction"], c["args"]), why[c["why"]])
        for c in f["events"]:
            self.assertEqual(b.decode_event(idl, bytes.fromhex(c["log"])), c["event"])
        for c in f["accounts"]:
            self.assertEqual(b.decode_account(idl, bytes.fromhex(c["data"])), c["account"])
        self.assertEqual(b.loader_id(), f["ids"]["loader"])
        for p in f["ids"]["program_meta"]:
            self.assertEqual(b.program_meta_id(p["program"]), p["id"])
        for c in f["deposits"]["account"]:
            self.assertEqual(b.min_balance(c["data_len"]), int(c["atoms"]))
        for c in f["deposits"]["deploy"]:
            self.assertEqual(b.deploy_deposit(c["code_len"]), int(c["atoms"]))
        for n in (-1, 1.5, True, "1"):
            with self.subTest(n=n), self.assertRaises(b.BombyxError):
                b.min_balance(n)
        for p in f["ids"]["program_id"]:
            self.assertEqual(b.program_id(p["txid"], p["index"]), p["id"])
        for p in f["ids"]["pda"]:
            seeds = [bytes.fromhex(s) for s in p["seeds"]]
            self.assertEqual(b.decode_seeds(bytes.fromhex(p["seeds_hex"])), seeds)
            self.assertEqual(b.encode_seeds(seeds).hex(), p["seeds_hex"])
            self.assertEqual(b.pda(p["program"], seeds), p["id"])
        ix = next(c for c in f["encode"] if c["instruction"] == "transfer")
        self.assertEqual(b.encode_instruction(idl, "transfer", {"amount": int(ix["args"]["amount"])}).hex(), ix["data"])
        self.rejects(lambda: b.parse_idl(f["idl"].replace('"bombyx_idl":2', '"bombyx_idl":3')), "idl")
        self.rejects(lambda: b.parse_idl(f["idl"].replace('"bombyx_idl":2', '"bombyx_idl":1')), "idl")
        self.rejects(lambda: b.parse_idl(f["idl"].replace('"tag":77', '"tag":256')), "idl")
        v1 = json.loads(f["idl"])
        v1["bombyx_idl"] = 1
        del v1["accounts"]
        self.assertEqual(b.parse_idl(json.dumps(v1)).accounts, [])


class Strict(Base):
    def test_tx_decoding(self):
        t = next(x for x in load("tx.json")["txs"] if x["name"] == "transfer")
        raw = bytes.fromhex(t["hex"])
        self.rejects(lambda: b.decode_tx(raw + b"\0"), "decode")
        self.rejects(lambda: b.decode_tx(raw[:-1]), "decode")
        self.rejects(lambda: b.decode_tx(b"\x02" + raw[1:]), "decode")
        self.rejects(lambda: b.decode_tx(raw[:1] + b"\x09" + raw[2:]), "decode")
        bad = copy.deepcopy(t["decoded"])
        bad["outputs"][0]["value"] = "100000000000000001"
        self.rejects(lambda: b.encode_tx(bad), "range")
        bad["outputs"][0]["value"] = "01"
        self.rejects(lambda: b.encode_tx(bad), "decimal")
        extra = copy.deepcopy(t["decoded"])
        extra["outputs"][0]["lock"]["extra"] = 1
        self.rejects(lambda: b.encode_tx(extra), "format")

    def test_output_decoding(self):
        o = b.encode_output({"value": "1", "lock": {"type": "bond", "provider": "11" * 32, "order": None}})
        self.rejects(lambda: b.decode(b.OUTPUT, o[:-1] + b"\x02"), "decode")
        self.rejects(lambda: b.decode_output(b"\xff" * 7 + b"\x7f" + o[8:]), "range")
        self.rejects(lambda: b.decode_output(o[:-1]), "decode")

    def test_code_length_prefix(self):
        t = TXS["deploy"]
        raw = b.encode_tx(t)
        at = 1 + 1 + 2 + len(t["funding"]) * 50
        self.assertEqual(int.from_bytes(raw[at:at + 4], "little"), len(t["code"]) // 2)
        self.rejects(lambda: b.decode_tx(raw[:at] + (512 * 1024 + 1).to_bytes(4, "little") + raw[at + 4:]), "size")

    def test_network_of(self):
        names = ["bombyx-devnet", "bombyx-devnet-pouw", "bombyx-testnet", "bombyx-testnet-2", "bombyx-mainnet"]
        self.assertEqual([b.network_of(n) for n in names], ["dev", "dev", "test", "test", "main"])
        for bad in ["bombyx-mainnet-x", "bombyx-devnetx", "bombyx", ""]:
            self.rejects(lambda: b.network_of(bad), "network")

    def test_address_seeds_events(self):
        a = bytes([7]) * 32
        self.assertEqual(b.parse_address(b.address_to_text("dev", a), "dev"), a)
        self.rejects(lambda: b.parse_address(b.address_to_text("main", a), "dev"), "prefix")
        self.assertEqual(b.parse_address(a.hex(), "main"), a)
        self.rejects(lambda: b.decode_seeds(bytes([1, 2, 0xAA, 0xBB, 0xCC])), "decode")
        self.rejects(lambda: b.decode_seeds(bytes([2, 1, 0xAA])), "decode")
        self.rejects(lambda: b.decode_seeds(bytes([17])), "size")
        self.rejects(lambda: b.decode_seeds(bytes([1, 33]) + bytes(33)), "size")
        self.assertEqual([len(b.address_to_text(n, a)) for n in ("main", "dev")], [62, 63])
        self.rejects(lambda: b.parse_address("07" * 48, "dev"), "length")
        self.rejects(lambda: b.address_to_text("dev", bytes(48)), "length")
        i32 = bytes(range(32))
        self.assertRegex(b.pda("11" * 32, [b"mint", i32]), r"^[0-9a-f]{64}$")
        self.rejects(lambda: b.pda("11" * 32, [bytes(33)]), "size")
        self.rejects(lambda: b.pda("11" * 48, [i32]), "format")
        idl = b.parse_idl(json.dumps({"bombyx_idl": 1, "name": "t", "version": "1", "instructions": [], "errors": [],
                                      "events": [{"name": "flag", "topic": b"flag\0\0\0\0".hex(),
                                                  "fields": [{"name": "on", "type": "bool"}]}]}))
        log = lambda x: b"EVT" + b"flag\0\0\0\0" + bytes([x])  # noqa: E731
        self.assertEqual(b.decode_event(idl, log(1)), {"name": "flag", "fields": [["on", "true"]]})
        self.assertIsNone(b.decode_event(idl, log(2)))
        self.assertIsNone(b.decode_event(idl, log(1)[:11]))


class Verify(Base):
    def setUp(self):
        self.spent = spent_of("call")
        self.owner = self.spent[0]["lock"]["address"]
        self.to = "22" * 32
        self.tx = {"kind": "transfer", "inputs": TXS["call"]["funding"], "outputs": [
            {"value": "1500000000", "lock": {"type": "pay", "address": self.to}},
            {"value": "3499990000", "lock": {"type": "pay", "address": self.owner}}]}

    def test_payment(self):
        p = prepared(self.tx, self.spent)
        c = b.check_payment(p, self.to, 1_500_000_000, max_fee=10_000)
        self.assertEqual((c.paid, c.change, c.fee, c.inputs_total, c.change_address),
                         (1_500_000_000, 3_499_990_000, 10_000, 5_000_000_000, self.owner))
        self.rejects(lambda: b.check_payment(p, self.to, 1_500_000_001), "mismatch")
        self.rejects(lambda: b.check_payment(p, self.to, 1_500_000_000, max_fee=9_999), "fee")
        self.rejects(lambda: b.check_payment({**p, "txid": "00" * 48}, self.to, 1_500_000_000), "mismatch")
        self.rejects(lambda: b.check_payment({**p, "spent_hex": []}, self.to, 1_500_000_000), "mismatch")
        timed = [{"value": "5000000000", "lock": {"type": "timed", "address": self.owner, "unlock": "7"}}]
        self.assertEqual(b.check_payment(prepared(self.tx, timed), self.to, 1_500_000_000).inputs_total, 5_000_000_000)
        timed[0]["lock"]["address"] = "33" * 32
        self.rejects(lambda: b.check_payment(prepared(self.tx, timed), self.to, 1_500_000_000), "mismatch")
        foreign = [{"value": "5000000000", "lock": {"type": "pay", "address": "33" * 32}}]
        self.rejects(lambda: b.check_payment(prepared(self.tx, foreign), self.to, 1_500_000_000), "mismatch")
        two = copy.deepcopy(self.tx)
        two["outputs"].append({"value": "1", "lock": {"type": "pay", "address": "44" * 32}})
        self.rejects(lambda: b.check_payment(prepared(two, self.spent), self.to, 1_500_000_000), "mismatch")
        over = copy.deepcopy(self.tx)
        over["outputs"][1]["value"] = "3500000001"
        self.rejects(lambda: b.check_payment(prepared(over, self.spent), self.to, 1_500_000_000), "mismatch")
        bond = copy.deepcopy(self.tx)
        bond["outputs"][1]["lock"] = {"type": "bond", "provider": self.owner, "order": None}
        self.rejects(lambda: b.check_payment(prepared(bond, self.spent), self.to, 1_500_000_000), "mismatch")
        self.rejects(lambda: b.check_payment(prepared(TXS["call"], self.spent), self.to, 0), "mismatch")

    def test_call_and_deploy(self):
        call = TXS["call"]
        c = call["call"]
        dep = {"account": c["deposit"]["account"], "amount": int(c["deposit"]["amount"])} if c["deposit"] else None
        kw = dict(program=c["program"], accounts=c["accounts"], data=c["data"], deposit=dep, gas_limit=int(c["gas_limit"]))
        p = prepared(call, self.spent)
        r = b.check_call(p, **kw)
        outs = sum(int(o["value"]) for o in call["outputs"])
        self.assertEqual(r.fee + r.locked + outs, r.inputs_total)
        self.assertEqual(r.locked, dep["amount"] if dep else 0)
        self.rejects(lambda: b.check_call(p, **{**kw, "data": c["data"] + "00"}), "mismatch")
        self.rejects(lambda: b.check_call(p, **{**kw, "gas_limit": 1}), "mismatch")
        self.rejects(lambda: b.check_call(p, **{**kw, "deposit": None if dep else {"account": 0, "amount": 1}}), "mismatch")
        flipped = [{"id": a["id"], "writable": not a["writable"]} for a in c["accounts"]]
        self.rejects(lambda: b.check_call(p, **{**kw, "accounts": flipped}), "mismatch")

        d = TXS["deploy"]
        pd = prepared(d, spent_of("deploy"))
        r = b.check_deploy(pd, d["code"])
        self.assertEqual(r.locked, b.deploy_deposit(len(d["code"]) // 2))
        self.assertEqual(r.fee, 5_000_000_000 - 4_000_000_000 - r.locked)
        self.rejects(lambda: b.check_deploy(pd, d["code"] + "00"), "mismatch")
        self.rejects(lambda: b.check_deploy(pd, d["code"], max_fee=r.fee - 1), "fee")


if __name__ == "__main__":
    unittest.main()


class SystemPrograms(unittest.TestCase):
    def test_ids_match_the_chain(self):
        self.assertEqual(b.SYSTEM_PROGRAMS["brc1"], "219e270215571df4e34537b6ac6dbe878d0089864d55dc039de92e6790c89a1b")
        self.assertEqual(b.SYSTEM_PROGRAMS["airdrop"], "67eb3bd7f4df4c895801b80e972a850ec65c657372bb7092dffc14bfba77c8c1")
        self.assertEqual(b.salted_program_id("45" * 32, "46" * 32, b"\x00asm\x01\x00\x00\x00"),
                         "7c843ac7873b56fede9eecb3edccf8dc7b5cef2f37ec83a009ececde184cc128")
