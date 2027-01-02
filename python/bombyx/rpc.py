"""Call node RPC methods over HTTP and receive subscription events over WebSocket.

Responses retain their JSON representation; amounts are decimal strings in atoms, with 1 BOMX = 100 000 000 atoms. Transaction submission checks the returned transaction ID against the locally decoded transaction. See the Node RPC reference for result fields and server-side validation."""
from __future__ import annotations

import base64
import hashlib
import itertools
import json
import os
import socket
import ssl
import sys
import urllib.parse
from collections import deque
from collections.abc import Iterator

from ._bytes import fail
from ._http import ApiError, request
from .contract import Idl
from .tx import decode_tx, txid as tx_id

MAX_BATCH = 50
MAX_FRAME = 8 << 20
_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


class RpcError(Exception):
    """Represent an error returned by node RPC.

    Attributes:
        code: Numeric JSON-RPC error code.
        message: Error description from the node or local response validation.
        data: Optional error details."""

    def __init__(self, code: int, message: str, data: object = None) -> None:
        """Create a node RPC error.

        Args:
            code: Numeric JSON-RPC error code.
            message: Human-readable description.
            data: Optional error details."""
        super().__init__(f"rpc {code}: {message}" + (f": {data}" if data is not None else ""))
        self.code, self.message, self.data = code, message, data


def read_cookie(path: str) -> tuple[str, str]:
    """Read node RPC credentials from a UTF-8 cookie file.

    Args:
        path: File containing a username and password separated by a colon.

    Returns:
        A (username, password) pair with surrounding file whitespace removed.

    Raises:
        BombyxError: A colon, username, or password is missing.
        OSError: The file cannot be read.
        UnicodeDecodeError: The file is not UTF-8."""
    with open(path, encoding="utf-8") as f:
        user, sep, pw = f.read().strip().partition(":")
    if not sep or not user or not pw:
        fail("format", f"{path}: not a user:password cookie")
    return user, pw


def _error(e) -> RpcError:
    if not isinstance(e, dict):
        return RpcError(-32603, f"malformed error object {e!r}")
    return RpcError(e.get("code", 0), str(e.get("message", "")), e.get("data"))


def _result(msg):
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        raise RpcError(-32603, "malformed JSON-RPC response")
    if msg.get("error") is not None:
        raise _error(msg["error"])
    return msg.get("result")


def _p(**kw) -> dict:
    return {k: v for k, v in kw.items() if v is not None}


def local_node_cookie(port: int = 18545) -> str:
    """Return the cookie file that ``reel node`` writes for its RPC port.

    Args:
        port: RPC port of the local node; ``reel node`` uses 18545.

    Returns:
        ``$XDG_CACHE_HOME/bombyx/reel/rpc-<port>.cookie`` when ``XDG_CACHE_HOME`` is
        absolute, otherwise the same path under ``~/Library/Caches`` on macOS or
        ``~/.cache`` elsewhere."""
    xdg = os.environ.get("XDG_CACHE_HOME")
    if xdg and os.path.isabs(xdg):
        root = xdg
    else:
        root = os.path.join(os.path.expanduser("~"), "Library/Caches" if sys.platform == "darwin" else ".cache")
    return os.path.join(root, "bombyx", "reel", f"rpc-{port}.cookie")


def local_node(port: int = 18545, timeout: float = 30.0) -> "NodeRpc":
    """Create a client for the local devnet started by ``reel node``.

    Example::

        from bombyx import local_node

        height = local_node().getinfo()["height"]

    Args:
        port: RPC port of the local node; ``reel node`` uses 18545.
        timeout: HTTP and WebSocket connection timeout in seconds.

    Returns:
        A client for ``http://127.0.0.1:<port>`` authenticated with the node's
        cookie. Creating it does not contact the node.

    Raises:
        FileNotFoundError: No ``reel node`` cookie exists for that port.
        BombyxError: The cookie is malformed."""
    path = local_node_cookie(port)
    if not os.path.exists(path):
        raise FileNotFoundError(f"no local node on port {port}: {path} not found; start one with `reel node`")
    return NodeRpc(f"http://127.0.0.1:{port}", cookie_file=path, timeout=timeout)


