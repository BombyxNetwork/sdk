"""Encode and decode Bombyx addresses and derive chain and policy identifiers. Address text uses Bech32m with a network-specific prefix; raw addresses are 32 bytes and chain identifiers are 48 bytes. See the Address reference for the public encoding rules.

Attributes:
    NETWORKS: Supported network classes: ``main``, ``test``, and ``dev``.
    NETWORK_NAME: Base chain name for each network class.
    HRP: Address prefix for each network class: ``bx``, ``tbx``, and ``dbx``.
    POLICY_LEN: Single-key spending policy length in bytes, including its prefix.
    SIG_LEN: Signature length in bytes."""
from __future__ import annotations

import re

from ._bytes import Tag, fail, from_hex, tagged_hash, tagged_hash32

NETWORKS: tuple[str, ...] = ("main", "test", "dev")
NETWORK_NAME: dict[str, str] = {"main": "bombyx-mainnet", "test": "bombyx-testnet", "dev": "bombyx-devnet"}
HRP: dict[str, str] = {"main": "bx", "test": "tbx", "dev": "dbx"}

ALG_ML_DSA_65: int = 3
PUBKEY_LEN = 1952
POLICY_LEN: int = 2 + PUBKEY_LEN
SIG_LEN: int = 3309


def chain_id(name: str) -> bytes:
    """Derive a chain identifier from its full chain name.

    Args:
        name: Exact chain name reported by the node RPC or wallet API.

    Returns:
        The 48-byte domain-separated hash of the UTF-8 chain name."""
    return tagged_hash(Tag.CHAIN_ID, name.encode())


def network_of(name: str) -> str:
    """Identify the address network class for a chain name.

    Args:
        name: Full chain name; test and dev names may include a hyphenated suffix.

    Returns:
        ``main``, ``test``, or ``dev``; main requires exactly ``bombyx-mainnet``.

    Raises:
        BombyxError: If the name does not identify a supported network class."""
    if name == "bombyx-mainnet":
        return "main"
    for n in ("dev", "test"):
        if name == NETWORK_NAME[n] or name.startswith(NETWORK_NAME[n] + "-"):
            return n
    fail("network", f"unknown network class for {name!r}")


def check_policy(policy: bytes, what: str = "policy") -> None:
    if len(policy) != POLICY_LEN or policy[:2] != bytes([0x01, ALG_ML_DSA_65]):
        fail("format", f"{what}: policy must be 01 03 ‖ {PUBKEY_LEN}-byte key")


MAX_KEYS = 7
MAX_POLICY_LEN = 4 + MAX_KEYS * PUBKEY_LEN


def check_spend_policy(p: bytes, what: str = "policy"):
    """Validate a single-key or threshold spending policy.

    Args:
        p: Encoded policy bytes, including version and signature algorithm.
        what: Label used in validation error messages.

    Returns:
        ``None`` for single-key policies, or the required signature count and
        total key count for threshold policies.

    Raises:
        BombyxError: If the format, algorithm, length, threshold, key count,
            or strict public-key ordering is invalid.
    """
    if p[:1] == b"\x01":
        check_policy(p, what)
        return None
    if p[:1] != b"\x02" or len(p) < 4:
        fail("format", f"{what}: unknown policy version")
    m, n, alg = p[1], p[2], p[3]
    if alg != ALG_ML_DSA_65:
        fail("format", f"{what}: unknown signature algorithm {alg}")
    if not 2 <= n <= MAX_KEYS:
        fail("format", f"{what}: n must be 2..=7")
    if not 1 <= m <= n:
        fail("format", f"{what}: m must be 1..=n")
    if len(p) != 4 + n * PUBKEY_LEN:
        fail("format", f"{what}: threshold policy length {len(p)}")
    keys = [p[4 + i * PUBKEY_LEN:4 + (i + 1) * PUBKEY_LEN] for i in range(n)]
    if any(a >= b for a, b in zip(keys, keys[1:])):
        fail("format", f"{what}: keys must be strictly increasing")
    return m, n


