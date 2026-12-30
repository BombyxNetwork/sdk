"""Parse contract IDLs, encode instructions, decode events, derive account identifiers, and calculate storage deposits. IDLs describe instruction arguments, account permissions, event fields, and named program errors; see the Contract IDL reference. Deposit helpers return integer atoms, where 1 BOMX equals 100 000 000 atoms.

Attributes:
    SYSTEM_PROGRAMS: IDs of the system programs preset in the genesis state, keyed by name: BRC-1 tokens, multisig
        vaults, escrow offers, Merkle airdrops and Wrapped BOMX.
"""
from __future__ import annotations

import json
import re
import unicodedata
from dataclasses import dataclass, field

from ._bytes import Tag, fail, from_hex, le, tagged_hash32
from .address import parse_address

_MAX_LEN, _MAX_NAME, _MAX_BYTES, _MAX_ARRAY = 16 * 1024, 64, 255, 8192
_TOPIC_LEN, _MAX_EVENT_DATA, _CUSTOM_BASE = 8, 1024, 100
MAX_SEEDS, MAX_SEED_LEN = 16, 32
ACCOUNT_OVERHEAD_BYTES, STORAGE_ATOMS_PER_BYTE = 400, 1_000
_FIXED = {"u8": 1, "u16": 2, "u32": 4, "u64": 8, "bool": 1, "id": 32}
_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_PKG = re.compile(r"[A-Za-z0-9._+-]+")
_DEC = re.compile(r"0|[1-9][0-9]*")


def min_balance(length: int) -> int:
    """Calculate the storage deposit for an account data length.

    Args:
        length: Account data length in bytes, as a nonnegative integer.

    Returns:
        Integer atoms equal to ``(400 + length) * 1000``.

    Raises:
        BombyxError: length is negative or not an integer."""
    if isinstance(length, bool) or not isinstance(length, int) or length < 0:
        fail("range", "length must be a nonnegative integer")
    return (ACCOUNT_OVERHEAD_BYTES + length) * STORAGE_ATOMS_PER_BYTE


PROGRAM_META_HEADER = 33


def deploy_deposit(code_len: int) -> int:
    """Calculate the combined storage deposits for program code and its metadata.

    Args:
        code_len: Program code length in bytes, as a nonnegative integer.

    Returns:
        Integer atoms for the code account and a 33-byte metadata account.

    Raises:
        BombyxError: code_len is negative or not an integer."""
    return min_balance(code_len) + min_balance(PROGRAM_META_HEADER)


@dataclass(frozen=True)
class IdlType:
    """Describe an IDL value type and its encoded size constraint.

    Args:
        t: Type name: ``u8``, ``u16``, ``u32``, ``u64``, ``bool``, ``id``,
            ``bytes``, or ``array``; construction does not validate the name.
        n: Maximum byte length for ``bytes`` or exact byte length for ``array``;
            ignored for other types.

    Attributes:
        t: IDL type name.
        n: Byte length constraint for ``bytes`` or ``array``."""
    t: str
    n: int = 0

    def fixed_len(self) -> int | None:
        """Return the encoded byte width when this type has a fixed size.

        Returns:
            The fixed byte width, or ``None`` for a length-prefixed ``bytes`` value.

        Raises:
            KeyError: If the type name is unsupported."""
        return None if self.t == "bytes" else self.n if self.t == "array" else _FIXED[self.t]


BUILTIN_ERRORS: dict[int, str] = {
    1: "BAD_INSTRUCTION",
    2: "MISSING_SIGNER",
    3: "WRONG_ACCOUNT",
    4: "ALREADY_INITIALIZED",
    5: "INSUFFICIENT",
    6: "OVERFLOW",
    7: "NOT_WRITABLE",
    8: "BAD_TIMING",
    9: "BAD_ARGUMENT",
    10: "BUFFER_FULL",
}


def error_name(idl: Idl | None, code: int) -> str | None:
    """Look up a contract custom or built-in SDK error name by numeric code."""
    if idl is not None:
        found = next((e["name"] for e in idl.errors if e["code"] == code), None)
        if found is not None:
            return found
    return BUILTIN_ERRORS.get(code)


