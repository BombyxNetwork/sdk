"""Encode AI service order terms, authorization digests, and portable authorization files.

Amounts are canonical decimal strings in atoms; 1 BOMX = 100 000 000
atoms. Hashes and authorization bytes use lowercase hexadecimal. These
helpers validate encodings and expected signers, but do not sign messages
or verify signatures. See the AI service order reference for field semantics.

Attributes:
    AUTH_KINDS: Supported authorization kinds: receipt, batch, close, start,
        avail, dispute, and ruling."""
from __future__ import annotations

from dataclasses import dataclass

from ._bytes import MAX_AMOUNT, U64_MAX, Tag, fail, from_hex, le, parse_dec, tagged_hash
from .address import POLICY_LEN, SIG_LEN, address_of_policy
from .codec import AUTH, PREV, TERMS, decode, encode


def order_id(terms: dict, first_input: dict) -> str:
    """Derive the ID of an AI service order from its terms and first funding input.

    Args:
        terms: Order terms accepted by ``encode_terms``.
        first_input: Previous output with a 48-byte hex ``txid`` and integer
            ``index`` in the unsigned 16-bit range.

    Returns:
        The 48-byte order ID as lowercase hexadecimal.

    Raises:
        BombyxError: If fields are missing, unexpected, malformed, or out of range."""
    return tagged_hash(Tag.ORDER_ID, encode(TERMS, terms, "terms"), encode(PREV, first_input, "first_input")).hex()


def encode_terms(t: dict) -> bytes:
    """Encode the terms of an AI service order in canonical binary form.

    Args:
        t: Mapping with 32-byte hex customer, provider, gateway, and arbitrator
            addresses; decimal-string budget, bond_required, dispute_deposit,
            and max_penalty in atoms; and integer challenge_blocks,
            review_blocks, and arb_blocks durations in blocks.

    Returns:
        Encoded terms as bytes.

    Raises:
        BombyxError: If keys, encodings, or numeric ranges are invalid."""
    return encode(TERMS, t, "terms")


def decode_terms(b: bytes) -> dict:
    """Decode AI service order terms and reject trailing bytes.

    Args:
        b: Canonical binary order terms.

    Returns:
        Terms mapping with lowercase hex addresses, decimal-string amounts in
        atoms, and integer durations in blocks.

    Raises:
        BombyxError: If input is truncated, has trailing bytes, or contains an
            amount exceeding ``MAX_AMOUNT``."""
    return decode(TERMS, b, "terms")


_KINDS = {
    "receipt": (None, [("seq", "u64"), ("cumulative", "amt")]),
    "checkpoint": (b"P", [("seq", "u64"), ("cumulative", "amt")]),
    "challenge": (b"H", [("seq", "u64"), ("cumulative", "amt")]),
    "batch": (b"B", [("seq", "u64"), ("cumulative", "amt"), ("price", "amt"), ("deliver_by", "u64"), ("input", "hash")]),
    "close": (b"C", [("cumulative", "amt")]),
    "start": (b"S", [("party", "party")]),
    "avail": (b"A", [("seq", "u64"), ("result", "hash")]),
    "deliver": (b"L", [("seq", "u64"), ("cumulative", "amt"), ("price", "amt"), ("deliver_by", "u64"), ("input", "hash"), ("result", "hash")]),
    "dispute": (b"D", [("seq", "u64")]),
    "ruling": (b"R", [("seq", "u64"), ("for_provider", "flag"), ("penalty", "amt")]),
}
AUTH_KINDS: tuple[str, ...] = tuple(_KINDS)


