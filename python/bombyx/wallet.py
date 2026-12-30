"""Access the wallet API for payments, contract transactions, and AI service order authorizations.

The wallet holds private keys and signs; this client checks transaction contents and wallet summaries before confirming high-level operations. Unless stated otherwise, JSON amounts are decimal strings in atoms, with 1 BOMX = 100 000 000 atoms; high-level amount parameters use integer atoms. See the Wallet API reference for response fields and server-side validation."""
from __future__ import annotations

import re
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass

from ._bytes import ATOMS_PER_BOMX, MAX_AMOUNT, fail, parse_dec
from ._http import JsonApi
from .address import address_to_text, chain_id, network_of, parse_address
from .auth import AuthFile, parse_auth_file
from .contract import program_id, salted_program_id
from .verify import Checked, check_call, check_deploy, check_payment


def format_bomx(atoms: int, fixed: bool = False) -> str:
    """Format integer atoms as decimal BOMX without floating-point arithmetic.

    One BOMX equals 100 000 000 atoms; format_bomx(150000000) returns "1.5".

    Args:
        atoms: Integer amount from zero through MAX_AMOUNT, inclusive.
        fixed: Whether to retain exactly eight fractional decimal places.

    Returns:
        BOMX text, with trailing fractional zeros removed unless fixed is True.

    Raises:
        BombyxError: atoms is not an integer in the supported amount range."""
    if type(atoms) is not int or not 0 <= atoms <= MAX_AMOUNT:
        fail("range", f"amount {atoms!r} is not an integer in 0..={MAX_AMOUNT}")
    whole, frac = divmod(atoms, ATOMS_PER_BOMX)
    f = f"{frac:08d}"
    if fixed:
        return f"{whole}.{f}"
    f = f.rstrip("0")
    return f"{whole}.{f}" if f else str(whole)


def _shown(p: dict, key: str, atoms: int) -> None:
    """The ``{atoms, bomx}`` shown by the wallet must match the checked amount."""
    v = p.get(key)
    if not isinstance(v, dict) or parse_dec(v.get("atoms"), key) != atoms or v.get("bomx") != format_bomx(atoms, True):
        fail("mismatch", f"wallet shows {key} {v!r}, transaction has {atoms} atoms")


def _addr(text, net: str, what: str) -> str:
    try:
        return parse_address(text, net).hex()
    except (ValueError, TypeError):
        fail("mismatch", f"wallet shows an invalid {what} {text!r}")


def _index(v) -> int:
    if type(v) is not int or not 0 <= v < 2**32:
        fail("range", "from_index must be an address index (0 <= i < 2^32)")
    return v


def _amount(v, what: str) -> int:
    if type(v) is not int or not 0 < v <= MAX_AMOUNT:
        fail("range", f"{what} must be an int in 1..={MAX_AMOUNT} atoms")
    return v


@dataclass
class SentTx:
    """Hold the result of a transaction checked and confirmed through the wallet.

    Args:
        txid: Confirmed transaction ID as 96 hexadecimal digits.
        checked: Locally checked transaction details with integer atom amounts.
        prepared: Original wallet prepare response.

    Attributes:
        txid: Confirmed transaction ID.
        checked: Checked transaction, fee, inputs, and outputs.
        prepared: Wallet preparation response, including its confirmation ID."""
    txid: str
    checked: Checked
    prepared: dict


@dataclass
class Authorized:
    """Hold a checked AI service order authorization and its signed message digest.

    The authorization signature is not cryptographically verified by this object.

    Args:
        file: Parsed authorization file.
        text: Original authorization file text.
        preview: Wallet preview checked against the request.
        message: Message digest for independent ML-DSA signature verification.

    Attributes:
        file: Parsed authorization kind, order, fields, policy, and signature.
        text: Original authorization file text.
        preview: Checked wallet authorization preview.
        message: Signed message digest as bytes."""
    file: AuthFile
    text: str
    preview: dict
    message: bytes


_AUTH_FIELDS = {
    "receipt": ("seq", "cumulative"),
    "batch": ("seq", "cumulative", "price", "deliver_by", "input"),
    "close": ("cumulative",),
    "start": (),
    "dispute": ("seq",),
}
_HEX96 = re.compile(r"[0-9a-f]{96}")