@dataclass
class Idl:
    """Hold a contract interface description without validating constructor inputs.

    Args:
        name: Contract package name.
        version: Contract package version.
        instructions: Instruction dictionaries with ``tag``, ``name``, ``accounts``
            (name, writable, signer), and ``args`` (name, IdlType pairs).
        events: Event dictionaries with ``name``, hexadecimal ``topic``, and
            ``fields`` (name, IdlType pairs).
        errors: Program error dictionaries with ``name`` and integer ``code``.
        accounts: State dictionaries with ``name``, ``tag`` (int or None),
            ``trailing``, and ``fields`` (name, IdlType pairs); empty for format 1.

    Attributes:
        name: Contract package name.
        version: Contract package version.
        instructions: Instructions and their account and argument definitions.
        events: Event topics and ordered field definitions.
        errors: Named program error codes.
        accounts: Account data layouts declared with ``#[state]``."""
    name: str
    version: str
    instructions: list
    events: list
    errors: list
    accounts: list = field(default_factory=list)

    def error_name(self, code: int) -> str | None:
        """Find the first named program or built-in SDK error with the given code.

        Args:
            code: Integer program error code to look up.

        Returns:
            The matching error name, or ``None`` when the code is absent."""
        return error_name(self, code)


def _type(s) -> IdlType:
    if not isinstance(s, str):
        fail("idl", "type must be a string")
    if s in _FIXED:
        return IdlType(s)
    for p, mx in (("bytes", _MAX_BYTES), ("array", _MAX_ARRAY)):
        if s.startswith(p + "(") and s.endswith(")"):
            n = s[len(p) + 1:-1]
            if not _DEC.fullmatch(n) or not 1 <= int(n) <= mx:
                fail("idl", f"type {s!r}: N out of range")
            return IdlType(p, int(n))
    fail("idl", f"unknown type {s!r}")


def _ident(s) -> bool:
    return isinstance(s, str) and 0 < len(s) <= _MAX_NAME and s.isascii() and bool(_IDENT.fullmatch(s))


def _pkg(s) -> bool:
    return isinstance(s, str) and 0 < len(s) <= _MAX_NAME and s.isascii() and bool(_PKG.fullmatch(s))


def _obj(v, keys, what) -> dict:
    if not isinstance(v, dict) or set(v) != set(keys):
        fail("idl", f"{what}: expected exactly the keys {', '.join(keys)}")
    return v


def _arr(o, k, what) -> list:
    if not isinstance(o[k], list):
        fail("idl", f"{what}.{k}: expected an array")
    return o[k]


def _bool(o, k, what) -> bool:
    if type(o[k]) is not bool:
        fail("idl", f"{what}.{k}: expected a boolean")
    return o[k]


def _name(o, what) -> str:
    if not _ident(o["name"]):
        fail("idl", f"{what}: invalid name {o['name']!r}")
    return o["name"]


def _unique(xs, what):
    if len(set(xs)) != len(xs):
        fail("idl", f"{what}: duplicate")


def _fields(v, what):
    return [(_name(_obj(x, ("name", "type"), what), what), _type(x["type"])) for x in v]


def _int(v) -> bool:
    return type(v) is int


