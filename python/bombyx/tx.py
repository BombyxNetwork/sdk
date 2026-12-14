"""Encode transactions and outputs, derive identifiers, and build signing digests.

Transaction dictionaries use lowercase hexadecimal strings for hashes and byte
fields, decimal strings for unsigned 64-bit integers and amounts in atoms, and
None for absent options. One BOMX equals 100 000 000 atoms. Encoding validates
structure and witness format, but does not verify signatures or chain state."""
from __future__ import annotations

from ._bytes import Tag, fail, from_hex, le, tagged_hash
from .codec import OUTPUT, decode, decode_tx_value, encode, encode_tx_value


def encode_tx(tx: dict) -> bytes:
    """Encode a transaction dictionary, including all signing witnesses.

    Args:
        tx: Transaction dictionary with a ``kind`` of ``coinbase``, ``transfer``,
            ``order``, ``deploy``, or ``call``; amounts are decimal strings in atoms.

    Returns:
        Canonical full transaction bytes, including the version byte.

    Raises:
        BombyxError: If fields, ranges, witness formats, or size limits are invalid.

    Example::

        from bombyx import decode_tx, encode_tx
        tx = {"kind": "coinbase", "height": "1", "outputs": [
            {"value": "100000000", "lock": {"type": "pay", "address": "11" * 32}}
        ]}
        raw = encode_tx(tx)
        assert decode_tx(raw) == tx"""
    return encode_tx_value(tx)[0]


def encode_stripped(tx: dict) -> bytes:
    """Encode the transaction prefix used for its identifier and signing digest.

    Args:
        tx: Full transaction dictionary, including structurally valid witnesses;
            amounts are decimal strings in atoms.

    Returns:
        Versioned transaction bytes with all witnesses omitted.

    Raises:
        BombyxError: If the full transaction, including its witnesses, fails encoding."""
    return encode_tx_value(tx)[1]


def decode_tx(b: bytes | str) -> dict:
    """Decode a full transaction with strict format and size checks.

    Signature validity and multisignature key-index ordering are not checked.

    Args:
        b: Full transaction bytes or lowercase hexadecimal text.

    Returns:
        A transaction dictionary with hexadecimal byte fields and decimal strings
        for unsigned 64-bit integers and amounts in atoms.

    Raises:
        BombyxError: If the input has invalid hex, version, flags, tags, lengths,
            amounts, witness format, truncated data, or trailing bytes."""
    return decode_tx_value(from_hex(b, None, "tx") if isinstance(b, str) else b)[0]


def txid(tx: dict) -> str:
    """Compute the transaction identifier excluding witnesses.

    Args:
        tx: Full transaction dictionary, with amounts as decimal strings in atoms.

    Returns:
        The 48-byte transaction identifier as 96 lowercase hexadecimal characters.

    Raises:
        BombyxError: If the transaction or its witnesses cannot be encoded."""
    return tagged_hash(Tag.TX_ID, encode_stripped(tx)).hex()


def wtxid(tx: dict) -> str:
    """Compute the transaction identifier including witnesses.

    Args:
        tx: Full transaction dictionary, with amounts as decimal strings in atoms.

    Returns:
        The 48-byte witness transaction identifier as lowercase hexadecimal text.

    Raises:
        BombyxError: If the transaction or its witnesses cannot be encoded."""
    return tagged_hash(Tag.WTX_ID, encode_tx(tx)).hex()


def signed_inputs(tx: dict) -> list:
    """Select the transaction inputs that carry signing witnesses.

    Args:
        tx: Transaction dictionary containing ``kind`` and its input list.

    Returns:
        A new empty list for coinbase, the original ``inputs`` list for transfer,
        or the original ``funding`` list for other kinds; no validation is performed.

    Raises:
        KeyError: If kind or the selected input field is missing."""
    if tx["kind"] == "coinbase":
        return []
    return tx["inputs"] if tx["kind"] == "transfer" else tx["funding"]


def encode_output(o: dict) -> bytes:
    """Encode a transaction output containing an amount and a lock.

    Args:
        o: Dictionary with ``value`` as a decimal string in atoms and ``lock`` as
            a pay, bond, or escrow lock dictionary.

    Returns:
        Canonical output bytes without a transaction envelope.

    Raises:
        BombyxError: If the output fields, lock, amount, or byte fields are invalid."""
    return encode(OUTPUT, o, "output")


def decode_output(b: bytes | str) -> dict:
    """Decode one transaction output and reject trailing bytes.

    Args:
        b: Output bytes or lowercase hexadecimal text.

    Returns:
        A dictionary with ``value`` as a decimal string in atoms and a decoded lock.

    Raises:
        BombyxError: If hex, flags, lock tags, or amounts are invalid, or input is
            truncated or has trailing bytes."""
    return decode(OUTPUT, from_hex(b, None, "output") if isinstance(b, str) else b, "output")


def sighash(chain: bytes, tx: dict, spent: list, index: int) -> bytes:
    """Build the domain-separated digest signed by one transaction input.

    Args:
        chain: Chain identifier bytes, normally the 48-byte result of ``chain_id``;
            length is not checked here.
        tx: Full transaction dictionary, with amounts as decimal strings in atoms.
        spent: Spent output dictionaries in signing-input order, with atom amounts
            as decimal strings; must contain one output per signing input.
        index: Zero-based index of the input being signed.

    Returns:
        A 48-byte digest binding the chain, stripped transaction, all spent outputs,
        and input index.

    Raises:
        BombyxError: If counts differ, index is invalid, or encoding fails.
        KeyError: If the transaction lacks kind or its signing-input field."""
    n = len(signed_inputs(tx))
    if len(spent) != n:
        fail("format", f"spent: {len(spent)} outputs for {n} signed inputs")
    if type(index) is not int or not 0 <= index < n:
        fail("range", f"input index {index} out of range")
    return tagged_hash(Tag.SIGHASH, chain, encode_stripped(tx), le(n, 2), *map(encode_output, spent), le(index, 2))
