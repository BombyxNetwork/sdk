import base64
import copy
import hashlib
import json
import os
import tempfile
import threading
import unittest
from unittest import mock
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import bombyx as b
from bombyx import ApiError, BombyxError, RpcError, WsClosed
from bombyx.rpc import MAX_FRAME, ws_frame
from test_core import TXS, load, prepared, spent_of


class Server:

    def __init__(self, app=None, ws=None):
        self.log, self.app, self.ws = [], app, ws
        srv = self

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def _go(self, method):
                if self.headers.get("Upgrade", "").lower() == "websocket":
                    srv.log.append(("WS", self.path, dict(self.headers), None))
                    key = self.headers["Sec-WebSocket-Key"]
                    acc = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
                    self.wfile.write(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                                     b"Sec-WebSocket-Accept: " + acc + b"\r\n\r\n")
                    self.wfile.flush()
                    srv.ws(self)
                    self.close_connection = True
                    return
                n = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(n) if n else b""
                srv.log.append((method, self.path, dict(self.headers), body))
                status, out, ctype = srv.app(self, method, self.path, body)
                data = out if isinstance(out, bytes) else json.dumps(out).encode()
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                self._go("GET")

            def do_POST(self):
                self._go("POST")

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, args=(0.02,), daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()

    def paths(self):
        return [(m, p) for m, p, _, _ in self.log]


def j(obj, status=200):
    return status, obj, "application/json"


def srv_read(rf):
    b0, b1 = rf.read(2)
    n = b1 & 0x7F
    if n == 126:
        n = int.from_bytes(rf.read(2), "big")
    elif n == 127:
        n = int.from_bytes(rf.read(8), "big")
    key = rf.read(4) if b1 & 0x80 else None
    p = rf.read(n)
    if key:
        p = bytes(x ^ key[i % 4] for i, x in enumerate(p))
    return b0 & 0x0F, p, key is not None


def srv_send(h, op, payload):
    h.wfile.write(ws_frame(op, payload))
    h.wfile.flush()