def parse_idl(text: str) -> Idl:
    """Parse and validate a contract IDL JSON document in format 1 or 2.

    Args:
        text: UTF-8 JSON text of at most 16 KiB, with the exact required keys.

    Returns:
        An ``Idl`` with validated instructions, fixed-size events, and named errors.

    Raises:
        BombyxError: If JSON, keys, types, names, lengths, tags, topics, error codes,
            or uniqueness constraints are invalid.

    Example::

        from bombyx import encode_instruction, parse_idl

        idl = parse_idl('''{
            "bombyx_idl": 2, "name": "counter", "version": "1.0.0",
            "instructions": [{"tag": 0, "name": "increment", "accounts": [],
                              "args": [{"name": "amount", "type": "u64"}]}],
            "accounts": [], "events": [], "errors": []
        }''')
        data = encode_instruction(idl, "increment", {"amount": "1"})"""
    if len(text.encode()) > _MAX_LEN:
        fail("idl", "IDL longer than 16 KiB")
    try:
        v = json.loads(text)
    except ValueError as e:
        fail("idl", f"IDL JSON: {e}")
    fmt = v.get("bombyx_idl") if isinstance(v, dict) else None
    if not _int(fmt) or fmt not in (1, 2):
        fail("idl", f"unsupported IDL format version {fmt!r}")
    m = _obj(v, ("bombyx_idl", "name", "version", "instructions") + (("accounts",) if fmt == 2 else ())
             + ("events", "errors"), "idl")
    if not _pkg(m["name"]) or not _pkg(m["version"]):
        fail("idl", "invalid package name or version")
    ixs = []
    for ix in _arr(m, "instructions", "idl"):
        o = _obj(ix, ("tag", "name", "accounts", "args"), "instruction")
        if not _int(o["tag"]) or not 0 <= o["tag"] <= 255:
            fail("idl", "instruction.tag: expected 0..=255")
        accts = []
        for a in _arr(o, "accounts", "instruction"):
            am = _obj(a, ("name", "writable", "signer"), "account")
            accts.append({"name": _name(am, "account"), "writable": _bool(am, "writable", "account"),
                          "signer": _bool(am, "signer", "account")})
        args = _fields(_arr(o, "args", "instruction"), "arg")
        _unique([a["name"] for a in accts] + [n for n, _ in args], "instruction accounts/args")
        ixs.append({"tag": o["tag"], "name": _name(o, "instruction"), "accounts": accts, "args": args})
    _unique([i["name"] for i in ixs], "instructions")
    _unique([i["tag"] for i in ixs], "instruction tags")
    states = []
    for a in (_arr(m, "accounts", "idl") if fmt == 2 else []):
        o = _obj(a, ("name", "tag", "trailing", "fields"), "state")
        n = _name(o, "state")
        if o["tag"] is not None and (not _int(o["tag"]) or not 0 <= o["tag"] <= 255):
            fail("idl", f"state {n}: tag must be null or 0..=255")
        fs = _fields(_arr(o, "fields", "state"), "state field")
        _unique([x for x, _ in fs], "state fields")
        states.append({"name": n, "tag": o["tag"], "trailing": _bool(o, "trailing", "state"), "fields": fs})
    _unique([x["name"] for x in states], "accounts")
    events = []
    for e in _arr(m, "events", "idl"):
        o = _obj(e, ("name", "topic", "fields"), "event")
        n = _name(o, "event")
        if len(n) > _TOPIC_LEN:
            fail("idl", f"event {n}: name longer than 8 bytes")
        topic = n.encode().ljust(_TOPIC_LEN, b"\0").hex()
        if o["topic"] != topic:
            fail("idl", f"event {n}: topic does not match the name")
        fs = _fields(_arr(o, "fields", "event"), "event field")
        _unique([x for x, _ in fs], "event fields")
        if any(t.fixed_len() is None for _, t in fs):
            fail("idl", f"event {n}: fields must be fixed-size")
        if sum(t.fixed_len() for _, t in fs) > _MAX_EVENT_DATA:
            fail("idl", f"event {n}: data longer than 1 KiB")
        events.append({"name": n, "topic": topic, "fields": fs})
    _unique([e["name"] for e in events], "events")
    errors = []
    for e in _arr(m, "errors", "idl"):
        o = _obj(e, ("name", "code"), "error")
        if not _int(o["code"]) or not _CUSTOM_BASE <= o["code"] < 1 << 31:
            fail("idl", "error.code: expected an integer >= 100")
        errors.append({"name": _name(o, "error"), "code": o["code"]})
    _unique([e["name"] for e in errors], "errors")
    _unique([e["code"] for e in errors], "error codes")
    return Idl(m["name"], m["version"], ixs, events, errors, states)


def _raw_hex(h: str) -> bytes:
    if len(h) % 2 or any(c not in "0123456789abcdefABCDEF" for c in h):
        fail("format", f"bad hex {h!r}")
    return bytes.fromhex(h)