def auth_message(chain: bytes, order: str, kind: str, fields: dict) -> bytes:
    """Compute the 48-byte digest signed by an AI service order authorization.

    Args:
        chain: Chain ID bytes, normally the 48-byte result of ``chain_id``.
        order: Order ID as 48-byte lowercase hexadecimal.
        kind: One of ``AUTH_KINDS``.
        fields: Exact fields for the kind, all as strings: receipt takes seq
            and cumulative; batch takes seq, cumulative, price, deliver_by,
            and input; close takes cumulative; start takes party; avail takes
            seq and result; dispute takes seq; ruling takes seq, for_provider,
            and penalty. Amounts are decimal atoms, seq is an unsigned decimal
            sequence number, deliver_by is a decimal block height, input and
            result are 48-byte hex commitments, for_provider is "0" or "1",
            and party is "customer" or "provider". The start party is validated
            but is not included in the digest.

    Returns:
        Domain-separated message digest as bytes, ready for a signer.

    Raises:
        BombyxError: If kind, field names, field values, or order encoding are
            invalid. The chain ID length is not checked.

    Example::

        from bombyx import auth_message, chain_id

        digest = auth_message(
            chain_id("bombyx-testnet"), "ab" * 48, "receipt",
            {"seq": "1", "cumulative": "100000000"},
        )"""
    if kind not in _KINDS:
        fail("format", f"unknown authorization kind {kind!r}")
    tag, spec = _KINDS[kind]
    if kind == "start" and isinstance(fields, dict) and ("seq" in fields or "cumulative" in fields):
        if fields.get("party") != "provider":
            fail("format", "start receipt fields are only valid for provider")
        spec = [("party", "party"), ("seq", "u64"), ("cumulative", "amt")]
    elif kind == "deliver" and isinstance(fields, dict) and ("receipt_seq" in fields or "receipt_cumulative" in fields):
        spec = [("seq", "u64"), ("cumulative", "amt"), ("price", "amt"), ("deliver_by", "u64"), ("input", "hash"), ("result", "hash"), ("receipt_seq", "u64"), ("receipt_cumulative", "amt")]
    names = [n for n, _ in spec]
    if not isinstance(fields, dict) or set(fields) != set(names):
        fail("format", f"{kind} fields: expected {','.join(names)}")
    body = b""
    for n, t in spec:
        v = fields[n]
        if t in ("u64", "amt"):
            body += le(parse_dec(v, n, MAX_AMOUNT if t == "amt" else U64_MAX), 8)
        elif t == "hash":
            body += from_hex(v, 48, n)
        elif t == "flag":
            if v not in ("0", "1"):
                fail("format", f"{n}: {v!r} is not 0/1")
            body += bytes([int(v)])
        elif v not in ("customer", "provider"):
            fail("format", f"party: {v!r}")
    o = from_hex(order, 48, "order")
    if tag is None:
        return tagged_hash(Tag.RECEIPT, chain, o, body)
    return tagged_hash(Tag.ORDER_MSG, chain, o, tag, body)


def encode_auth(a: dict) -> bytes:
    """Encode a single-key policy and signature as an order authorization.

    Args:
        a: Mapping containing only ``policy`` and ``signature`` as lowercase
            hex; the policy is 1 954 bytes starting with 0103 and the
            signature is 3 309 bytes.

    Returns:
        Length-prefixed policy bytes followed by length-prefixed signature bytes.

    Raises:
        BombyxError: If fields, hex, policy prefix, or lengths are invalid."""
    return encode(AUTH, a, "auth")


def decode_auth(b: bytes | str) -> dict:
    """Decode a single-key order authorization without verifying its signature.

    Args:
        b: Binary authorization or its lowercase hexadecimal representation.

    Returns:
        Mapping with lowercase hex ``policy`` and ``signature`` fields.

    Raises:
        BombyxError: If hex, policy prefix, lengths, or binary encoding are
            invalid, including truncated input or trailing bytes."""
    return decode(AUTH, from_hex(b, None, "auth") if isinstance(b, str) else b, "auth")


def auth_signer(a: dict) -> str:
    """Derive the address hash of an authorization's single-key policy.

    Args:
        a: Authorization mapping containing a 1 954-byte lowercase hex policy;
            the signature is not examined.

    Returns:
        The signer's 32-byte address hash as lowercase hexadecimal.

    Raises:
        KeyError: If ``policy`` is missing.
        BombyxError: If the policy hex, length, or prefix is invalid."""
    return address_of_policy(from_hex(a["policy"], POLICY_LEN, "policy")).hex()