class Rpc(unittest.TestCase):
    def setUp(self):
        self.s = Server(self.app)
        self.addCleanup(self.s.close)
        self.rpc = b.NodeRpc(self.s.url, user="u", password="p")

    def app(self, h, method, path, body):
        req = json.loads(body)

        def one(r):
            if r["method"] == "boom":
                return {"jsonrpc": "2.0", "id": r["id"], "error": {"code": -32001, "message": "rejected", "data": "fee too low"}}
            if r["method"] == "sendrawtx":
                return {"jsonrpc": "2.0", "id": r["id"], "result": self.sendraw_result}
            return {"jsonrpc": "2.0", "id": r["id"], "result": {"echo": r.get("params")}}

        if isinstance(req, list):
            return j([one(r) for r in reversed(req)])
        return j(one(req))

    def test_envelope_auth_and_params(self):
        r = self.rpc.getaddresstxs("aa" * 32, limit=10)
        self.assertEqual(r, {"echo": {"address": "aa" * 32, "limit": 10}})
        m, p, hd, body = self.s.log[-1]
        self.assertEqual((m, p, hd["Content-Type"]), ("POST", "/", "application/json"))
        self.assertEqual(hd["Authorization"], "Basic " + base64.b64encode(b"u:p").decode())
        req = json.loads(body)
        self.assertEqual((req["jsonrpc"], req["method"], type(req["id"])), ("2.0", "getaddresstxs", int))
        id32 = "aa" * 32
        self.assertEqual(self.rpc.getmultipleaccounts([id32]), {"echo": {"ids": [id32]}})
        self.assertEqual(
            self.rpc.getprogramaccounts(id32, prefix_hex="50", data_size=64, limit=25),
            {"echo": {"program": id32, "prefix_hex": "50", "data_size": 64, "limit": 25}},
        )
        self.assertEqual(
            self.rpc.getlogs(id32, from_height=1, to_height=20, topic="swap", limit=50),
            {"echo": {"program": id32, "from_height": 1, "to_height": 20, "topic": "swap", "limit": 50}},
        )
        self.assertEqual(self.rpc.getrecentpriorityfees(), {"echo": {}})
        self.assertEqual(self.rpc.getrecentpriorityfees([id32]), {"echo": {"accounts": [id32]}})
        self.rpc.getinfo()
        self.assertNotIn("params", json.loads(self.s.log[-1][3]))
        self.assertEqual(self.rpc.validateaddress("x"), {"echo": {"str": "x"}})
        self.assertEqual(self.rpc.getutxos("x"), {"echo": {"address": "x"}})
        self.assertEqual(self.rpc.getutxos("x", timed=True), {"echo": {"address": "x", "timed": True}})
        self.assertEqual(self.rpc.simulatecall("p", [], "", 5, deposit={"account": 0, "amount": 7})["echo"]["deposit"],
                         {"account": 0, "amount": "7"})

    def test_error_and_batch(self):
        with self.assertRaises(RpcError) as cm:
            self.rpc.call("boom")
        self.assertEqual((cm.exception.code, cm.exception.message, cm.exception.data), (-32001, "rejected", "fee too low"))
        out = self.rpc.batch([("getinfo", None), ("boom", []), ("gettx", {"txid": "t"})])
        self.assertEqual(out[0], {"echo": None})
        self.assertIsInstance(out[1], RpcError)
        self.assertEqual(out[2], {"echo": {"txid": "t"}})
        self.assertEqual(len(json.loads(self.s.log[-1][3])), 3)
        self.assertRaises(ValueError, self.rpc.batch, [("getinfo", None)] * 51)
        self.assertRaises(ValueError, self.rpc.batch, [])

    def test_sendrawtx_checks_txid(self):
        t = TXS["transfer"]
        self.sendraw_result = b.txid(t)
        self.assertEqual(self.rpc.sendrawtx(b.encode_tx(t).hex()), b.txid(t))
        self.sendraw_result = "00" * 48
        with self.assertRaises(BombyxError):
            self.rpc.sendrawtx(b.encode_tx(t).hex())

    def test_cookie_and_401(self):
        with tempfile.TemporaryDirectory() as d:
            f = os.path.join(d, "x.cookie")
            with open(f, "w") as fh:
                fh.write("__cookie__:" + "ab" * 32 + "\n")
            self.assertEqual(b.read_cookie(f), ("__cookie__", "ab" * 32))
            r = b.NodeRpc(self.s.url, cookie_file=f)
            r.getinfo()
            self.assertEqual(self.s.log[-1][2]["Authorization"], "Basic " + base64.b64encode(f"__cookie__:{'ab' * 32}".encode()).decode())
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"XDG_CACHE_HOME": d}):
            self.assertEqual(b.local_node_cookie(), os.path.join(d, "bombyx", "reel", "rpc-18545.cookie"))
            port = int(self.s.url.rstrip("/").rsplit(":", 1)[1])
            with self.assertRaisesRegex(FileNotFoundError, "reel node"):
                b.local_node(port)
            os.makedirs(os.path.join(d, "bombyx", "reel"))
            with open(b.local_node_cookie(port), "w") as fh:
                fh.write("__cookie__:" + "cd" * 32 + "\n")
            b.local_node(port).getinfo()
            self.assertEqual(self.s.log[-1][2]["Authorization"], "Basic " + base64.b64encode(f"__cookie__:{'cd' * 32}".encode()).decode())
        with mock.patch.dict(os.environ, {"XDG_CACHE_HOME": "relative/dir"}):
            self.assertFalse(b.local_node_cookie().startswith("relative"))
        s = Server(lambda *a: (401, b"", "text/plain"))
        self.addCleanup(s.close)
        with self.assertRaises(ApiError) as cm:
            b.NodeRpc(s.url, user="u", password="bad").getinfo()
        self.assertEqual(cm.exception.status, 401)


class RpcUrl(unittest.TestCase):
    def test_https_and_default_ports(self):
        r = b.NodeRpc("https://rpc.example.org")
        self.assertEqual((r.tls, r.host, r.port), (True, "rpc.example.org", 443))
        r = b.NodeRpc("http://127.0.0.1")
        self.assertEqual((r.tls, r.port), (False, 80))
        self.assertEqual(b.NodeRpc("https://h:8443/").port, 8443)
        with self.assertRaises(ValueError):
            b.NodeRpc("ws://h:1")