def _encode_value(ty: IdlType, v, what: str, network: str | None) -> bytes:
    if ty.t in ("u8", "u16", "u32", "u64"):
        w = _FIXED[ty.t]
        if isinstance(v, str):
            if not _DEC.fullmatch(v):
                fail("decimal", f"{what}: {v!r} is not a canonical decimal integer")
            n = int(v)
        elif type(v) is int:
            if v < 0:
                fail("decimal", f"{what}: negative")
            n = v
        else:
            fail("decimal", f"{what}: expected an integer")
        if n >= 1 << (8 * w):
            fail("range", f"{what}: {n} does not fit {ty.t}")
        return le(n, w)
    if ty.t == "bool":
        if v is True or v == "true":
            return b"\x01"
        if v is False or v == "false":
            return b"\x00"
        fail("decimal", f"{what}: expected true or false")
    if ty.t == "id":
        if isinstance(v, (bytes, bytearray)):
            if len(v) != 32:
                fail("format", f"{what}: id must be 32 bytes")
            return bytes(v)
        if isinstance(v, str) and len(v) == 64:
            return _raw_hex(v)
        if isinstance(v, str) and network:
            return parse_address(v, network)
        fail("format", f"{what}: bad id")
    if isinstance(v, (bytes, bytearray)):
        b = bytes(v)
    elif isinstance(v, str) and v.startswith("hex:"):
        b = _raw_hex(v[4:])
    elif isinstance(v, str) and v.startswith("text:"):
        b = v[5:].encode()
    else:
        fail("format", f"{what}: expected hex:<…> or text:<…>")
    if (len(b) > ty.n) if ty.t == "bytes" else (len(b) != ty.n):
        fail("size", f"{what}: {len(b)} bytes does not fit {ty.t}({ty.n})")
    return (bytes([len(b)]) if ty.t == "bytes" else b"") + b


def encode_instruction(idl: Idl, ix: str, args: dict, network: str | None = None) -> bytes:
    """Encode an instruction tag followed by its arguments in IDL order.

    Args:
        idl: Validated contract interface.
        ix: Instruction name.
        args: Exact argument-name mapping. Integers accept integers or canonical
            decimal strings; booleans accept bools or ``true``/``false`` strings.
            Byte values accept bytes, bytearrays, or ``hex:``/``text:`` strings.
            IDs accept 32 bytes, 64 hex digits, or address text with ``network``.
        network: Expected network class for address-text ID arguments, if used.

    Returns:
        Instruction data bytes, starting with the one-byte tag.

    Raises:
        BombyxError: If the instruction or argument names are unknown, arguments
            are missing, or a value has an invalid type, range, size, or address."""
    d = next((i for i in idl.instructions if i["name"] == ix), None)
    if d is None:
        fail("instruction", f"no instruction {ix!r} in IDL {idl.name}")
    extra = sorted(set(args) - {n for n, _ in d["args"]})
    if extra:
        fail("argument", f"{ix}: unknown argument {extra}")
    out = bytearray([d["tag"]])
    for n, t in d["args"]:
        if n not in args:
            fail("argument", f"{ix}: missing argument {n!r}")
        out += _encode_value(t, args[n], f"{ix}.{n}", network)
    return bytes(out)


def _state_width(t: IdlType) -> int:
    return t.n + 1 if t.t == "bytes" else t.fixed_len()


def _decode_value(t: IdlType, b: bytes) -> str | None:
    if t.t == "bool":
        return None if b[0] > 1 else "true" if b[0] else "false"
    if t.t.startswith("u"):
        return str(int.from_bytes(b, "little"))
    if t.t != "bytes":
        return b.hex()
    if b[0] > t.n:
        return None
    v = b[1:1 + b[0]]
    try:
        text = v.decode()
    except UnicodeDecodeError:
        return "hex:" + v.hex()
    return "hex:" + v.hex() if any(unicodedata.category(c) == "Cc" for c in text) else "text:" + text


