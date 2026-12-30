"""Check prepared wallet transactions against payment or contract intent before confirmation. These helpers decode transaction bytes, recompute the transaction identifier, check supplied spent-output ownership and accounting, and return integer atom totals; 1 BOMX equals 100 000 000 atoms. They do not verify signatures, authenticate spent outputs against node state, or verify ownership of the returned change address."""
from __future__ import annotations

from dataclasses import dataclass

from ._bytes import fail, from_hex
from .address import address_of_policy
from .contract import deploy_deposit
from .tx import decode_output, decode_tx, signed_inputs, txid


@dataclass
class Checked:
    """Hold a decoded transaction and the accounting derived by an intent check.

    Args:
        tx: Decoded transaction dictionary.
        txid: Recomputed transaction identifier as lowercase hex.
        spent: Decoded spent outputs supplied by the wallet API.
        inputs_total: Total supplied input value in integer atoms.
        paid: Payment recipient total in integer atoms; zero for contract checks.
        locked: Contract deposit in integer atoms; zero for payment checks.
        change: Change output total in integer atoms.
        change_address: Raw hexadecimal change address, or ``None`` without change.
        fee: Input total minus outputs and deposits, in integer atoms.

    Attributes:
        tx: Decoded transaction, with encoded amounts as decimal atom strings.
        txid: Recomputed transaction identifier.
        spent: Decoded spent outputs used for the check.
        inputs_total: Total input value in integer atoms.
        paid: Integer atoms paid to the intended recipient.
        locked: Integer atoms reserved for contract storage deposits.
        change: Integer atoms returned as change.
        change_address: Change destination; ownership is not checked here.
        fee: Calculated transaction fee in integer atoms."""
    tx: dict
    txid: str
    spent: list
    inputs_total: int
    paid: int
    locked: int
    change: int
    change_address: str | None
    fee: int


def _open(p: dict, kind: str):
    tx = decode_tx(from_hex(p["tx_hex"], None, "tx_hex"))
    if tx["kind"] != kind:
        fail("mismatch", f"transaction is a {tx['kind']}, expected {kind}")
    tid = txid(tx)
    if tid != p["txid"]:
        fail("mismatch", "txid does not match the transaction")
    ins = signed_inputs(tx)
    sh = p["spent_hex"]
    if not isinstance(sh, list) or len(sh) != len(ins):
        fail("mismatch", "spent outputs do not match the signed inputs")
    spent = [decode_output(h) for h in sh]
    total = 0
    for i, o in enumerate(spent):
        if o["lock"]["type"] not in ("pay", "timed"):
            fail("mismatch", f"input {i} does not spend a pay or timed output")
        if "policy" in ins[i] and address_of_policy(from_hex(ins[i]["policy"])).hex() != o["lock"]["address"]:
            fail("mismatch", f"input {i}: revealed policy does not own the spent output")
        total += int(o["value"])
    return tx, tid, spent, total


def _split(outputs: list, to: str | None):
    """Total paid to ``to``, and the rest (change). Change can go to only one address and cannot be a bond / escrow output."""
    paid = change = 0
    change_address = None
    for o in outputs:
        lock = o["lock"]
        if lock["type"] != "pay":
            fail("mismatch", f"unexpected {lock['type']} output")
        if lock["address"] == to:
            paid += int(o["value"])
        else:
            if change_address is not None and change_address != lock["address"]:
                fail("mismatch", "outputs pay more than one change address")
            change_address = lock["address"]
            change += int(o["value"])
    return paid, change, change_address


def _fee(total: int, outs: int, locked: int, max_fee: int | None) -> int:
    fee = total - outs - locked
    if fee < 0:
        fail("mismatch", "outputs exceed inputs")
    if max_fee is not None and fee > max_fee:
        fail("fee", f"fee {fee} exceeds the limit {max_fee}")
    return fee


def check_payment(p: dict, to: str, amount: int, max_fee: int | None = None) -> Checked:
    """Check that a prepared transfer pays the requested amount to one recipient.

    Args:
        p: Wallet preparation dictionary with ``tx_hex``, ``txid``, and ordered
            ``spent_hex`` outputs corresponding to the transaction's signed inputs.
        to: Recipient raw address as 64 lowercase hexadecimal digits.
        amount: Exact payment value in integer atoms.
        max_fee: Maximum calculated fee in integer atoms, or ``None`` for no cap.

    Returns:
        Decoded transaction and accounting; other outputs may pay one change
        address, whose ownership is not checked.

    Raises:
        BombyxError: If encoding, transaction kind or identifier, supplied spent
            outputs, recipient total, output locks, or accounting do not match,
            or the calculated fee exceeds ``max_fee``.
        KeyError: If required preparation or transaction fields are absent."""
    tx, tid, spent, total = _open(p, "transfer")
    paid, change, ca = _split(tx["outputs"], to)
    if paid != amount:
        fail("mismatch", f"pays {paid} to the recipient, expected {amount}")
    fee = _fee(total, paid + change, 0, max_fee)
    return Checked(tx, tid, spent, total, paid, 0, change, ca, fee)