class NodeRpc:
    """Call node RPC methods and create WebSocket subscriptions.

    Amounts in JSON results are decimal atom strings; 1 BOMX = 100 000 000 atoms. Convenience methods return the node result without additional validation unless stated.

    Attributes:
        url: Normalized HTTP endpoint with a trailing slash.
        tls: Whether the connection uses TLS.
        host: Host used for WebSocket connections.
        port: TCP port used for WebSocket connections.
        timeout: HTTP and WebSocket connection timeout in seconds.

    Example::

        from bombyx import NodeRpc

        rpc = NodeRpc("http://127.0.0.1:18911", cookie_file="node.cookie")
        height = rpc.getinfo()["height"]"""

    def __init__(self, url: str, user: str | None = None, password: str | None = None,
                 cookie_file: str | None = None, timeout: float = 30.0) -> None:
        """Configure a node RPC client without connecting.

        Args:
            url: HTTP or HTTPS endpoint.
            user: Optional HTTP Basic authentication username.
            password: Password paired with user.
            cookie_file: Optional credential file, mutually exclusive with user/password.
            timeout: HTTP and WebSocket connection timeout in seconds.

        Raises:
            ValueError: The URL is invalid or both credential forms are supplied.
            BombyxError: The cookie has missing credentials.
            OSError: The cookie file cannot be read.
            UnicodeDecodeError: The cookie file is not UTF-8."""
        if cookie_file is not None:
            if user is not None or password is not None:
                raise ValueError("give either cookie_file or user/password, not both")
            user, password = read_cookie(cookie_file)
        self.url = url.rstrip("/") + "/"
        u = urllib.parse.urlsplit(self.url)
        if u.scheme not in ("http", "https") or not u.hostname:
            raise ValueError("url must be http(s)://host[:port]")
        self.tls = u.scheme == "https"
        self.host, self.port = u.hostname, u.port or (443 if self.tls else 80)
        self.timeout = timeout
        self._auth = ("Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()) if user is not None else None
        self._ids = itertools.count(1)

    def _post(self, body):
        h = {"Content-Type": "application/json"}
        if self._auth:
            h["Authorization"] = self._auth
        return json.loads(request("POST", self.url, h, json.dumps(body).encode(), self.timeout)[1])

    def call(self, method: str, params: list | dict | None = None) -> object:
        """Call one node RPC method.

        Args:
            method: Method name from the Node RPC reference.
            params: Positional list, named dictionary, or None to omit parameters.

        Returns:
            The decoded JSON result, or None if the result field is absent.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            TypeError: Parameters cannot be serialized as JSON."""
        req = {"jsonrpc": "2.0", "id": next(self._ids), "method": method}
        if params is not None:
            req["params"] = params
        return _result(self._post(req))

    def batch(self, calls: list) -> list:
        """Execute 1 to 50 node RPC calls in one HTTP request.

        Args:
            calls: Sequence of (method, params) pairs; params may be None.

        Returns:
            Results in input order; individual errors and missing replies are RpcError objects.

        Raises:
            ValueError: Batch size is outside 1..50, a pair is malformed, or JSON decoding fails.
            RpcError: The server rejects the entire batch or returns a single response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            TypeError: Parameters cannot be serialized or the response is not iterable."""
        if not 1 <= len(calls) <= MAX_BATCH:
            raise ValueError(f"batch must have 1..{MAX_BATCH} calls")
        reqs = []
        for m, p in calls:
            r = {"jsonrpc": "2.0", "id": next(self._ids), "method": m}
            if p is not None:
                r["params"] = p
            reqs.append(r)
        resp = self._post(reqs)
        if isinstance(resp, dict):
            _result(resp)
            raise RpcError(-32603, "batch answered with a single response")
        by_id = {m.get("id"): m for m in resp if isinstance(m, dict)}
        out = []
        for r in reqs:
            m = by_id.get(r["id"])
            if m is None:
                out.append(RpcError(-32603, f"no response for {r['method']}"))
                continue
            try:
                out.append(_result(m))
            except RpcError as e:
                out.append(e)
        return out

    def websocket(self, timeout: float | None = None) -> "RpcSocket":
        """Open a WebSocket for node RPC calls and subscriptions.

        Args:
            timeout: Read timeout in seconds; None waits indefinitely.

        Returns:
            An open RpcSocket; close it when finished or use it as a context manager.

        Raises:
            ApiError: The server refuses the WebSocket upgrade.
            WsClosed: The opening handshake is invalid.
            OSError: Connecting or completing the handshake fails or times out."""
        return RpcSocket(self.host, self.port, self._auth, self.timeout, timeout, self.tls)

    def subscribe(self, topic: str, timeout: float | None = None) -> "Subscription":
        """Open a dedicated WebSocket and subscribe to a topic.

        Args:
            topic: newtip, newtx, or addr:<address>.
            timeout: Read timeout in seconds; None waits indefinitely.

        Returns:
            A Subscription that closes its connection when closed.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            WsClosed: The connection closes or a WebSocket protocol check fails.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            ApiError: The server refuses the WebSocket upgrade."""
        ws = self.websocket(timeout)
        try:
            s = ws.subscribe(topic)
        except BaseException:
            ws.close()
            raise
        s.owns_socket = True
        return s

    def getinfo(self) -> dict:
        """Fetch node and chain status.

        Returns:
            Network, ledger and mining heights of the tip, the latest final ledger height, peer, and mempool status.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getinfo")
    def getpeers(self) -> dict:
        """Fetch peer connection information.

        Returns:
            The node peer list and address-book statistics.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getpeers")
    def getblockhash(self, height: int) -> str | None:
        """Find a best-chain block ID by height.

        Args:
            height: Integer block height.

        Returns:
            The hexadecimal block ID, or None if absent.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getblockhash", _p(height=height))
    def getseat(self, mining_height: int) -> dict | None:
        """Fetch the seat of the best-chain mining block at a mining height.

        Args:
            mining_height: Integer mining height.

        Returns:
            The mining block ID, mining height, and status ``pending``, ``paid``, or ``burned``; None if absent.
            The status is decided when the reward settles, 500 mining blocks later.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getseat", _p(mining_height=mining_height))
    def getsettlement(self, block: int | str) -> list[dict] | None:
        """List the seats a best-chain ledger block settles, in ascending mining height.

        Args:
            block: Best-chain ledger height or hexadecimal block ID.

        Returns:
            Settled seats with status, reward and fees in decimal atoms, and the outputs this block creates;
            None if the block is not on the best chain.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getsettlement", _p(block=block))
    def getblock(self, block: int | str, verbosity: int = 1) -> str | dict | None:
        """Fetch an encoded block or its decoded summary.

        Args:
            block: Best-chain height or hexadecimal block ID.
            verbosity: 0 for hex, 1 for a summary with transaction IDs, or 2 with transactions.

        Returns:
            Block hex or a summary dictionary with ledger and mining heights, finality, included mining
            blocks, and transaction IDs (mining-block coinbases first), or None if absent.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getblock", _p(block=block, verbosity=verbosity))
    def getblockheader(self, block: int | str) -> dict | None:
        """Fetch a block header.

        Args:
            block: Best-chain height or hexadecimal block ID.

        Returns:
            A header dictionary with chain position, finality, and encoded hex, or None if absent.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getblockheader", _p(block=block))
    def gettx(self, txid: str) -> dict | None:
        """Fetch a transaction from the best-chain index.

        Args:
            txid: Transaction ID as 96 hexadecimal digits.

        Returns:
            Transaction hex, ledger and mining heights, block, position, and ``final``, or None if absent.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("gettx", _p(txid=txid))
    def txstatus(self, txid: str, hex: str | None = None) -> dict:
        """Query transaction confirmation or mempool status.

        Args:
            txid: Transaction ID as 96 hexadecimal digits.
            hex: Optional transaction hex used to distinguish missing from conflicted.

        Returns:
            A status dictionary; ``confirmed`` includes ``height``, ``final``, and ``block``. Without hex an
            unlocated transaction is unknown.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("txstatus", _p(txid=txid, hex=hex))
    def getutxos(self, address: str, timed: bool = False) -> list[dict]:
        """List unspent payment outputs for an address.

        Args:
            address: Network Bech32m address or 64 hexadecimal digits.
            timed: Also list timed outputs whose unlock height has been reached; they carry ``unlock``.

        Returns:
            Spendable output dictionaries with decimal atom amounts and mining heights; unsettled rewards
            are not included (see ``getseat``). A timed output's spent lock is timed with ``unlock``.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getutxos", _p(address=address, timed=timed or None))
    def getpolicy(self, address: str) -> dict | None:
        """Read the spend policy an address registered on the best chain.

        Later spends from a registered address can use reference witnesses.

        Args:
            address: Network Bech32m address or 64 hexadecimal digits.

        Returns:
            ``{"policy": hex, "height": int}``, or None if the address has not spent yet.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getpolicy", _p(address=address))

    def getaddresstxs(self, address: str, before: str | None = None, limit: int = 50) -> dict:
        """Page through best-chain transactions involving an address.

        Args:
            address: Network Bech32m address or 64 hexadecimal digits.
            before: Previous page cursor; None starts with the newest entries.
            limit: Page size; the node accepts 1..100.

        Returns:
            A dictionary containing txs and the next cursor; excludes the mempool.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getaddresstxs", _p(address=address, before=before, limit=limit))

    def addressesused(self, addresses: list) -> list[bool]:
        """Check which addresses have best-chain payment history.

        Args:
            addresses: Sequence of 1 to 256 network Bech32m or hexadecimal addresses.

        Returns:
            Boolean values in input order, including True for fully spent addresses.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("addressesused", _p(addresses=list(addresses)))

    def sendrawtx(self, hex: str) -> str:
        """Submit a transaction and verify the transaction ID returned by the node.

        Args:
            hex: Full signed transaction encoding as hexadecimal text.

        Returns:
            The transaction ID as 96 lowercase hexadecimal digits.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            BombyxError: Transaction decoding fails or the returned transaction ID differs."""
        want = tx_id(decode_tx(hex))
        got = self.call("sendrawtx", _p(hex=hex))
        if got != want:
            fail("mismatch", f"node returned txid {got}, expected {want}")
        return got

    def testtx(self, hex: str) -> dict:
        """Validate a transaction through the node without broadcasting it.

        Args:
            hex: Full signed transaction encoding as hexadecimal text.

        Returns:
            A dictionary with ok and either fee/size information or an error description.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("testtx", _p(hex=hex))
    def estimatefee(self, target_blocks: int = 6) -> dict:
        """Request an estimated transaction fee rate.

        Args:
            target_blocks: Desired confirmation target in blocks.

        Returns:
            A dictionary containing atoms_per_byte and the number of sampled blocks.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("estimatefee", _p(target_blocks=target_blocks))
    def getmempool(self) -> list[str]:
        """List transaction IDs in the node mempool.

        Returns:
            A list of hexadecimal transaction IDs.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getmempool")
    def getmempooltx(self, txid: str) -> str | None:
        """Fetch an encoded transaction from the mempool.

        Args:
            txid: Transaction ID as 96 hexadecimal digits.

        Returns:
            Transaction hex, or None if absent.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getmempooltx", _p(txid=txid))
    def getorder(self, order_id: str) -> dict:
        """Fetch the current escrow and bond for an AI service order.

        Args:
            order_id: AI service order ID as 96 hexadecimal digits.

        Returns:
            Mining height, escrow, bond, and mempool-spend status; output hex is not decoded.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getorder", _p(order_id=order_id))
    def getordersof(self, address: str) -> dict:
        """List unsettled AI service orders involving an address.

        Args:
            address: Customer, provider, gateway, or arbitrator address in Bech32m or hexadecimal form.

        Returns:
            The tip mining height and orders with roles and escrow details.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getordersof", _p(address=address))
    def getaccount(self, id: str) -> dict | None:
        """Fetch a contract account.

        Args:
            id: Account ID as 64 hexadecimal digits.

        Returns:
            Ownership, balance in decimal atoms, executable flag, and data hex, or None.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getaccount", _p(id=id))

    def getmultipleaccounts(self, ids: list[str]) -> list[dict | None]:
        """Batch-fetch up to 100 contract accounts from a single MVCC snapshot.

        Args:
            ids: List of 1..=100 account IDs as 64 hexadecimal digits.

        Returns:
            List aligned with ``ids`` where absent accounts are None."""
        return self.call("getmultipleaccounts", _p(ids=ids))

    def getprogramaccounts(
        self,
        program: str,
        prefix_hex: str | None = None,
        data_size: int | None = None,
        after: str | None = None,
        limit: int | None = None,
    ) -> dict:
        """Scan accounts owned by ``program`` with optional filters and cursor pagination.

        Args:
            program: Owning program ID as 64 hexadecimal digits.
            prefix_hex: Optional hex data prefix filter (up to 64 bytes).
            data_size: Optional exact account data byte length filter.
            after: Optional exclusive 64-hex account ID pagination cursor.
            limit: Optional page size (1..=100).

        Returns:
            Dictionary with ``accounts``, ``next``, and ``truncated``."""
        return self.call(
            "getprogramaccounts",
            _p(program=program, prefix_hex=prefix_hex, data_size=data_size, after=after, limit=limit),
        )

    def getlogs(
        self,
        program: str,
        from_height: int | None = None,
        to_height: int | None = None,
        topic: str | None = None,
        limit: int | None = None,
    ) -> dict:
        """Query contract logs emitted by ``program`` over a bounded ledger height range.

        Args:
            program: Program ID as 64 hexadecimal digits.
            from_height: Optional inclusive start height.
            to_height: Optional inclusive end height.
            topic: Optional 1..=8 ASCII event topic name filter.
            limit: Optional max logs returned (1..=200).

        Returns:
            Dictionary with ``from_height``, ``to_height``, ``logs``, and ``truncated``."""
        return self.call(
            "getlogs",
            _p(program=program, from_height=from_height, to_height=to_height, topic=topic, limit=limit),
        )

    def getrecentpriorityfees(self, accounts: list[str] | None = None) -> dict:
        """Fetch recent P50/P90 byte-fee and contract gas-price statistics.

        Args:
            accounts: Optional list of up to 16 program or writable account IDs.

        Returns:
            Dictionary with fee percentiles, mempool stats, and per-block ``samples``."""
        return self.call("getrecentpriorityfees", _p(accounts=accounts))

    def program_idl(self, program: str) -> Idl | None:
        """Fetch the IDL registered for a program.

        Args:
            program: Program ID as 64 hexadecimal digits.

        Returns:
            The parsed Idl, or None if the program has no registered IDL.

        Raises:
            BombyxError: The registered IDL is invalid."""
        from .contract import parse_idl, program_meta_id, wasm_idl_section
        meta = self.getaccount(program_meta_id(program))
        if meta is not None:
            data = bytes.fromhex(meta["data_hex"])
            if len(data) > 33:
                try:
                    text = data[33:].decode()
                except UnicodeDecodeError:
                    fail("idl", "registered IDL is not UTF-8")
                return parse_idl(text)
        prog = self.getaccount(program)
        if prog is None or not prog.get("executable"):
            return None
        sec = wasm_idl_section(bytes.fromhex(prog["data_hex"]))
        if sec is None:
            return None
        try:
            text = sec.decode()
        except UnicodeDecodeError:
            fail("idl", "embedded IDL is not UTF-8")
        return parse_idl(text)

    def fetch_account(self, id: str, idl: Idl | None = None) -> dict | None:
        """Fetch an account and decode its data with the owning program's IDL.

        Args:
            id: Account ID as 64 hexadecimal digits.
            idl: Idl to decode with; defaults to the one registered for the owner.

        Returns:
            The getaccount result with ``state`` set to the decoded data (None when no
            layout matches), or None if the account does not exist.

        Example::

            counter = rpc.fetch_account(counter_id)
            print(counter["state"]["fields"])  # [["owner", "…"], ["value", "5"]]"""
        from .contract import decode_account
        a = self.getaccount(id)
        if a is None:
            return None
        i = None if a["executable"] else idl or self.program_idl(a["owner"])
        return {**a, "state": decode_account(i, bytes.fromhex(a["data_hex"])) if i else None}
    def getreceipts(self, block_id: str) -> list[dict] | None:
        """Fetch contract execution receipts for a best-chain block.

        Args:
            block_id: Block ID as 96 hexadecimal digits.

        Returns:
            Execution results and logs, or None outside the best chain.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("getreceipts", _p(block_id=block_id))

    def simulatecall(self, program: str, accounts: list, data_hex: str, gas: int, deposit: dict | None = None,
                     signers: list | None = None) -> dict:
        """Simulate a contract call without submitting a transaction.

        Args:
            program: Program ID as 64 hexadecimal digits.
            accounts: Ordered dictionaries with id and writable fields.
            data_hex: Encoded instruction data as hexadecimal text.
            gas: Maximum execution gas units.
            deposit: Optional {account, amount}; account is a declared account index and amount is decimal atoms or an integer converted to text.
            signers: Optional signer addresses; the first is the refund address and is required for deposits.

        Returns:
            Execution results, logs, appended outputs, and changed accounts.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            KeyError: deposit has no amount field."""
        if deposit is not None:
            deposit = {**deposit, "amount": str(deposit["amount"])}
        return self.call("simulatecall", _p(program=program, accounts=accounts, data_hex=data_hex, gas=gas,
                                            deposit=deposit, signers=signers))

    def gettemplate(self, payee: str) -> dict:
        """Request a mining template paying rewards to an address.

        Args:
            payee: Reward address in network Bech32m or hexadecimal form.

        Returns:
            Template ID, mining height, header hex, reward in decimal atoms, anchor, and vote key.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("gettemplate", _p(payee=payee))

    def submitwork(self, header_hex: str, cert_version: int, cert_hex: str) -> dict:
        """Submit a mined header and certificate to the node.

        Args:
            header_hex: Encoded block header in hexadecimal form.
            cert_version: Certificate version number.
            cert_hex: Encoded certificate in hexadecimal form.

        Returns:
            Mining block ID and result ``accepted`` or ``already_known``; the ID is not recomputed locally.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("submitwork", _p(header_hex=header_hex, cert_version=cert_version, cert_hex=cert_hex))

    def validateaddress(self, s: str) -> dict:
        """Ask the node whether an address is valid for its network.

        Args:
            s: Address text to validate.

        Returns:
            A dictionary with valid and any available network, hex, or error fields.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("validateaddress", {"str": s})
    def ban(self, ip: str, seconds: int = 86400) -> bool:
        """Ask the node to ban and disconnect an IP address.

        Args:
            ip: IP address to ban.
            seconds: Ban duration in seconds; the node accepts 1..315360000.

        Returns:
            True on success.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("ban", _p(ip=ip, seconds=seconds))
    def unban(self, ip: str) -> bool:
        """Remove a node IP ban.

        Args:
            ip: IP address to unban.

        Returns:
            Whether the IP address was banned.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("unban", _p(ip=ip))
    def listbanned(self) -> list[dict]:
        """List node IP bans.

        Returns:
            Dictionaries containing ip and until, where until is Unix time in seconds.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("listbanned")
    def stop(self) -> str:
        """Request node shutdown.

        Returns:
            The node acknowledgment, normally "stopping".

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            ApiError: The HTTP request is rejected.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self.call("stop")


class WsClosed(ConnectionError):
    """Indicate a closed or invalid WebSocket connection.

    Attributes:
        code: WebSocket close code; 1006 indicates abnormal closure.
        reason: Human-readable close reason."""

    def __init__(self, code: int, reason: str = "") -> None:
        """Create a WebSocket closure error.

        Args:
            code: WebSocket close code.
            reason: Optional close reason."""
        super().__init__(f"websocket closed {code} {reason}".rstrip())
        self.code, self.reason = code, reason


def _mask(payload: bytes, key: bytes) -> bytes:
    n = len(payload)
    if not n:
        return b""
    k = (key * (n // 4 + 1))[:n]
    return (int.from_bytes(payload, "big") ^ int.from_bytes(k, "big")).to_bytes(n, "big")


def ws_frame(opcode: int, payload: bytes, mask: bytes | None = None) -> bytes:
    """Encodes one FIN frame. Masks it if ``mask`` is given (required for clients)."""
    n = len(payload)
    mb = 0x80 if mask is not None else 0
    if n < 126:
        h = bytes([0x80 | opcode, mb | n])
    elif n < 1 << 16:
        h = bytes([0x80 | opcode, mb | 126]) + n.to_bytes(2, "big")
    else:
        h = bytes([0x80 | opcode, mb | 127]) + n.to_bytes(8, "big")
    return h + (mask + _mask(payload, mask) if mask is not None else payload)


class WebSocket:
    """Minimal client: text messages (including fragments), automatic pong, closing handshake. Rejects masked server frames and messages over 8 MiB (1009)."""

    def __init__(self, host: str, port: int, path: str = "/", headers: dict | None = None,
                 connect_timeout: float = 10.0, timeout: float | None = None, tls: bool = False):
        self.sock = socket.create_connection((host, port), connect_timeout)
        if tls:
            try:
                self.sock = ssl.create_default_context().wrap_socket(self.sock, server_hostname=host)
            except BaseException:
                self.sock.close()
                raise
        self.closed = False
        try:
            key = base64.b64encode(os.urandom(16)).decode()
            lines = [f"GET {path} HTTP/1.1", f"Host: {host}" + ("" if port == (443 if tls else 80) else f":{port}"), "Upgrade: websocket", "Connection: Upgrade",
                     f"Sec-WebSocket-Key: {key}", "Sec-WebSocket-Version: 13"]
            lines += [f"{k}: {v}" for k, v in (headers or {}).items()]
            self.sock.sendall(("\r\n".join(lines) + "\r\n\r\n").encode())
            self.f = self.sock.makefile("rb")
            status = self.f.readline(8192).decode("latin-1").split(" ", 2)
            hdrs = {}
            for _ in range(100):
                ln = self.f.readline(8192).decode("latin-1").rstrip("\r\n")
                if not ln:
                    break
                k, _, v = ln.partition(":")
                hdrs[k.strip().lower()] = v.strip()
            else:
                raise WsClosed(1002, "too many handshake headers")
            if len(status) < 2 or status[1] != "101":
                raise ApiError(int(status[1]) if len(status) > 1 and status[1].isdigit() else 0, "websocket upgrade refused")
            want = base64.b64encode(hashlib.sha1((key + _WS_GUID).encode()).digest()).decode()
            if hdrs.get("sec-websocket-accept") != want:
                raise WsClosed(1002, "bad Sec-WebSocket-Accept")
            self.sock.settimeout(timeout)
        except BaseException:
            self.sock.close()
            raise

    def _read(self, n: int) -> bytes:
        b = self.f.read(n) if n else b""
        if len(b) < n:
            self._drop()
            raise WsClosed(1006, "connection lost")
        return b

    def send(self, opcode: int, payload: bytes) -> None:
        if self.closed:
            raise WsClosed(1006, "already closed")
        self.sock.sendall(ws_frame(opcode, payload, os.urandom(4)))

    def send_text(self, text: str) -> None:
        self.send(0x1, text.encode())

    def _fail(self, code: int, why: str):
        self.close(code, why)
        raise WsClosed(code, why)

    def recv_text(self) -> str:
        msg, first = bytearray(), None
        while True:
            b0, b1 = self._read(2)
            fin, op = b0 & 0x80, b0 & 0x0F
            if b0 & 0x70:
                self._fail(1002, "reserved bits set")
            if b1 & 0x80:
                self._fail(1002, "server frames must not be masked")
            n = b1 & 0x7F
            if n == 126:
                n = int.from_bytes(self._read(2), "big")
            elif n == 127:
                n = int.from_bytes(self._read(8), "big")
            if op >= 0x8:
                if not fin or n > 125:
                    self._fail(1002, "bad control frame")
                payload = self._read(n)
                if op == 0x9:
                    self.send(0xA, payload)
                elif op == 0x8:
                    code = int.from_bytes(payload[:2], "big") if len(payload) >= 2 else 1005
                    self.close(code if len(payload) >= 2 else 1000)
                    raise WsClosed(code, payload[2:].decode("utf-8", "replace"))
                elif op != 0xA:
                    self._fail(1002, f"unknown opcode {op}")
                continue
            if len(msg) + n > MAX_FRAME:
                self._fail(1009, "message too big")
            if op == 0x0:
                if first is None:
                    self._fail(1002, "unexpected continuation")
            elif first is not None or op not in (0x1, 0x2):
                self._fail(1002, "bad data frame")
            else:
                first = op
            msg += self._read(n)
            if fin:
                if first != 0x1:
                    self._fail(1003, "binary frames not supported")
                try:
                    return msg.decode("utf-8")
                except UnicodeDecodeError:
                    self._fail(1007, "invalid UTF-8")

    def _drop(self):
        self.closed = True
        try:
            self.sock.close()
        except OSError:
            pass

    def close(self, code: int = 1000, reason: str = "") -> None:
        if self.closed:
            return
        try:
            self.sock.sendall(ws_frame(0x8, code.to_bytes(2, "big") + reason.encode()[:120], os.urandom(4)))
        except OSError:
            pass
        self._drop()


class RpcSocket:
    """Exchange node RPC requests and queue subscription events on one WebSocket.

    Events received while waiting for a call are queued in arrival order.

    Attributes:
        ws: Underlying WebSocket transport, closed by close()."""

    def __init__(self, host: str, port: int, auth: str | None, connect_timeout: float = 10.0,
                 timeout: float | None = None, tls: bool = False) -> None:
        """Connect to the node and complete the WebSocket handshake.

        Args:
            host: Node hostname or IP address.
            port: Node RPC TCP port.
            auth: Complete Authorization header value, or None.
            connect_timeout: Connection and handshake timeout in seconds.
            timeout: Subsequent read timeout in seconds; None waits indefinitely.
            tls: Connect with TLS (wss).

        Raises:
            ApiError: The node refuses the WebSocket upgrade.
            WsClosed: The opening handshake is invalid.
            OSError: The connection or handshake fails or times out."""
        self.ws = WebSocket(host, port, "/", {"Authorization": auth} if auth else None, connect_timeout, timeout, tls)
        self._ids = itertools.count(1)
        self._queue: deque = deque()

    def __enter__(self) -> RpcSocket:
        """Enter a context that closes this connection on exit.

        Returns:
            This RpcSocket instance."""
        return self

    def __exit__(self, *_) -> None:
        """Close the connection when leaving a context.

        Args:
            *_: Context manager exception arguments, ignored.

        Returns:
            None; exceptions from the context are not suppressed."""
        self.close()

    def _pump(self):
        """Reads one message. Events are queued; replies are returned."""
        m = json.loads(self.ws.recv_text())
        if isinstance(m, dict) and m.get("method") == "subscription" and "id" not in m:
            p = m.get("params") or {}
            self._queue.append((str(p.get("subscription")), p.get("result")))
            return None
        return m

    def call(self, method: str, params: list | dict | None = None) -> object:
        """Call node RPC while queueing incoming subscription events.

        Args:
            method: Node RPC method name.
            params: Positional list, named dictionary, or None to omit parameters.

        Returns:
            The matching result, or None if its result field is absent.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            WsClosed: The connection closes or a WebSocket protocol check fails.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            TypeError: Parameters cannot be serialized as JSON."""
        rid = next(self._ids)
        req = {"jsonrpc": "2.0", "id": rid, "method": method}
        if params is not None:
            req["params"] = params
        self.ws.send_text(json.dumps(req))
        while True:
            m = self._pump()
            if isinstance(m, dict) and m.get("id") == rid:
                return _result(m)

    def subscribe(self, topic: str) -> "Subscription":
        """Subscribe to node notifications on this connection.

        Args:
            topic: newtip, newtx, addr:<address>, logs:<program_id>, or account:<account_id>.

        Returns:
            A Subscription sharing this connection; closing it leaves the connection open.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            WsClosed: The connection closes or a WebSocket protocol check fails.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return Subscription(self, str(self.call("subscribe", {"topic": topic})), topic)

    def subscribe_logs(self, program: str) -> "Subscription":
        """Subscribe to contract logs emitted by ``program`` (64-hex ID)."""
        return self.subscribe(f"logs:{program}")

    def subscribe_account(self, id: str) -> "Subscription":
        """Subscribe to state changes for contract account ``id`` (64-hex ID)."""
        return self.subscribe(f"account:{id}")

    def unsubscribe(self, subscription: str) -> bool:
        """Discard queued events and request cancellation of a subscription.

        Args:
            subscription: Subscription ID returned by the node.

        Returns:
            Whether the node reports that the subscription existed.

        Raises:
            RpcError: The node rejects the request or returns a malformed RPC response.
            WsClosed: The connection closes or a WebSocket protocol check fails.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        self._queue = deque(e for e in self._queue if e[0] != subscription)
        return bool(self.call("unsubscribe", {"subscription": subscription}))

    def next_event(self, subscription: str | None = None) -> dict | tuple[str, dict]:
        """Wait for the next matching subscription event.

        Args:
            subscription: Optional subscription ID; None accepts any subscription.

        Returns:
            An event when an ID is supplied, otherwise a (subscription ID, event) pair.

        Raises:
            WsClosed: The connection closes or a WebSocket protocol check fails.
            OSError: Reading fails or times out.
            ValueError: A received message is not valid JSON."""
        while True:
            for i, (sid, ev) in enumerate(self._queue):
                if subscription is None or sid == subscription:
                    del self._queue[i]
                    return ev if subscription is not None else (sid, ev)
            self._pump()

    def events(self) -> Iterator[tuple[str, dict]]:
        """Iterate over events from all subscriptions until the WebSocket closes.

        Returns:
            An iterator of (subscription ID, event) pairs; WsClosed ends iteration.

        Raises:
            OSError: Reading fails or times out.
            ValueError: A received message is not valid JSON."""
        try:
            while True:
                yield self.next_event()
        except WsClosed:
            return

    def close(self) -> None:
        """Send a WebSocket close frame and close this connection.

        Returns:
            None; socket errors while sending the close frame are ignored."""
        self.ws.close()


class Subscription:
    """Iterate over events for one node RPC subscription.

    Iteration ends when the WebSocket closes.

    Attributes:
        sock: RpcSocket carrying this subscription.
        id: Node-issued subscription ID.
        topic: Topic associated with this subscription.
        owns_socket: Whether close() also closes sock; initially False."""

    def __init__(self, sock: RpcSocket, id: str, topic: str) -> None:
        """@internal Wrap an existing subscription without creating a new one.

        Args:
            sock: Connected RpcSocket.
            id: Node-issued subscription ID.
            topic: Subscription topic."""
        self.sock, self.id, self.topic, self.owns_socket = sock, id, topic, False

    def __iter__(self) -> Subscription:
        """Return this subscription as its event iterator.

        Returns:
            This Subscription instance."""
        return self

    def __next__(self) -> dict:
        """Wait for the next event belonging to this subscription.

        Returns:
            The decoded event result.

        Raises:
            StopIteration: The WebSocket closes.
            OSError: Reading fails or times out.
            ValueError: A received message is not valid JSON."""
        try:
            return self.sock.next_event(self.id)
        except WsClosed:
            raise StopIteration from None

    def __enter__(self) -> Subscription:
        """Enter a context that closes this subscription on exit.

        Returns:
            This Subscription instance."""
        return self

    def __exit__(self, *_) -> None:
        """Close this subscription when leaving a context.

        Args:
            *_: Context manager exception arguments, ignored.

        Returns:
            None; exceptions from the context are not suppressed.

        Raises:
            ValueError: An unsubscribe response is not valid JSON."""
        self.close()

    def close(self) -> None:
        """Unsubscribe and close the connection if this subscription owns it.

        Returns:
            None; node RPC, socket, and WebSocket closure errors are ignored.

        Raises:
            ValueError: An unsubscribe response is not valid JSON."""
        try:
            if not self.sock.ws.closed:
                self.sock.unsubscribe(self.id)
        except (WsClosed, OSError, RpcError):
            pass
        if self.owns_socket:
            self.sock.close()