class WebSocket(unittest.TestCase):
    def serve(self, ws):
        self.done = threading.Event()

        def run(h):
            try:
                ws(h)
            finally:
                self.done.set()

        s = Server(ws=run)
        self.addCleanup(s.close)
        return s

    def test_subscribe_ping_push_close(self):
        seen = {}

        def ws(h):
            op, p, masked = srv_read(h.rfile)
            req = json.loads(p)
            seen["sub"] = (op, masked, req["method"], req["params"])
            srv_send(h, 0x9, b"hi")
            srv_send(h, 0x1, json.dumps({"jsonrpc": "2.0", "id": req["id"], "result": "1"}).encode())
            seen["pong"] = srv_read(h.rfile)
            push = json.dumps({"jsonrpc": "2.0", "method": "subscription",
                               "params": {"subscription": "1", "result": {"id": "ab" * 48, "height": 7, "disconnected": 0}}}).encode()
            h.wfile.write(bytes([0x01, 10]) + push[:10])
            h.wfile.write(ws_frame(0x0, push[10:]))
            h.wfile.flush()
            srv_send(h, 0x8, (1001).to_bytes(2, "big") + b"bye")
            seen["close"] = srv_read(h.rfile)

        s = self.serve(ws)
        rpc = b.NodeRpc(s.url, user="u", password="p")
        sub = rpc.subscribe("addr:" + "cd" * 32, timeout=5)
        self.assertEqual(sub.id, "1")
        self.assertEqual(list(sub), [{"id": "ab" * 48, "height": 7, "disconnected": 0}])
        self.assertTrue(self.done.wait(5))
        self.assertEqual(seen["sub"], (0x1, True, "subscribe", {"topic": "addr:" + "cd" * 32}))
        self.assertEqual(seen["pong"], (0xA, b"hi", True))
        self.assertEqual(s.log[0][2]["Authorization"], "Basic " + base64.b64encode(b"u:p").decode())
        self.assertEqual(seen["close"][0], 0x8)
        self.assertEqual(int.from_bytes(seen["close"][1][:2], "big"), 1001)
        sub.close()

    def oversized_or_bad(self, frame_head, code):
        seen = {}

        def ws(h):
            srv_read(h.rfile)
            h.wfile.write(frame_head)
            h.wfile.flush()
            seen["close"] = srv_read(h.rfile)

        s = self.serve(ws)
        sock = b.NodeRpc(s.url).websocket(timeout=5)
        with self.assertRaises(WsClosed) as cm:
            sock.call("getinfo")
        self.assertEqual(cm.exception.code, code)
        self.assertTrue(self.done.wait(5))
        self.assertEqual(int.from_bytes(seen["close"][1][:2], "big"), code)
        self.assertTrue(seen["close"][2])

    def test_rejects_oversized_frame(self):
        self.oversized_or_bad(bytes([0x81, 127]) + (MAX_FRAME + 1).to_bytes(8, "big"), 1009)

    def test_rejects_masked_server_frame(self):
        self.oversized_or_bad(ws_frame(0x1, b"{}", b"\1\2\3\4"), 1002)

    def test_rejects_binary(self):
        self.oversized_or_bad(ws_frame(0x2, b"{}"), 1003)

    def test_client_masking(self):
        f = ws_frame(0x1, b"hello", b"\x01\x02\x03\x04")
        self.assertEqual(f[:2], bytes([0x81, 0x85]))
        self.assertEqual(f[2:6], b"\x01\x02\x03\x04")
        self.assertEqual(bytes(x ^ f[2 + i % 4] for i, x in enumerate(f[6:])), b"hello")
        self.assertEqual(ws_frame(0x1, bytes(70000))[1], 127)
        self.assertEqual(ws_frame(0x1, bytes(300))[1:4], bytes([126]) + (300).to_bytes(2, "big"))


class FormatBomx(unittest.TestCase):
    def test_values(self):
        f = b.format_bomx
        self.assertEqual([f(0), f(1), f(10 ** 8), f(123456789), f(150_000_000), f(10 ** 9)],
                         ["0", "0.00000001", "1", "1.23456789", "1.5", "10"])
        self.assertEqual(f(b.MAX_AMOUNT), "1000000000")
        self.assertEqual([f(0, True), f(150_000_000, True), f(1, True)], ["0.00000000", "1.50000000", "0.00000001"])
        for bad in (-1, b.MAX_AMOUNT + 1, 1.5, "1", True):
            self.assertRaises(BombyxError, f, bad)


def amt(a):
    return {"atoms": str(a), "bomx": b.format_bomx(a, True)}


class MockWallet:
    def __init__(self, test):
        self.prepare = {}
        self.confirm = None
        self.network = "bombyx-devnet"
        self.addresses = []
        self.s = Server(self.app)
        test.addCleanup(self.s.close)
        self.w = b.Wallet(self.s.url, "tok")

    def app(self, h, method, path, body):
        if path == "/api/status":
            return j({"network": self.network, "locked": False})
        if path == "/api/addresses":
            return j({"addresses": self.addresses})
        if path.endswith("/prepare"):
            return j(self.prepare)
        if path.endswith("/confirm"):
            return j(self.confirm)
        return j({"error": "not found"}, 404)

    def confirmed(self):
        return any(p.endswith("/confirm") for _, p in self.s.paths())

    def body(self, suffix):
        return json.loads(next(bd for _, p, _, bd in self.s.log if p.endswith(suffix)))


