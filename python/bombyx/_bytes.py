"""Provide byte parsing, integer limits, and domain-separated hashing for Bombyx.

Amounts use atoms, with 1 BOMX = 100 000 000 atoms. Public helpers raise
BombyxError for explicit format and range checks.

Attributes:
    U64_MAX: Largest unsigned 64-bit integer, 18 446 744 073 709 551 615.
    MAX_AMOUNT: Largest encoded amount, 100 000 000 000 000 000 integer atoms.
    ATOMS_PER_BOMX: Number of atoms in one BOMX, 100 000 000."""
from __future__ import annotations

import hashlib
import re


class BombyxError(ValueError):
    """Report a failed SDK format, range, or consistency check.

    Attributes:
        code: Machine-readable reason, such as ``format``, ``range``, or ``mismatch``.
            The exception text is ``code: detail``."""

    def __init__(self, code: str, detail: str) -> None:
        """Create a validation error with a reason code and explanation.

        Args:
            code: Machine-readable reason code.
            detail: Human-readable explanation of the failed check."""
        super().__init__(f"{code}: {detail}")
        self.code = code


def fail(code: str, detail: str):
    raise BombyxError(code, detail)


U64_MAX: int = (1 << 64) - 1
MAX_AMOUNT: int = 1_000_000_000 * 100_000_000
ATOMS_PER_BOMX: int = 100_000_000

_LOWER_HEX = re.compile(r"[0-9a-f]*")
_DEC = re.compile(r"0|[1-9][0-9]*")


def from_hex(s: str, n: int | None = None, what: str = "hex") -> bytes:
    """Parse strictly lowercase, even-length hexadecimal text into bytes.

    Args:
        s: Hexadecimal text without a prefix; an empty string is permitted.
        n: Required decoded length in bytes, or None for any length.
        what: Field label included in validation errors.

    Returns:
        Decoded bytes.

    Raises:
        BombyxError: If s is not lowercase hexadecimal text or its length differs
            from n."""
    if not isinstance(s, str) or len(s) % 2 or not _LOWER_HEX.fullmatch(s):
        fail("format", f"{what}: not lowercase hex")
    b = bytes.fromhex(s)
    if n is not None and len(b) != n:
        fail("format", f"{what}: {len(b)} bytes, expected {n}")
    return b


def le(v: int, w: int) -> bytes:
    if not isinstance(v, int) or isinstance(v, bool) or not 0 <= v < 1 << (8 * w):
        fail("range", f"{v!r} does not fit {w} bytes")
    return v.to_bytes(w, "little")


def parse_dec(s, what: str = "u64", maximum: int = U64_MAX) -> int:
    """Canonical decimal string (unsigned, no leading zeros, ≤ maximum)."""
    if not isinstance(s, str) or not _DEC.fullmatch(s):
        fail("decimal", f"{what}: {s!r} is not a canonical decimal string")
    v = int(s)
    if v > maximum:
        fail("range", f"{what}: {v} exceeds {maximum}")
    return v


def tagged_hash(tag: str, *data: bytes) -> bytes:
    """Compute a SHA-384 digest prefixed by a length-delimited domain tag.

    Args:
        tag: UTF-8 domain tag, at most 255 encoded bytes.
        *data: Byte chunks concatenated after the one-byte tag length and tag.

    Returns:
        The 48-byte digest.

    Raises:
        BombyxError: If the encoded tag exceeds 255 bytes.
        TypeError: If a data chunk is not bytes-like."""
    t = tag.encode()
    if len(t) > 255:
        fail("range", "tag longer than 255 bytes")
    h = hashlib.sha384(bytes([len(t)]) + t)
    for d in data:
        h.update(d)
    return h.digest()


def tagged_hash32(tag: str, *data: bytes) -> bytes:
    """Compute a SHA-256 digest prefixed by a length-delimited domain tag.

    Addresses, program IDs and program-derived account IDs use this hash.

    Args:
        tag: UTF-8 domain tag, at most 255 encoded bytes.
        *data: Byte chunks concatenated after the one-byte tag length and tag.

    Returns:
        The 32-byte digest.

    Raises:
        BombyxError: If the encoded tag exceeds 255 bytes.
        TypeError: If a data chunk is not bytes-like."""
    t = tag.encode()
    if len(t) > 255:
        fail("range", "tag longer than 255 bytes")
    h = hashlib.sha256(bytes([len(t)]) + t)
    for d in data:
        h.update(d)
    return h.digest()


class Tag:
    """Name the domain tags used by Bombyx hashes.

    Attributes:
        CHAIN_ID: Network chain identifier.
        ADDRESS: Spend-policy address.
        TX_ID: Transaction identifier excluding witnesses.
        WTX_ID: Transaction identifier including witnesses.
        SIGHASH: Transaction input signature digest.
        ORDER_ID: AI service order identifier.
        ORDER_MSG: AI service order authorization digest.
        RECEIPT: Receipt commitment.
        LOADER: Contract loader identifier.
        PROGRAM_META: Program metadata account identifier.
        PROGRAM: Deployed program identifier.
        PROGRAM_SALTED: Deterministic (salted) program identifier.
        SYSTEM_PROGRAM: System program identifier preset in the genesis state.
        PDA: Program-derived account identifier."""

    CHAIN_ID: str = "bombyx/v1/chain-id"
    ADDRESS: str = "bombyx/v1/address32"
    TX_ID: str = "bombyx/v1/tx-id"
    WTX_ID: str = "bombyx/v1/wtx-id"
    SIGHASH: str = "bombyx/v1/sighash"
    ORDER_ID: str = "bombyx/v1/order-id"
    ORDER_MSG: str = "bombyx/v1/order-msg"
    RECEIPT: str = "bombyx/v1/receipt"
    LOADER: str = "bombyx/v1/loader32"
    PROGRAM_META: str = "bombyx/v1/program-meta32"
    PROGRAM: str = "bombyx/v1/program32"
    PROGRAM_SALTED: str = "bombyx/v1/program-salted32"
    SYSTEM_PROGRAM: str = "bombyx/v1/system-program32"
    PDA: str = "bombyx/v1/pda32"


class Reader:
    """Sequential reader. Reading past the end is an error; ``finish`` rejects trailing bytes."""

    def __init__(self, b: bytes):
        self.b, self.pos = b, 0

    def take(self, n: int) -> bytes:
        if self.pos + n > len(self.b):
            fail("decode", "unexpected end of input")
        self.pos += n
        return self.b[self.pos - n:self.pos]

    def uint(self, w: int) -> int:
        return int.from_bytes(self.take(w), "little")

    def finish(self) -> None:
        if self.pos != len(self.b):
            fail("decode", f"{len(self.b) - self.pos} trailing bytes")