def decode_account(idl: Idl, data: bytes) -> dict | None:
    """Decode account data by the IDL state layout it matches.

    A single tagged layout whose type byte matches wins; otherwise exactly one
    untagged layout must match the length.

    Args:
        idl: Validated interface containing account layouts.
        data: Raw account data.

    Returns:
        A dictionary with the state ``name`` and ordered ``fields`` pairs. Integers are
        decimal strings, booleans are ``true``/``false``, IDs and arrays are hex, and
        bytes are ``text:`` or ``hex:``. Returns ``None`` if no single layout matches."""
    def fits(st):
        n = (st["tag"] is not None) + sum(_state_width(t) for _, t in st["fields"])
        return ((len(data) == n or st["trailing"] and len(data) > n)
                and (st["tag"] is None or data[:1] == bytes([st["tag"]])))

    hits = [st for st in idl.accounts if fits(st)]
    tagged = [st for st in hits if st["tag"] is not None]
    st = tagged[0] if len(tagged) == 1 else hits[0] if not tagged and len(hits) == 1 else None
    if st is None:
        return None
    rest = data[st["tag"] is not None:]
    out = []
    for n, t in st["fields"]:
        w = _state_width(t)
        v = _decode_value(t, rest[:w])
        if v is None:
            return None
        out.append([n, v])
        rest = rest[w:]
    return {"name": st["name"], "fields": out}


def decode_event(idl: Idl, log: bytes) -> dict | None:
    """Decode a recognized contract event log into named string values.

    Args:
        idl: Validated interface containing the event definitions.
        log: Raw log bytes beginning with ``EVT`` and an eight-byte event topic.

    Returns:
        A dictionary with ``name`` and ordered ``fields`` pairs. Integers are
        decimal strings, booleans are ``true``/``false``, and other values are hex.
        Returns ``None`` for an unrecognized prefix or topic, wrong data length,
        or invalid boolean byte."""
    if log[:3] != b"EVT" or len(log) < 3 + _TOPIC_LEN:
        return None
    topic = log[3:3 + _TOPIC_LEN].hex()
    ev = next((e for e in idl.events if e["topic"] == topic), None)
    if ev is None:
        return None
    data = log[3 + _TOPIC_LEN:]
    if len(data) != sum(t.fixed_len() for _, t in ev["fields"]):
        return None
    out = []
    for n, t in ev["fields"]:
        w = t.fixed_len()
        b, data = data[:w], data[w:]
        if t.t == "bool":
            if b[0] > 1:
                return None
            out.append([n, "true" if b[0] else "false"])
        elif t.t.startswith("u"):
            out.append([n, str(int.from_bytes(b, "little"))])
        else:
            out.append([n, b.hex()])
    return {"name": ev["name"], "fields": out}


def wasm_idl_section(wasm: bytes) -> bytes | None:
    """Extract the ``bombyx.idl`` custom section bytes from a WebAssembly module."""
    if len(wasm) < 8 or wasm[:4] != b"\x00asm":
        return None
    p = 8

    def uleb() -> int | None:
        nonlocal p
        val, shift = 0, 0
        while p < len(wasm):
            b = wasm[p]
            p += 1
            val |= (b & 0x7F) << shift
            if (b & 0x80) == 0:
                return val
            shift += 7
            if shift > 35:
                return None
        return None

    while p < len(wasm):
        sec_id = wasm[p]
        p += 1
        size = uleb()
        if size is None or p + size > len(wasm):
            return None
        end = p + size
        if sec_id == 0:
            name_len = uleb()
            if name_len is None or p + name_len > end:
                return None
            try:
                if wasm[p:p + name_len].decode("utf-8") == "bombyx.idl":
                    return wasm[p + name_len:end]
            except UnicodeDecodeError:
                pass
        p = end
    return None


def decode_receipt_events(logs_hex: list[str], log_programs: list[str], idls: dict[str, Idl]) -> list[dict]:
    """Decode receipt or simulation logs across multiple programs (including CPI callees)."""
    out = []
    for i, h in enumerate(logs_hex):
        program = log_programs[i] if i < len(log_programs) else ""
        idl = idls.get(program)
        event = None
        if idl is not None:
            try:
                event = decode_event(idl, bytes.fromhex(h))
            except ValueError:
                pass
        out.append({"program": program, "hex": h, "event": event})
    return out


def loader_id() -> str:
    """Return the contract loader's 32-byte identifier as lowercase hex."""
    return tagged_hash32(Tag.LOADER).hex()