def address_of_policy(policy: bytes) -> bytes:
    """Derive the raw address of a validated single-key or threshold spending policy.

    Args:
        policy: Encoded policy bytes, including the version and signature algorithm.

    Returns:
        The 32-byte domain-separated hash of the policy.

    Raises:
        BombyxError: If the policy has an unsupported format, invalid key count or
            threshold, incorrect length, or non-increasing threshold keys."""
    check_spend_policy(policy)
    return tagged_hash32(Tag.ADDRESS, policy)


_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
_BECH32M = 0x2BC830A3
_GEN = (0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)
_DATA_CHARS = 52


def _polymod(values) -> int:
    chk = 1
    for v in values:
        b = chk >> 25
        chk = (chk & 0x1FFFFFF) << 5 ^ v
        for i in range(5):
            if (b >> i) & 1:
                chk ^= _GEN[i]
    return chk


def _hrp_expand(hrp: str) -> list[int]:
    return [ord(x) >> 5 for x in hrp] + [0] + [ord(x) & 31 for x in hrp]


def address_to_text(net: str, addr: bytes) -> str:
    """Encode a raw address as lowercase Bech32m text for a network.

    Args:
        net: Network class: ``main``, ``test``, or ``dev``.
        addr: Raw 32-byte address.

    Returns:
        Address text with the network prefix and checksum.

    Raises:
        BombyxError: If the address is not exactly 32 bytes.
        KeyError: If ``net`` is not a supported network class."""
    if len(addr) != 32:
        fail("length", "address must be 32 bytes")
    hrp = HRP[net]
    acc = int.from_bytes(addr, "big") << 4
    data = [0] + [(acc >> (5 * (_DATA_CHARS - 1 - i))) & 31 for i in range(_DATA_CHARS)]
    pm = _polymod(_hrp_expand(hrp) + data + [0] * 6) ^ _BECH32M
    data += [(pm >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(_CHARSET[d] for d in data)


def address_from_text(text: str) -> tuple[str, bytes]:
    """Decode and validate Bech32m address text.

    Args:
        text: Address text, entirely lowercase or entirely uppercase.

    Returns:
        A pair containing the network class and the raw 32-byte address.

    Raises:
        BombyxError: If the text has invalid characters, mixed case, length,
            separator, checksum, network prefix, version, or padding."""
    if not isinstance(text, str):
        fail("charset", "not a string")
    if len(text) > 90:
        fail("length", "text longer than 90")
    if any(ord(c) < 33 or ord(c) > 126 for c in text):
        fail("charset", "invalid character")
    if text.lower() != text and text.upper() != text:
        fail("case", "mixed upper and lower case")
    s = text.lower()
    pos = s.rfind("1")
    if pos < 1 or pos + 7 > len(s):
        fail("separator", "missing separator, empty prefix or short checksum")
    hrp = s[:pos]
    if any(c not in _CHARSET for c in s[pos + 1:]):
        fail("charset", "invalid data character")
    data = [_CHARSET.index(c) for c in s[pos + 1:]]
    if _polymod(_hrp_expand(hrp) + data) != _BECH32M:
        fail("checksum", "Bech32m checksum mismatch")
    net = next((n for n in NETWORKS if HRP[n] == hrp), None)
    if net is None:
        fail("prefix", f"unknown prefix {hrp!r}")
    body = data[:-6]
    if not body or body[0] != 0:
        fail("version", "text version must be 0")
    if len(body) - 1 != _DATA_CHARS:
        fail("length", f"{len(body) - 1} data characters, expected {_DATA_CHARS}")
    acc = 0
    for d in body[1:]:
        acc = (acc << 5) | d
    if acc & 15:
        fail("padding", "non-zero padding bits")
    return net, (acc >> 4).to_bytes(32, "big")


_HEX64 = re.compile(r"[0-9a-f]{64}")


def parse_address(s: str, net: str) -> bytes:
    """Parse a raw hexadecimal address or network-matching Bech32m address text.

    Args:
        s: Exactly 64 lowercase hexadecimal digits or Bech32m address text.
        net: Expected network class for Bech32m input; hexadecimal input bypasses
            the network check.

    Returns:
        The raw 32-byte address.

    Raises:
        BombyxError: If address text is malformed or belongs to another network."""
    if isinstance(s, str) and _HEX64.fullmatch(s):
        return from_hex(s, 32)
    got, addr = address_from_text(s)
    if got != net:
        fail("prefix", f"address is for {got}, expected {net}")
    return addr