class WalletFlow(unittest.TestCase):
    def setUp(self):
        self.spent = spent_of("call")
        self.owner = self.spent[0]["lock"]["address"]
        self.to = "22" * 32
        self.tx = {"kind": "transfer", "inputs": TXS["call"]["funding"], "outputs": [
            {"value": "1500000000", "lock": {"type": "pay", "address": self.to}},
            {"value": "3499990000", "lock": {"type": "pay", "address": self.owner}}]}
        self.m = MockWallet(self)

    def honest(self, tx=None):
        tx = tx or self.tx
        p = prepared(tx, self.spent)
        txt = lambda h: b.address_to_text("dev", bytes.fromhex(h))  # noqa: E731
        return {"id": "p1", **p, "to": txt(self.to), "amount": amt(1_500_000_000), "fee": amt(10_000),
                "change": amt(3_499_990_000), "change_address": txt(self.owner), "inputs_total": amt(5_000_000_000)}

    def test_honest_send(self):
        self.m.prepare = self.honest()
        self.m.confirm = {"txid": self.m.prepare["txid"]}
        r = self.m.w.send(self.to, 1_500_000_000, max_fee=10_000)
        self.assertEqual(r.txid, b.txid(self.tx))
        self.assertEqual((r.checked.paid, r.checked.fee), (1_500_000_000, 10_000))
        sent = self.m.body("/send/prepare")
        self.assertEqual(sent, {"to": b.address_to_text("dev", bytes.fromhex(self.to)), "amount": "15"})
        self.assertEqual(self.m.s.log[0][2]["Authorization"], "Bearer tok")
        self.assertEqual(self.m.body("/send/confirm"), {"id": "p1"})

    def refuses(self, prep, confirm_txid=None, confirm_called=False, **kw):
        self.m.prepare = prep
        self.m.confirm = {"txid": confirm_txid or prep["txid"]}
        with self.assertRaises(BombyxError):
            self.m.w.send(self.to, 1_500_000_000, **kw)
        self.assertEqual(self.m.confirmed(), confirm_called)

    def test_refuses_wrong_amount(self):
        t = copy.deepcopy(self.tx)
        t["outputs"][0]["value"], t["outputs"][1]["value"] = "1500000001", "3499989999"
        self.refuses(self.honest(t))

    def test_refuses_wrong_recipient(self):
        t = copy.deepcopy(self.tx)
        t["outputs"][0]["lock"]["address"] = "33" * 32
        self.refuses(self.honest(t))

    def test_refuses_displayed_fee_change_or_to(self):
        for k, v in (("fee", amt(10_001)), ("change", amt(3_499_989_999)), ("amount", amt(1_500_000_001)),
                     ("fee", {"atoms": "10000", "bomx": "0.0001"}), ("to", b.address_to_text("dev", bytes(32))),
                     ("change_address", b.address_to_text("dev", bytes(32))), ("inputs_total", amt(1))):
            with self.subTest(k=k):
                self.m.s.log.clear()
                self.refuses({**self.honest(), k: v})

    def test_refuses_txid_and_fee_limit(self):
        self.refuses({**self.honest(), "txid": "00" * 48})
        self.m.s.log.clear()
        self.refuses(self.honest(), max_fee=9_999)
        self.m.s.log.clear()
        self.refuses(self.honest(), fee_atoms=5)

    def test_rejects_confirm_with_other_txid(self):
        self.refuses(self.honest(), confirm_txid="11" * 48, confirm_called=True)

    def test_approve_callback(self):
        self.refuses(self.honest(), approve=lambda p, c: False)

    def test_call_and_deploy(self):
        call = TXS["call"]
        c = call["call"]
        dep = {"account": c["deposit"]["account"], "amount": int(c["deposit"]["amount"])} if c["deposit"] else None
        p = prepared(call, self.spent)
        ck = b.check_call(p, c["program"], c["accounts"], c["data"], dep)
        ca = b.address_to_text("dev", bytes.fromhex(ck.change_address)) if ck.change_address else None
        shown = {"id": "c1", **p, "kind": "call", "fee": amt(ck.fee), "locked": amt(ck.locked), "change": amt(ck.change),
                 "change_address": ca, "inputs_total": amt(ck.inputs_total), "program": c["program"],
                 "accounts": c["accounts"], "data_hex": c["data"],
                 "deposit": ({"account": dep["account"], "amount": amt(dep["amount"])} if dep else None),
                 "gas_limit": int(c["gas_limit"]),
                 "gas_price": int(c["gas_price"])}
        self.m.prepare, self.m.confirm = shown, {"txid": p["txid"]}
        r = self.m.w.call_contract(c["program"], c["accounts"], c["data"], deposit=dep)
        self.assertEqual(r.txid, p["txid"])
        if dep:
            self.assertEqual(self.m.body("/call/prepare")["deposit"], {"account": dep["account"], "amount": str(dep["amount"])})
        self.m.s.log.clear()
        self.assertEqual(self.m.w.call_contract(c["program"], c["accounts"], c["data"], deposit=dep, fee_atoms=ck.fee).txid, p["txid"])
        self.assertEqual(self.m.body("/call/prepare")["fee_atoms"], str(ck.fee))
        self.m.s.log.clear()
        self.assertRaises(BombyxError, self.m.w.call_contract, c["program"], c["accounts"], c["data"], deposit=dep, fee_atoms=ck.fee + 1)
        self.assertFalse(self.m.confirmed())
        tamper = [("locked", amt(ck.locked + 1)), ("data_hex", c["data"] + "00"), ("gas_limit", 1), ("accounts", [])]
        if dep:
            tamper.append(("deposit", {"account": dep["account"], "amount": amt(dep["amount"] + 1)}))
        for k, v in tamper:
            with self.subTest(k=k):
                self.m.s.log.clear()
                self.m.prepare = {**shown, k: v}
                self.assertRaises(BombyxError, self.m.w.call_contract, c["program"], c["accounts"], c["data"], deposit=dep)
                self.assertFalse(self.m.confirmed())

        d = TXS["deploy"]
        pd = prepared(d, spent_of("deploy"))
        kd = b.check_deploy(pd, d["code"])
        da = b.address_to_text("dev", bytes.fromhex(kd.change_address)) if kd.change_address else None
        shown = {"id": "d1", **pd, "kind": "deploy", "fee": amt(kd.fee), "locked": amt(kd.locked), "change": amt(kd.change),
                 "change_address": da, "inputs_total": amt(kd.inputs_total), "program_id": b.program_id(pd["txid"], 0),
                 "code_bytes": len(d["code"]) // 2}
        self.m.s.log.clear()
        self.m.prepare, self.m.confirm = shown, {"txid": pd["txid"]}
        self.assertEqual(self.m.w.deploy(d["code"]).txid, pd["txid"])
        self.m.s.log.clear()
        self.assertEqual(self.m.w.deploy(d["code"], fee_atoms=kd.fee).txid, pd["txid"])
        self.m.s.log.clear()
        self.assertRaises(BombyxError, self.m.w.deploy, d["code"], fee_atoms=kd.fee - 1)
        self.assertFalse(self.m.confirmed())
        for k, v in (("program_id", "00" * 32), ("locked", amt(kd.locked - 1)), ("fee", amt(kd.fee + 1))):
            with self.subTest(k=k):
                self.m.s.log.clear()
                self.m.prepare = {**shown, k: v}
                self.assertRaises(BombyxError, self.m.w.deploy, d["code"])
                self.assertFalse(self.m.confirmed())


class Authorize(unittest.TestCase):
    def setUp(self):
        f = load("auth.json")
        self.fl = f["file"]
        self.af = b.parse_auth_file(self.fl["text"])
        self.m = MockWallet(self)
        self.m.network = f["network"]
        net = b.network_of(f["network"])
        self.m.addresses = [{"index": 0, "address": b.address_to_text(net, bytes.fromhex(self.fl["signer"]))}]
        fields = self.af.fields
        self.pv = {"order": self.af.order, "kind": "receipt", "role": "customer", "signer": self.fl["signer"],
                   "counterparty": "44" * 32, "seq": int(fields["seq"]), "cumulative": fields["cumulative"], "delta": "1",
                   "price": None, "deliver_by": None, "input": None, "budget": "1", "settled": "0"}
        self.req = {"seq": int(fields["seq"]), "cumulative": int(fields["cumulative"])}

    def go(self):
        self.m.prepare = {"id": "a1", "preview": self.pv, "expires_in_secs": 120}
        return self.m.w.authorize(self.af.order, "receipt", **self.req)

    def test_honest(self):
        self.m.confirm = {"auth": self.fl["text"], "preview": self.pv}
        r = self.go()
        self.assertEqual(r.message.hex(), self.fl["message"])
        self.assertEqual(self.m.body("/authorize/prepare"), {"kind": "receipt", **{**self.req, "cumulative": str(self.req["cumulative"])}})

    def test_refuses_before_confirm(self):
        self.m.confirm = {"auth": self.fl["text"], "preview": self.pv}
        for k, v in (("cumulative", "1"), ("seq", 99), ("signer", "55" * 32), ("order", "66" * 48)):
            with self.subTest(k=k):
                self.m.s.log.clear()
                self.pv = {**self.pv, k: v}
                self.assertRaises(BombyxError, self.go)
                self.assertFalse(self.m.confirmed())
                self.setUp()
                self.m.confirm = {"auth": self.fl["text"], "preview": self.pv}

    def test_rejects_bad_confirm(self):
        self.m.confirm = {"auth": self.fl["text"], "preview": {**self.pv, "delta": "2"}}
        self.assertRaises(BombyxError, self.go)
        self.m.confirm = {"auth": self.fl["text"].replace("seq 5", "seq 6"), "preview": self.pv}
        self.assertRaises(BombyxError, self.go)


class Explorer(unittest.TestCase):
    def test_paths(self):
        s = Server(lambda h, m, p, bd: j({"error": "nope"}, 404) if "missing" in p else j({"path": p}))
        self.addCleanup(s.close)
        e = b.Explorer(s.url)
        self.assertEqual(e.blocks(before=10, limit=5)["path"], "/api/blocks?before=10&limit=5")
        self.assertEqual(e.supply(1, 2)["path"], "/api/supply?from=1&to=2")
        self.assertEqual(e.search("a b")["path"], "/api/search?q=a+b")
        self.assertEqual(e.address("dbx1x", limit=3)["path"], "/api/address/dbx1x?limit=3")
        with self.assertRaises(ApiError) as cm:
            e.tx("missing")
        self.assertEqual((cm.exception.status, cm.exception.message), (404, "nope"))


class Bridge(unittest.TestCase):
    def test_extract_article_line(self):
        want = '{"custom_id":"p1","method":"POST","url":"/v1/bombyx/tools/extract-article","body":{"model":"webx-1","html":"<p>é</p>","url":"https://x.example/a","escalate":false}}'
        self.assertEqual(b.extract_article_line("p1", "webx-1", "<p>é</p>", "https://x.example/a", False), want)
        self.assertEqual(json.loads(b.extract_article_line("p2", "webx-1", "<p>x</p>"))["body"], {"model": "webx-1", "html": "<p>x</p>"})
        for bad in (("", "webx-1", "<p>x</p>", None), ("p", "webx-1", "", None), ("p", "webx-1", "<p>x</p>", ""), ("p", "webx-1", "<p>x</p>", "é" * 2049)):
            self.assertRaises(BombyxError, b.extract_article_line, *bad)
        self.assertEqual(json.loads(b.extract_article_line("p", "m", "h", "é" * 2048))["body"]["url"], "é" * 2048)

    def test_batch_flow(self):
        state = {"n": 0}

        def app(h, m, p, body):
            if p == "/v1/files":
                return j({"id": "file-1", "object": "file", "len": len(body), "ctype": h.headers["Content-Type"],
                          "has": b'{"custom_id":"a"}' in body and b'name="purpose"\r\n\r\nbatch' in body})
            if p == "/v1/batches":
                return j({"id": "batch-1", "status": "validating", "req": json.loads(body)})
            if p == "/v1/batches/batch-1":
                state["n"] += 1
                done = state["n"] >= 2
                return j({"id": "batch-1", "status": "completed" if done else "in_progress",
                          "output_file_id": "file-2" if done else None, "error_file_id": None})
            if p == "/v1/files/file-2/content":
                return 200, b'{"custom_id":"a"}\n', "application/octet-stream"
            if p == "/v1/batches/batch-1/cancel":
                return j({"id": "batch-1", "status": "cancelling"})
            return j({"error": {"message": "no such thing", "type": "invalid_request_error", "param": None, "code": None}}, 404)

        s = Server(app)
        self.addCleanup(s.close)
        c = b.BatchClient(s.url, "bx-key")
        f = c.upload_file(b'{"custom_id":"a"}\n', "in.jsonl")
        self.assertTrue(f["has"] and f["ctype"].startswith("multipart/form-data; boundary="))
        self.assertEqual(s.log[0][2]["Authorization"], "Bearer bx-key")
        bt = c.create_batch("file-1", max_price_atoms=250_000_000)
        self.assertEqual(bt["req"], {"input_file_id": "file-1", "endpoint": "/v1/chat/completions",
                                     "completion_window": "24h", "metadata": {"max_price": "2.5"}})
        posts = lambda: [{k.lower(): v for k, v in r[2].items()} for r in s.log if r[:2] == ("POST", "/v1/batches")]
        self.assertNotIn("idempotency-key", posts()[0])
        c.create_batch("file-1", idempotency_key="order-42/retry-safe")
        self.assertEqual(posts()[1]["idempotency-key"], "order-42/retry-safe")
        self.assertEqual(posts()[1]["authorization"], "Bearer bx-key")
        done = c.wait_batch("batch-1", interval=0.01, timeout=5)
        self.assertEqual(c.results(done), ('{"custom_id":"a"}\n', None))
        self.assertEqual(c.cancel_batch("batch-1")["status"], "cancelling")
        with self.assertRaises(ApiError) as cm:
            c.batch("nope")
        self.assertEqual((cm.exception.status, cm.exception.message), (404, "no such thing"))

    def test_openai_helper(self):
        try:
            import openai  # noqa: F401
        except ImportError:
            with self.assertRaises(ImportError) as cm:
                b.openai_client("http://127.0.0.1:1", "k")
            self.assertIn("pip install", str(cm.exception))
        else:
            cl = b.openai_client("http://127.0.0.1:1", "k")
            self.assertEqual(str(cl.base_url).rstrip("/"), "http://127.0.0.1:1/v1")




class HttpSafety(unittest.TestCase):
    def test_loopback_ignores_proxy_env_and_redirects_are_not_followed(self):
        import http.server
        import os
        import threading
        from bombyx import _http

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path == "/redir":
                    self.send_response(302)
                    self.send_header("Location", "http://198.51.100.1/steal")
                    self.end_headers()
                    return
                b = b'{"ok":true}'
                self.send_response(200)
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def log_message(self, *a):
                pass

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        old = os.environ.get("http_proxy")
        os.environ["http_proxy"] = "http://127.0.0.1:9"
        import urllib.request
        saved = _http._DEFAULT
        _http._DEFAULT = urllib.request.build_opener(_http._NoRedirect)
        try:
            base = f"http://127.0.0.1:{srv.server_address[1]}"
            self.assertEqual(_http.request("GET", base + "/x", {"Authorization": "Bearer t"})[0], 200)
            with self.assertRaises(_http.ApiError) as cm:
                _http.request("GET", base + "/redir", {"Authorization": "Bearer t"})
            self.assertEqual(cm.exception.status, 302)
        finally:
            if old is None:
                os.environ.pop("http_proxy", None)
            else:
                os.environ["http_proxy"] = old
            _http._DEFAULT = saved
            srv.shutdown()

if __name__ == "__main__":
    unittest.main()


class ReviewDecisions(unittest.TestCase):

    def test_accept_and_dispute_send_seen_preview(self):
        review = {"object": "batch.review", "batch_id": "b1", "order": "ab" * 48, "seq": 7, "micro_batch": 2,
                  "metered": "9007199254740993", "receipt_cumulative": "18446744073709551615", "unit": "atom"}
        srv = Server(lambda h, m, p, body: (200, review if p.endswith("/review") else {"id": "b1"}, "application/json"))
        try:
            c = b.BatchClient(srv.url, "bx-test")
            seen = c.review("b1")
            c.accept_batch("b1", seen)
            c.dispute_batch("b1", seen)
            want = {"order": "ab" * 48, "seq": 7, "receipt_cumulative": "18446744073709551615", "metered": "9007199254740993"}
            posts = [(p, json.loads(body)) for m, p, _, body in srv.log if m == "POST"]
            self.assertEqual(posts, [("/v1/batches/b1/accept", want), ("/v1/batches/b1/dispute", want)])
            with self.assertRaises(KeyError):
                c.accept_batch("b1", {"order": "x"})
        finally:
            srv.close()


class FetchAccount(unittest.TestCase):
    def test_decodes_with_registered_idl(self):
        idl_text = load("idl.json")["idl"]
        prog, acct = "11" * 32, "22" * 32
        meta = b.program_meta_id(prog)
        holder = "41" + "05" * 32 + "06" * 32 + "5802000000000000"

        def app(h, method, path, body):
            req = json.loads(body)
            i = req["params"]["id"]
            res = ({"id": i, "owner": b.loader_id(), "balance": "0", "executable": False,
                    "data_hex": "00" * 33 + idl_text.encode().hex()} if i == meta
                   else {"id": i, "owner": prog, "balance": "1", "executable": False, "data_hex": holder} if i == acct
                   else None)
            return 200, {"jsonrpc": "2.0", "id": req["id"], "result": res}, "application/json"

        s = Server(app)
        self.addCleanup(s.close)
        rpc = b.NodeRpc(s.url)
        self.assertEqual(rpc.fetch_account(acct)["state"],
                         {"name": "TokenAccount", "fields": [["mint", "05" * 32], ["owner", "06" * 32], ["amount", "600"]]})
        self.assertIsNone(rpc.fetch_account("33" * 32))
        self.assertIsNone(rpc.program_idl("44" * 32))


class ChatCompletions(unittest.TestCase):

    def test_json_and_sse_streaming(self):
        def app(h, method, path, body):
            self.assertEqual(method, "POST")
            self.assertEqual(path, "/v1/chat/completions")
            self.assertEqual(h.headers.get("Authorization"), "Bearer bx-scoped")
            req = json.loads(body)
            if req.get("model") == "forbidden":
                return 403, {"error": {"message": "key is not permitted for model forbidden"}}, "application/json"
            if req.get("model") == "mid-err":
                sse = (
                    'data: {"id":"chatcmpl-e","object":"chat.completion.chunk","created":1,"model":"mid-err",'
                    '"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n'
                    'data: {"error":{"message":"provider timed out","type":"timeout"}}\n\n'
                    'data: [DONE]\n\n'
                ).encode("utf-8")
                return 200, sse, "text/event-stream; charset=utf-8"
            if not req.get("stream"):
                return 200, {
                    "id": "chatcmpl-1",
                    "object": "chat.completion",
                    "created": 1735450000,
                    "model": req["model"],
                    "choices": [{"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}],
                    "usage": {"prompt_tokens": 4, "completion_tokens": 2, "total_tokens": 6},
                    "bombyx": {"batch_id": "batch_1", "order": "aa" * 48, "seq": 1, "metered_atoms": "1234"},
                }, "application/json"
            sse = (
                ": keepalive\n\n"
                'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1735450001,"model":"qwen3.5-2b",'
                '"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n'
                'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1735450001,"model":"qwen3.5-2b",'
                '"choices":[{"index":0,"delta":{"content":"你"},"finish_reason":null}]}\n\n'
                'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1735450001,"model":"qwen3.5-2b",'
                '"choices":[{"index":0,"delta":{"content":"好"},"finish_reason":null}]}\n\n'
                'data: {"id":"chatcmpl-2","object":"chat.completion.chunk","created":1735450001,"model":"qwen3.5-2b",'
                '"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],'
                '"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5},'
                '"bombyx":{"batch_id":"batch_2","order":"bb" * 48,"seq":2,"metered_atoms":"500"}}\n\n'
                'data: [DONE]\n\n'
            ).replace('"bb" * 48', '"' + "bb" * 48 + '"').encode("utf-8")
            return 200, sse, "text/event-stream; charset=utf-8"

        srv = Server(app)
        self.addCleanup(srv.close)
        c = b.BatchClient(srv.url, "bx-scoped")
        res = c.chat_completion(
            "qwen3.5-2b",
            [{"role": "user", "content": "hi"}],
            max_tokens=64,
            temperature=0,
            plain_shares="forbid",
            max_price_atoms=5_000_000,
            timeout_secs=30,
        )
        self.assertEqual(res["choices"][0]["message"]["content"], "ok")
        self.assertEqual(res["bombyx"]["metered_atoms"], "1234")
        sent = json.loads(srv.log[0][3])
        self.assertEqual(sent, {
            "model": "qwen3.5-2b",
            "messages": [{"role": "user", "content": "hi"}],
            "stream": False,
            "max_tokens": 64,
            "temperature": 0,
            "bombyx": {"plain_shares": "forbid", "max_price": "0.05", "timeout_secs": 30},
        })
        chunks = list(c.chat_completion_stream("qwen3.5-2b", [{"role": "user", "content": "hi"}]))
        text = "".join(ch["choices"][0]["delta"].get("content", "") for ch in chunks)
        self.assertEqual(text, "你好")
        self.assertEqual(chunks[-1]["choices"][0]["finish_reason"], "stop")
        self.assertEqual(chunks[-1]["bombyx"]["metered_atoms"], "500")
        with self.assertRaises(ApiError) as cm:
            list(c.chat_completion_stream("forbidden", [{"role": "user", "content": "x"}]))
        self.assertEqual(cm.exception.status, 403)
        with self.assertRaises(ApiError) as cm2:
            list(c.chat_completion_stream("mid-err", [{"role": "user", "content": "x"}]))
        self.assertEqual(cm2.exception.status, 502)
        self.assertIn("timed out", cm2.exception.message)

    def test_embeddings_and_rerank(self):
        self.assertEqual(
            b.embedding_line("e1", "bmx-embed-1", ["a", "b"], encoding_format="int8"),
            '{"custom_id":"e1","method":"POST","url":"/v1/embeddings","body":{"model":"bmx-embed-1","input":["a","b"],"encoding_format":"int8"}}',
        )
        self.assertEqual(
            b.rerank_line("r1", "bmx-rerank-1", "q", ["d1", "d2"], top_n=1),
            '{"custom_id":"r1","method":"POST","url":"/v1/rerank","body":{"model":"bmx-rerank-1","query":"q","documents":["d1","d2"],"top_n":1}}',
        )
        with self.assertRaises(BombyxError):
            b.embedding_line("e", "m", [])
        with self.assertRaises(BombyxError):
            b.rerank_line("r", "m", "q", ["d"], top_n=2)

        def app(h, method, path, body):
            if path == "/v1/embeddings":
                return 200, {"object": "list", "model": "bmx-embed-1", "data": [{"object": "embedding", "index": 0, "embedding": [0.6, 0.8]}]}, "application/json"
            if path == "/v1/rerank":
                return 200, {"object": "list", "model": "bmx-rerank-1", "results": [{"index": 1, "relevance_score": 0.9}]}, "application/json"
            return 404, {"error": {"message": "nope"}}, "application/json"

        srv = Server(app)
        self.addCleanup(srv.close)
        c = b.BatchClient(srv.url, "bx-key")
        er = c.embeddings("bmx-embed-1", "hi", plain_shares="forbid", max_price_atoms=1_000_000)
        self.assertEqual(er["data"][0]["embedding"], [0.6, 0.8])
        self.assertEqual(json.loads(srv.log[0][3]), {"model": "bmx-embed-1", "input": "hi", "bombyx": {"plain_shares": "forbid", "max_price": "0.01"}})
        rr = c.rerank("bmx-rerank-1", "q", ["a", "b"], top_n=1)
        self.assertEqual(rr["results"][0]["index"], 1)
        self.assertEqual(json.loads(srv.log[1][3]), {"model": "bmx-rerank-1", "query": "q", "documents": ["a", "b"], "top_n": 1})