def program_meta_id(program: str) -> str:
    """Derive the metadata account identifier for a program.

    Args:
        program: Program identifier as 64 lowercase hexadecimal digits.

    Returns:
        The metadata account identifier as 64 lowercase hexadecimal digits.

    Raises:
        BombyxError: If the program identifier is not valid 32-byte lowercase hex."""
    return tagged_hash32(Tag.PROGRAM_META, from_hex(program, 32, "program")).hex()


def program_id(txid: str, index: int) -> str:
    """Derive a program identifier from its deployment transaction and index.

    Args:
        txid: Deployment transaction identifier as 96 lowercase hex digits.
        index: Unsigned 16-bit deployment index.

    Returns:
        The program identifier as 64 lowercase hexadecimal digits.

    Raises:
        BombyxError: If the transaction identifier or index is invalid."""
    return tagged_hash32(Tag.PROGRAM, from_hex(txid, 48, "txid"), le(index, 2)).hex()


def salted_program_id(authority: str, salt: str, code: bytes) -> str:
    """Derive the identifier of a program deployed with a salt; the same on every network.

    Args:
        authority: Deployer address hash as 64 lowercase hex digits.
        salt: 32-byte salt as 64 lowercase hex digits.
        code: Deployed WebAssembly code.

    Returns:
        The program identifier as 64 lowercase hexadecimal digits.

    Raises:
        BombyxError: If the authority or salt is invalid."""
    return tagged_hash32(Tag.PROGRAM_SALTED, from_hex(authority, 32, "authority"), from_hex(salt, 32, "salt"), code).hex()


def system_program_id(name: str) -> str:
    """Derive the identifier of a system program preset in the genesis state.

    Args:
        name: System program name.

    Returns:
        The program identifier as 64 lowercase hexadecimal digits."""
    return tagged_hash32(Tag.SYSTEM_PROGRAM, name.encode()).hex()


SYSTEM_PROGRAMS: dict[str, str] = {n: system_program_id(n) for n in ("brc1", "multisig", "escrow", "airdrop", "wbomx")}


def encode_seeds(seeds: list) -> bytes:
    """Encode an ordered list of seeds with one-byte count and length prefixes.

    Args:
        seeds: Up to 16 byte sequences, each at most 32 bytes; empty seeds are valid.

    Returns:
        Encoded seed bytes, including the count even for an empty list.

    Raises:
        BombyxError: If there are too many seeds or a seed exceeds 32 bytes."""
    if len(seeds) > MAX_SEEDS or any(len(s) > MAX_SEED_LEN for s in seeds):
        fail("size", "too many seeds or seed longer than 32 bytes")
    return bytes([len(seeds)]) + b"".join(bytes([len(s)]) + bytes(s) for s in seeds)


def decode_seeds(b: bytes) -> list:
    """Decode one complete length-prefixed seed list.

    Args:
        b: Encoded seed bytes, beginning with a one-byte seed count.

    Returns:
        A list of seed byte strings in encoded order.

    Raises:
        BombyxError: If the input is empty, truncated, has trailing bytes, contains
            more than 16 seeds, or contains a seed longer than 32 bytes."""
    if not b:
        fail("decode", "empty seeds")
    if b[0] > MAX_SEEDS:
        fail("size", "too many seeds")
    out, at = [], 1
    for _ in range(b[0]):
        if at >= len(b):
            fail("decode", "truncated seeds")
        n = b[at]
        if n > MAX_SEED_LEN:
            fail("size", "seed too long")
        if at + 1 + n > len(b):
            fail("decode", "truncated seeds")
        out.append(bytes(b[at + 1:at + 1 + n]))
        at += 1 + n
    if at != len(b):
        fail("decode", "trailing bytes after seeds")
    return out


def pda(program: str, seeds: list) -> str:
    """Derive a program-derived account identifier from ordered seeds.

    Args:
        program: Program identifier as 64 lowercase hexadecimal digits.
        seeds: Up to 16 byte sequences, each at most 32 bytes.

    Returns:
        The account identifier as 64 lowercase hexadecimal digits.

    Raises:
        BombyxError: If the program identifier or seed count or lengths are invalid."""
    return tagged_hash32(Tag.PDA, from_hex(program, 32, "program"), encode_seeds(seeds)).hex()