def check_call(p: dict, program: str, accounts: list, data: str, deposit: dict | None = None,
               gas_limit: int | None = None, gas_price: int | None = None, max_fee: int | None = None) -> Checked:
    """Check that a prepared contract call matches the requested call and deposit.

    Args:
        p: Wallet preparation dictionary with ``tx_hex``, ``txid``, and ordered
            ``spent_hex`` outputs corresponding to the transaction's signed inputs.
        program: Expected program identifier as 64 lowercase hex digits.
        accounts: Ordered account dictionaries containing ``id`` and ``writable``.
        data: Expected instruction bytes as hexadecimal text; case is ignored.
        deposit: Expected zero-based ``account`` index and ``amount`` in integer atoms,
            or ``None`` to require no deposit.
        gas_limit: Expected gas-unit limit, or ``None`` to leave it unchecked.
        gas_price: Expected integer atoms per gas unit, or ``None`` to leave it
            unchecked.
        max_fee: Maximum calculated fee in integer atoms, or ``None`` for no cap.

    Returns:
        Decoded transaction and accounting with the deposit recorded as locked;
        outputs may pay one change address, whose ownership is not checked.

    Raises:
        BombyxError: If encoding, transaction identity, supplied spent outputs,
            call fields, deposit, output locks, or accounting do not match, or
            the calculated fee exceeds ``max_fee``.
        KeyError: If required preparation, account, or deposit fields are absent."""
    tx, tid, spent, total = _open(p, "call")
    c = tx["call"]
    same = (c["program"] == program and c["data"] == data.lower()
            and [(a["id"], a["writable"]) for a in c["accounts"]] == [(a["id"], a["writable"]) for a in accounts]
            and (gas_limit is None or int(c["gas_limit"]) == gas_limit)
            and (gas_price is None or int(c["gas_price"]) == gas_price))
    if not same:
        fail("mismatch", "call does not match the intent")
    got = c["deposit"]
    if (deposit is None) != (got is None) or (
            deposit is not None and (deposit["account"] != got["account"] or deposit["amount"] != int(got["amount"]))):
        fail("mismatch", "deposit does not match the intent")
    locked = int(got["amount"]) if got else 0
    _, change, ca = _split(tx["outputs"], None)
    fee = _fee(total, change, locked, max_fee)
    return Checked(tx, tid, spent, total, 0, locked, change, ca, fee)


def check_deploy(p: dict, code: str, max_fee: int | None = None, salt: str | None = None) -> Checked:
    """Check that a prepared deployment contains the requested program code.

    Args:
        p: Wallet preparation dictionary with ``tx_hex``, ``txid``, and ordered
            ``spent_hex`` outputs corresponding to the transaction's signed inputs.
        code: Expected program bytes as hexadecimal text; case is ignored.
        max_fee: Maximum calculated fee in integer atoms, or ``None`` for no cap.
        salt: Optional expected 32-byte salt as 64 hexadecimal digits.

    Returns:
        Decoded transaction and accounting, with code and metadata storage
        deposits recorded as locked. Outputs may pay one change address, whose
        ownership is not checked.

    Raises:
        BombyxError: If encoding, transaction identity, supplied spent outputs,
            code, salt, output locks, or accounting do not match, or the calculated fee
            exceeds ``max_fee``.
        KeyError: If required preparation or transaction fields are absent."""
    tx, tid, spent, total = _open(p, "deploy")
    if tx["code"] != code.lower():
        fail("mismatch", "code does not match the intent")
    if salt is not None:
        if not tx.get("salt") or tx["salt"]["salt"] != salt.lower():
            fail("mismatch", "salt does not match the intent")
    elif tx.get("salt") is not None:
        fail("mismatch", "unexpected salt on deployment")
    locked = deploy_deposit(len(tx["code"]) // 2)
    _, change, ca = _split(tx["outputs"], None)
    fee = _fee(total, change, locked, max_fee)
    return Checked(tx, tid, spent, total, 0, locked, change, ca, fee)