class Wallet(JsonApi):
    """Use the wallet API to prepare, check, and confirm signed operations.

    High-level methods check transaction contents or authorization fields before confirmation. An optional approve callback runs after those checks; a false result raises BombyxError without confirming.

    Attributes:
        base_url: Wallet API URL without a trailing slash.
        timeout: HTTP timeout in seconds.

    Example::

        import os
        from bombyx import Wallet

        wallet = Wallet("http://127.0.0.1:8091", os.environ["BOMBYX_WALLET_TOKEN"])
        balance = wallet.balance()"""

    def __init__(self, base_url: str, token: str, timeout: float = 60.0) -> None:
        """Configure a wallet API client without making a request.

        Args:
            base_url: Wallet HTTP service URL.
            token: Wallet session bearer token.
            timeout: HTTP timeout in seconds."""
        super().__init__(base_url, {"Authorization": f"Bearer {token}"}, timeout)
        self._net: tuple[str, str] | None = None

    @classmethod
    def from_url(cls, url: str, timeout: float = 60.0) -> "Wallet":
        """Create a client from a wallet URL containing its session token.

        Args:
            url: Wallet URL with a nonempty #token= fragment parameter; its path is discarded.
            timeout: HTTP timeout in seconds.

        Returns:
            A Wallet configured with the URL origin and token.

        Raises:
            ValueError: The URL is malformed or has no nonempty token fragment parameter."""
        u = urllib.parse.urlsplit(url)
        token = urllib.parse.parse_qs(u.fragment).get("token", [None])[0]
        if not token:
            raise ValueError("URL has no #token=")
        return cls(f"{u.scheme}://{u.netloc}", token, timeout)

    def status(self) -> dict:
        """Fetch wallet lock, network, and node-connection status.

        Returns:
            The wallet status dictionary.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._get("/api/status")
    def unlock(self, password: str) -> dict:
        """Request that the wallet unlock its keys.

        Args:
            password: Wallet encryption password.

        Returns:
            The wallet unlock response, normally {"locked": False}.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._post("/api/unlock", {"password": password})
    def lock(self) -> dict:
        """Request immediate wallet locking.

        Returns:
            The wallet API lock response.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._post("/api/lock")
    def balance(self) -> dict:
        """Fetch wallet balances.

        Returns:
            Total and per-address balance information from the wallet.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._get("/api/balance")
    def addresses(self) -> dict:
        """Fetch allocated wallet addresses.

        Returns:
            A dictionary containing addresses with their derivation indices.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._get("/api/addresses")
    def new_address(self) -> dict:
        """Allocate a new wallet address.

        Returns:
            The new address and its derivation index.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._post("/api/address/new")
    def history(self) -> dict:
        """Fetch the wallet transaction history.

        Returns:
            History from the explorer or the node, as returned by the wallet.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._get("/api/history")

    def send_prepare(self, to: str, amount: str, fee_atoms: int | None = None) -> dict:
        """Prepare a payment without local intent checks.

        Use send() to check the transaction and displayed amounts before confirmation.

        Args:
            to: Recipient address accepted by the wallet API.
            amount: Decimal BOMX text with at most eight fractional digits, not atoms.
            fee_atoms: Optional requested integer fee in atoms, converted to decimal text.

        Returns:
            The preparation response including the signed transaction, spent outputs, and summary.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        b = {"to": to, "amount": amount}
        if fee_atoms is not None:
            b["fee_atoms"] = str(fee_atoms)
        return self._post("/api/send/prepare", b)

    def send_confirm(self, id: str) -> dict:
        """Confirm a prepared payment without local intent checks.

        Args:
            id: One-time confirmation ID from send_prepare.

        Returns:
            The wallet confirmation response containing txid.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._post("/api/send/confirm", {"id": id})

    def orders(self) -> dict:
        """Fetch unfinished AI service orders involving wallet addresses.

        Returns:
            Order terms, roles, state, and signed records returned by the wallet.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._get("/api/orders")

    def authorize_prepare(self, order_id: str, req: dict) -> dict:
        """Prepare an AI service order authorization without local intent checks.

        Args:
            order_id: AI service order ID as 96 lowercase hexadecimal digits.
            req: Request with kind and its seq, cumulative, price, deliver_by, input, or role fields; cumulative and price use decimal atom strings.

        Returns:
            A confirmation ID, authorization preview, and expiry in seconds.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            BombyxError: order_id is not 96 lowercase hexadecimal digits."""
        return self._post(f"/api/order/{_seg96(order_id)}/authorize/prepare", req)

    def authorize_confirm(self, order_id: str, id: str) -> dict:
        """Sign a prepared AI service order authorization without local intent checks.

        Args:
            order_id: AI service order ID as 96 lowercase hexadecimal digits.
            id: One-time confirmation ID from authorize_prepare.

        Returns:
            Authorization file text and the wallet preview.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            BombyxError: order_id is not 96 lowercase hexadecimal digits."""
        return self._post(f"/api/order/{_seg96(order_id)}/authorize/confirm", {"id": id})

    def call_prepare(self, req: dict) -> dict:
        """Prepare a contract call without local intent checks.

        Args:
            req: Wallet API call request with program, accounts, data_hex, and optional deposit, gas_limit, gas_price, fee_atoms, or from_index; amount and fee fields use decimal atoms.

        Returns:
            The prepared signed transaction, spent outputs, summary, and simulation information.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._post("/api/contract/call/prepare", req)
    def deploy_prepare(self, req: dict) -> dict:
        """Prepare a contract deployment without local intent checks.

        Args:
            req: Wallet API deployment request with code_hex and optional fee_atoms as decimal atoms and from_index.

        Returns:
            The prepared signed transaction, spent outputs, program ID, and deposit summary.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._post("/api/contract/deploy/prepare", req)
    def call_confirm(self, id: str) -> dict:
        """Confirm a prepared contract call without local intent checks.

        Args:
            id: One-time confirmation ID from call_prepare.

        Returns:
            The wallet confirmation response containing txid.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._post("/api/contract/call/confirm", {"id": id})
    def deploy_confirm(self, id: str) -> dict:
        """Confirm a prepared deployment without local intent checks.

        Args:
            id: One-time confirmation ID from deploy_prepare.

        Returns:
            The wallet confirmation response containing txid.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._post("/api/contract/deploy/confirm", {"id": id})

    def bridge_pair(self, gateway: str, index: int, cap: int, ttl_secs: int | None = None) -> dict:
        """Create a limited gateway signing pairing for one wallet address.

        Args:
            gateway: Gateway identity accepted by the wallet API.
            index: Existing wallet address derivation index.
            cap: Positive integer spending allowance in atoms.
            ttl_secs: Optional lifetime in seconds; the wallet accepts 60..2592000.

        Returns:
            A pairing bearer token and pairing metadata.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            BombyxError: cap is not a positive integer within MAX_AMOUNT."""
        b = {"gateway": gateway, "index": index, "cap": str(_amount(cap, "cap"))}
        if ttl_secs is not None:
            b["ttl_secs"] = ttl_secs
        return self._post("/api/bridge/pair", b)

    def bridge_pairings(self) -> dict:
        """List active gateway signing pairings.

        Returns:
            A dictionary containing pairings with allowances in decimal atoms and expiry in seconds.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._get("/api/bridge/pairings")
    def bridge_unpair(self, id: str) -> dict:
        """Revoke a gateway pairing and its pending approval requests.

        Args:
            id: Pairing ID returned by the wallet.

        Returns:
            The wallet API revocation response.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._post("/api/bridge/unpair", {"id": id})
    def bridge_pending(self) -> dict:
        """List gateway requests awaiting approval.

        Returns:
            A dictionary containing pending requests, costs in decimal atoms, and ages in seconds.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._get("/api/bridge/pending")
    def bridge_approve(self, id: str, approve: bool) -> dict:
        """Approve or reject a pending gateway request.

        Args:
            id: Pending request ID.
            approve: Truthy to approve and execute, falsy to reject.

        Returns:
            A result of approved, rejected, or failed, with an optional error description.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON."""
        return self._post("/api/bridge/approve", {"id": id, "approve": bool(approve)})

    def network(self) -> tuple[str, str]:
        """Fetch and cache the wallet network identity.

        Returns:
            A pair of (full network name, short network name: main, test, or dev).

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            BombyxError: The wallet reports an unrecognized network.
            KeyError: The wallet status omits network."""
        if self._net is None:
            name = self.status()["network"]
            self._net = (name, network_of(name))
        return self._net

    def _common(self, p: dict, c: Checked, net: str) -> None:
        _shown(p, "fee", c.fee)
        _shown(p, "change", c.change)
        _shown(p, "inputs_total", c.inputs_total)
        if c.change_address is not None and _addr(p.get("change_address"), net, "change address") != c.change_address:
            fail("mismatch", "wallet shows a different change address")

    def _check_from(self, p: dict, c: Checked, net: str, index: int | None) -> None:
        """``from_index`` (fixed signing address): every coin spent is locked by this address, change returns to it, and the refund address (= signer) is this address.
        The address comes from the wallet's own ``/api/addresses``. This proves that only this address signs the transaction; that the wallet owns it is taken on trust."""
        if index is None:
            return
        if p.get("from_index") != index:
            fail("mismatch", "wallet shows a different from_index")
        a = next((x for x in self.addresses()["addresses"] if x["index"] == index), None)
        if a is None:
            fail("mismatch", "from_index is not a wallet address")
        want = _addr(a["address"], net, "from_index address")
        if not all(o["lock"].get("type") in ("pay", "timed") and o["lock"].get("address") == want for o in c.spent):
            fail("mismatch", "inputs are not all from from_index")
        if c.change_address is not None and c.change_address != want:
            fail("mismatch", "change does not go back to from_index")
        if _addr(p.get("refund_address"), net, "refund address") != want:
            fail("mismatch", "refund address is not from_index")

    def _finish(self, p: dict, c: Checked, approve, confirm) -> SentTx:
        if approve is not None and not approve(p, c):
            fail("declined", "not confirmed by the approve callback")
        got = confirm(p["id"]).get("txid")
        if got != c.txid:
            fail("mismatch", f"wallet confirmed txid {got}, verified {c.txid}")
        return SentTx(c.txid, c, p)

    def send(self, to: str, amount_atoms: int, fee_atoms: int | None = None, max_fee: int | None = None,
             approve: Callable[[dict, Checked], bool] | None = None) -> SentTx:
        """Check and confirm a payment to a specific recipient.

        The SDK decodes the transaction and checks amounts and policy ownership; it does not verify signatures or independently fetch spent outputs. Exceptions from approve propagate.

        Args:
            to: Recipient in network Bech32m form or as 64 hexadecimal digits.
            amount_atoms: Positive integer payment amount in atoms.
            fee_atoms: Optional exact requested integer transaction fee in atoms.
            max_fee: Optional maximum accepted integer transaction fee in atoms.
            approve: Optional callback (prepared, checked) -> bool; false declines confirmation.

        Returns:
            A SentTx with the confirmed transaction ID and local intent checks.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            BombyxError: An amount or address is invalid, transaction or preview checks fail, the fee exceeds max_fee, or approval is declined.
            KeyError: A required wallet response field is missing."""
        _amount(amount_atoms, "amount_atoms")
        _, net = self.network()
        to_raw = parse_address(to, net)
        to_hex = to_raw.hex()
        p = self.send_prepare(address_to_text(net, to_raw), format_bomx(amount_atoms), fee_atoms)
        c = check_payment(p, to_hex, amount_atoms, max_fee)
        if fee_atoms is not None and c.fee != fee_atoms:
            fail("mismatch", f"fee {c.fee} differs from the requested {fee_atoms}")
        _shown(p, "amount", c.paid)
        if _addr(p.get("to"), net, "recipient") != to_hex:
            fail("mismatch", "wallet shows a different recipient")
        self._common(p, c, net)
        return self._finish(p, c, approve, self.send_confirm)

    def call_contract(self, program: str, accounts: list, data_hex: str, deposit: dict | None = None,
                      gas_limit: int | None = None, gas_price: int | None = None, fee_atoms: int | None = None,
                      max_fee: int | None = None, approve: Callable[[dict, Checked], bool] | None = None,
                      from_index: int | None = None) -> SentTx:
        """Check and confirm a contract call prepared by the wallet.

        When fee_atoms is given, the verified fee must equal it; max_fee bounds the fee otherwise. Exceptions from approve propagate.

        Args:
            program: Program ID as 64 hexadecimal digits.
            accounts: Ordered dictionaries with id and writable fields.
            data_hex: Encoded instruction data as hexadecimal text.
            deposit: Optional {account, amount}, with a declared account index and positive integer atoms.
            gas_limit: Optional execution gas limit checked against the signed call.
            gas_price: Optional integer atoms per gas unit checked against the signed call.
            fee_atoms: Optional exact requested integer transaction fee in atoms.
            max_fee: Optional maximum accepted total integer fee in atoms.
            approve: Optional callback (prepared, checked) -> bool; false declines confirmation.
            from_index: Optional wallet address index in 0..2^32-1; checks inputs, change, and refund use that address.

        Returns:
            A SentTx containing the confirmed transaction and checked amounts.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            BombyxError: The deposit or index is invalid, transaction or preview checks fail, the fee differs from fee_atoms or exceeds max_fee, or approval is declined.
            KeyError: Required account, deposit, or wallet response fields are missing."""
        _, net = self.network()
        req = {"program": program, "accounts": [{"id": a["id"], "writable": bool(a["writable"])} for a in accounts],
               "data_hex": data_hex}
        if deposit is not None:
            req["deposit"] = {"account": deposit["account"], "amount": str(_amount(deposit["amount"], "deposit"))}
        for k, v in (("gas_limit", gas_limit), ("gas_price", gas_price)):
            if v is not None:
                req[k] = v
        if fee_atoms is not None:
            req["fee_atoms"] = str(fee_atoms)
        if from_index is not None:
            req["from_index"] = _index(from_index)
        p = self.call_prepare(req)
        c = check_call(p, program, accounts, data_hex, deposit, gas_limit, gas_price, max_fee)
        if fee_atoms is not None and c.fee != fee_atoms:
            fail("mismatch", f"fee {c.fee} differs from the requested {fee_atoms}")
        call = c.tx["call"]
        if (p.get("kind") != "call" or p.get("program") != call["program"] or p.get("data_hex") != call["data"]
                or p.get("gas_limit") != int(call["gas_limit"]) or p.get("gas_price") != int(call["gas_price"])):
            fail("mismatch", "wallet shows a different call")
        if p.get("accounts") != [{"id": a["id"], "writable": a["writable"]} for a in call["accounts"]]:
            fail("mismatch", "wallet shows different call accounts")
        p_dep, c_dep = p.get("deposit"), call["deposit"]
        if (p_dep is None) != (c_dep is None):
            fail("mismatch", "wallet shows a different deposit")
        if p_dep is not None and c_dep is not None:
            if p_dep.get("account") != c_dep["account"]:
                fail("mismatch", "wallet shows a different deposit account")
            _shown(p_dep, "amount", int(c_dep["amount"]))
        _shown(p, "locked", c.locked)
        self._common(p, c, net)
        self._check_from(p, c, net, from_index)
        return self._finish(p, c, approve, self.call_confirm)

    def deploy(self, code_hex: str, fee_atoms: int | None = None, max_fee: int | None = None,
               approve: Callable[[dict, Checked], bool] | None = None, from_index: int | None = None,
               salt: str | None = None) -> SentTx:
        """Check and confirm deployment of contract code.

        The expected program ID is program_id(txid, 0), or salted_program_id when salt is set. When fee_atoms is given, the verified fee must equal it; max_fee bounds the fee otherwise. Exceptions from approve propagate.

        Args:
            code_hex: Contract bytecode as hexadecimal text.
            fee_atoms: Optional exact requested integer transaction fee in atoms.
            max_fee: Optional maximum accepted total integer fee in atoms.
            approve: Optional callback (prepared, checked) -> bool; false declines confirmation.
            from_index: Optional wallet address index in 0..2^32-1; checks inputs, change, and refund use that address.
            salt: Optional 32-byte salt as 64 hex digits for deterministic deployment.

        Returns:
            A SentTx after checking the code, deposit, program ID, and wallet summary.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            BombyxError: The index is invalid, transaction or preview checks fail, the fee differs from fee_atoms or exceeds max_fee, or approval is declined.
            KeyError: A required wallet response field is missing."""
        _, net = self.network()
        req: dict = {"code_hex": code_hex}
        if salt is not None:
            req["salt"] = salt.lower()
        if fee_atoms is not None:
            req["fee_atoms"] = str(fee_atoms)
        if from_index is not None:
            req["from_index"] = _index(from_index)
        p = self.deploy_prepare(req)
        c = check_deploy(p, code_hex, max_fee, salt=salt)
        if fee_atoms is not None and c.fee != fee_atoms:
            fail("mismatch", f"fee {c.fee} differs from the requested {fee_atoms}")
        tx_salt = c.tx.get("salt")
        expected_prog = (salted_program_id(tx_salt["authority"], tx_salt["salt"], bytes.fromhex(c.tx["code"]))
                         if tx_salt else program_id(c.txid, 0))
        if (p.get("kind") != "deploy" or p.get("program_id") != expected_prog
                or p.get("code_bytes") != len(c.tx["code"]) // 2):
            fail("mismatch", "wallet shows a different deployment")
        _shown(p, "locked", c.locked)
        self._common(p, c, net)
        self._check_from(p, c, net, from_index)
        return self._finish(p, c, approve, self.deploy_confirm)

    def authorize(self, order_id: str, kind: str, approve: Callable[[dict, dict], bool] | None = None,
                  **req: str | int) -> Authorized:
        """Check and sign an AI service order authorization through the wallet.

        Checks bind the authorization to the request and wallet signer policy; ML-DSA signatures are not verified. Exceptions from approve propagate.

        Example::

            order = wallet.orders()["orders"][0]
            authorization = wallet.authorize(
                order["order_id"], "receipt", seq=1, cumulative="1000000"
            )
            authorization_text = authorization.text

        Args:
            order_id: AI service order ID as 96 lowercase hexadecimal digits.
            kind: receipt, batch (preauthorization), close, start, or dispute.
            approve: Optional callback (prepared, preview) -> bool; false declines signing.
            **req: Authorization fields: seq, cumulative, price, deliver_by, input, or role as required by kind; cumulative and price accept integer atoms or decimal atom strings. deliver_by is a block height; role is customer or provider.

        Returns:
            An Authorized containing checked file fields and the message digest for independent signature verification.

        Raises:
            ApiError: The wallet API rejects the request.
            OSError: The connection fails or times out.
            ValueError: The response is not valid JSON.
            BombyxError: The kind or order ID is invalid, preview/file checks fail, the signer is not a wallet address, or approval is declined.
            KeyError: A required authorization or wallet response field is missing."""
        if kind not in _AUTH_FIELDS:
            fail("format", f"kind must be one of {', '.join(_AUTH_FIELDS)}")
        _seg96(order_id)
        name, net = self.network()
        body = {"kind": kind, **{k: (str(v) if k in ("cumulative", "price") else v) for k, v in req.items()}}
        p = self.authorize_prepare(order_id, body)
        pv = p.get("preview")
        if not isinstance(pv, dict) or pv.get("order") != order_id or pv.get("kind") != kind:
            fail("mismatch", "preview is for a different order or kind")
        for k, v in body.items():
            if k != "kind" and pv.get(k) != v:
                fail("mismatch", f"preview {k} {pv.get(k)!r} differs from the request {v!r}")
        signer = pv.get("signer")
        mine = {_addr(a["address"], net, "address") for a in self.addresses()["addresses"]}
        if signer not in mine:
            fail("mismatch", "preview signer is not an address of this wallet")
        if approve is not None and not approve(p, pv):
            fail("declined", "not confirmed by the approve callback")
        r = self.authorize_confirm(order_id, p["id"])
        if r.get("preview") != pv:
            fail("mismatch", "confirmed preview differs from the prepared one")
        fields = {k: str(pv[k]) for k in _AUTH_FIELDS[kind]}
        if kind == "start":
            fields["party"] = pv.get("role")
        af = parse_auth_file(r["auth"])
        msg = af.check(chain_id(name), signer, order_id, kind, fields)
        return Authorized(af, r["auth"], pv, msg)


def _seg96(order_id: str) -> str:
    if not isinstance(order_id, str) or not _HEX96.fullmatch(order_id):
        fail("format", "order_id must be 96 lowercase hex")
    return order_id


__all__ = ["Wallet", "SentTx", "Authorized", "format_bomx"]