@dataclass
class AuthFile:
    """Hold an AI service order authorization and the fields it authorizes.

    Args:
        kind: Authorization kind from ``AUTH_KINDS``.
        order: Order ID as 48-byte lowercase hexadecimal.
        fields: Kind-specific string fields accepted by ``auth_message``;
            amounts are decimal atoms.
        auth: Mapping containing lowercase hex policy and signature.

    Attributes:
        kind: Authorization kind; construction does not validate it.
        order: ID of the authorized AI service order.
        fields: Message fields, excluding kind, order, and auth.
        auth: Policy and signature associated with the message."""
    kind: str
    order: str
    fields: dict
    auth: dict

    def format(self) -> str:
        """Serialize this authorization to newline-terminated ``bombyx-auth v1`` text.

        Fields are ordered by their UTF-8 key bytes; kind, order, and field values
        are emitted without message validation.

        Returns:
            File contents with header, kind, order, sorted fields, and encoded auth.

        Raises:
            BombyxError: If the authorization policy or signature cannot be encoded."""
        keys = sorted(self.fields, key=lambda k: k.encode())
        return (f"{_HEADER}\nkind {self.kind}\norder {self.order}\n"
                + "".join(f"{k} {self.fields[k]}\n" for k in keys)
                + f"auth {encode_auth(self.auth).hex()}\n")

    def check(self, chain: bytes, signer: str, order: str, kind: str, fields: dict) -> bytes:
        """Check the requested fields and signer, then return the message digest.

        This checks policy ownership, not cryptographic signature validity.

        Args:
            chain: Chain ID bytes used in the digest.
            signer: Expected signer's 32-byte lowercase hex address hash.
            order: Expected 48-byte lowercase hex order ID.
            kind: Expected authorization kind.
            fields: Expected kind-specific string fields; amounts are decimal atoms.

        Returns:
            The 48-byte digest for independent signature verification.

        Raises:
            BombyxError: If kind, order, fields, or signer differ, or message or
                policy encoding is invalid.
            KeyError: If this authorization has no policy."""
        if self.kind != kind or self.order != order or self.fields != fields:
            fail("mismatch", f"authorization does not match the request ({self.kind} vs {kind})")
        if auth_signer(self.auth) != signer:
            fail("mismatch", "authorization policy does not belong to the signer")
        return auth_message(chain, order, kind, fields)


_HEADER = "bombyx-auth v1"


def parse_auth_file(text: str) -> AuthFile:
    """Parse and validate a ``bombyx-auth v1`` authorization file.

    Args:
        text: File contents with the header first and one space-separated key
            and value per remaining line. Keys may be reordered but not repeated;
            LF and CRLF line endings are accepted.

    Returns:
        An ``AuthFile`` with validated fields and authorization encoding;
        signature validity is not checked.

    Raises:
        BombyxError: If the header, line format, key set, kind, values, order ID,
            policy, or signature encoding is invalid."""
    lines = [ln[:-1] if ln.endswith("\r") else ln for ln in text.split("\n")]
    if lines and lines[-1] == "":
        lines.pop()
    if not lines or lines[0] != _HEADER:
        fail("format", "not a bombyx authorization file")
    kv: dict = {}
    for ln in lines[1:]:
        k, sep, v = ln.partition(" ")
        if not sep:
            fail("format", f"bad line {ln[:40]!r}")
        if k in kv:
            fail("format", f"duplicate key {k}")
        kv[k] = v
    for k in ("kind", "order", "auth"):
        if k not in kv:
            fail("format", f"missing {k}")
    kind, order, ab = kv.pop("kind"), kv.pop("order"), kv.pop("auth")
    if kind not in _KINDS:
        fail("format", f"unknown authorization kind {kind!r}")
    from_hex(order, 48, "order")
    auth = decode_auth(from_hex(ab, 8 + POLICY_LEN + SIG_LEN, "auth"))
    auth_message(bytes(48), order, kind, kv)
    return AuthFile(kind, order, kv, auth)
