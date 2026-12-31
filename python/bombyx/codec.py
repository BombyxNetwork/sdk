"""Encode and decode canonical binary values using the SDK's public schemas.

Hashes (48 bytes), addresses and account IDs (32 bytes), and byte strings are
lowercase hexadecimal in decoded mappings;
u64 values and amounts are canonical decimal strings, u8/u16/u32 values
are integers, and absent options are None. Amounts are atoms, with
1 BOMX = 100 000 000 atoms. Generic encoding and decoding handle schema
values; use the transaction helpers for versioned transactions and witnesses.

Attributes:
    AUTH: Schema for a single-key authorization's policy and signature.
    LOCK: Tagged schema for pay, bond, and AI service order escrow locks.
    OUTPUT: Schema for an amount in atoms and its output lock.
    PREV: Schema for a previous output's transaction ID and u16 output index.
    TERMS: Schema for AI service order participants, amounts, and block durations.
    TX: Tagged schema for coinbase, transfer, order, deploy, and call bodies;
        version bytes and witnesses are handled by transaction helpers."""
from __future__ import annotations

from ._bytes import MAX_AMOUNT, U64_MAX, Reader, fail, from_hex, le, parse_dec
from .address import MAX_KEYS, MAX_POLICY_LEN, POLICY_LEN, SIG_LEN, check_policy, check_spend_policy

TX_V1 = 1
MAX_TX_BYTES = 1 << 20
MAX_INPUTS, MAX_OUTPUTS, MAX_COINBASE_OUTPUTS = 1_000, 4_000, 256
MAX_CODE, MAX_CALL_DATA, MAX_CALL_ACCOUNTS = 512 * 1024, 16 * 1024, 31


def _s(*f):
    return ("struct", f)


def _opt(s):
    return ("opt", s)


def _u(key, *vs):
    return ("union", key, {n: (t, f) for n, t, f in vs})


POLICY, SIG = ("bytes", POLICY_LEN, "policy"), ("bytes", SIG_LEN, "sig")
PREV: tuple[str, tuple[tuple[str, object], ...]] = _s(("txid", "hash"), ("index", "u16"))
TERMS: tuple[str, tuple[tuple[str, object], ...]] = _s(("customer", "id"), ("provider", "id"), ("gateway", "id"), ("arbitrator", "id"),
           ("budget", "amt"), ("bond_required", "amt"), ("dispute_deposit", "amt"), ("max_penalty", "amt"),
           ("challenge_blocks", "u32"), ("review_blocks", "u32"), ("arb_blocks", "u32"))
_CLOSING = _s(("cumulative", "amt"), ("seq", "u64"), ("deadline", "u64"))
_PENDING = _s(("seq", "u64"), ("cumulative", "amt"), ("price", "amt"), ("input_commitment", "hash"),
              ("result_commitment", "hash"), ("review_deadline", "u64"), ("arb_deadline", _opt("u64")))
LOCK: tuple[str, str, dict[str, tuple[int, list]]] = _u("type",
          ("pay", 0, [("address", "id")]),
          ("bond", 1, [("provider", "id"), ("order", _opt("hash"))]),
          ("timed", 3, [("address", "id"), ("unlock", "u64")]),
          ("escrow", 2, [("order_id", "hash"), ("terms", TERMS), ("settled", "amt"), ("seq", "u64"),
                         ("penalty", "amt"), ("closing", _opt(_CLOSING)), ("pending", _opt(_PENDING))]))
OUTPUT: tuple[str, tuple[tuple[str, object], ...]] = _s(("value", "amt"), ("lock", LOCK))
AUTH: tuple[str, tuple[tuple[str, object], ...]] = _s(("policy", POLICY), ("signature", SIG))
_RECEIPT = _s(("seq", "u64"), ("cumulative", "amt"), ("auth", AUTH))
_BATCH = _s(("seq", "u64"), ("cumulative", "amt"), ("price", "amt"), ("deliver_by", "u64"),
            ("input_commitment", "hash"), ("auth", AUTH))
_ACTION = _u("type",
             ("checkpoint", 0, [("receipt", _RECEIPT), ("provider", AUTH)]),
             ("coop_close", 1, [("cumulative", "amt"), ("customer", AUTH), ("provider", AUTH)]),
             ("start_close", 2, [("initiator", ("enum", ("customer", "provider"))), ("auth", AUTH),
                                 ("receipt", _opt(_RECEIPT)), ("anchor", "u64")]),
             ("challenge", 3, [("receipt", _RECEIPT), ("provider", AUTH)]),
             ("finalize", 4, []),
             ("deliver", 5, [("batch", _BATCH), ("result_commitment", "hash"), ("gateway", AUTH),
                             ("provider", AUTH), ("receipt", _opt(_RECEIPT)), ("anchor", "u64")]),
             ("dispute", 6, [("auth", AUTH), ("anchor", "u64")]),
             ("ruling", 7, [("for_provider", "bool"), ("penalty", "amt"), ("auth", AUTH)]),
             ("expire", 8, []))
_CALL = _s(("program", "id"),
           ("accounts", ("list", _s(("id", "id"), ("writable", "bool")), MAX_CALL_ACCOUNTS)),
           ("data", ("bytes", MAX_CALL_DATA, None)),
           ("deposit", _opt(_s(("account", "u8"), ("amount", "amt")))),
           ("gas_limit", "u64"), ("gas_price", "u64"))
_OUTS = ("list", OUTPUT, MAX_OUTPUTS)
_INS = ("ins", MAX_INPUTS)
TX: tuple[str, str, dict[str, tuple[int, list]]] = _u("kind",
        ("coinbase", 0, [("height", "u64"), ("outputs", ("list", OUTPUT, MAX_COINBASE_OUTPUTS))]),
        ("transfer", 1, [("inputs", _INS), ("outputs", _OUTS)]),
        ("order", 2, [("escrow_in", PREV), ("bond_in", _opt(PREV)), ("action", _ACTION),
                      ("funding", _INS), ("outputs", _OUTS)]),
        ("deploy", 3, [("funding", _INS), ("code", ("bytes", MAX_CODE, None)), ("salt", _opt(_s(("authority", "id"), ("salt", "id")))), ("outputs", _OUTS)]),
        ("call", 4, [("funding", _INS), ("call", _CALL), ("outputs", _OUTS)]))

_UINT_W = {"u8": 1, "u16": 2, "u32": 4}


def _check_kind(b: bytes, kind, what):
    if kind == "policy":
        check_policy(b, what)
    if kind == "sig" and len(b) != SIG_LEN:
        fail("format", f"{what}: signature must be {SIG_LEN} bytes")


def _keys_exact(v, names, what):
    if not isinstance(v, dict) or set(v) != set(names) or len(v) != len(names):
        fail("format", f"{what}: keys {sorted(v) if isinstance(v, dict) else v!r}, expected {sorted(names)}")


def _enc(spec, v, out: bytearray, wit: list, what: str):
    if spec == "hash":
        out += from_hex(v, 48, what)
    elif spec == "id":
        out += from_hex(v, 32, what)
    elif isinstance(spec, str) and spec in _UINT_W:
        if type(v) is not int or not 0 <= v < 1 << (8 * _UINT_W[spec]):
            fail("range", f"{what}: {v!r} is not a {spec}")
        out += le(v, _UINT_W[spec])
    elif isinstance(spec, str) and spec in ("u64", "amt"):
        out += le(parse_dec(v, what, MAX_AMOUNT if spec == "amt" else U64_MAX), 8)
    elif spec == "bool":
        if type(v) is not bool:
            fail("format", f"{what}: {v!r} is not a boolean")
        out.append(int(v))
    elif spec[0] == "bytes":
        b = from_hex(v, None, what)
        if len(b) > spec[1]:
            fail("size", f"{what}: {len(b)} bytes exceeds {spec[1]}")
        _check_kind(b, spec[2], what)
        out += le(len(b), 4) + b
    elif spec[0] == "enum":
        if v not in spec[1]:
            fail("format", f"{what}: {v!r} not in {spec[1]}")
        out.append(spec[1].index(v))
    elif spec[0] == "opt":
        out.append(v is not None)
        if v is not None:
            _enc(spec[1], v, out, wit, what)
    elif spec[0] in ("list", "ins"):
        if not isinstance(v, list) or len(v) > spec[-1]:
            fail("size", f"{what}: expected a list of at most {spec[-1]}")
        out += le(len(v), 2)
        for i, x in enumerate(v):
            w = f"{what}[{i}]"
            if spec[0] == "ins":
                last = "sigs" if isinstance(x, dict) and "sigs" in x else "signature"
                ref = isinstance(x, dict) and "policy" not in x
                _keys_exact(x, ("txid", "index", "sigs") if ref else ("txid", "index", "policy", last), w)
                _enc(PREV, {"txid": x["txid"], "index": x["index"]}, out, wit, w)
                wit.append({"sigs": x["sigs"]} if ref else {"policy": x["policy"], last: x[last]})
            else:
                _enc(spec[1], x, out, wit, w)
    elif spec[0] == "struct":
        _keys_exact(v, [n for n, _ in spec[1]], what)
        for n, s in spec[1]:
            _enc(s, v[n], out, wit, f"{what}.{n}")
    elif spec[0] == "union":
        key, variants = spec[1], spec[2]
        name = v.get(key) if isinstance(v, dict) else None
        if not isinstance(name, str) or name not in variants:
            fail("format", f"{what}: unknown {key} {name!r}")
        tag, fields = variants[name]
        _keys_exact(v, [key] + [n for n, _ in fields], what)
        out.append(tag)
        for n, s in fields:
            _enc(s, v[n], out, wit, f"{what}<{name}>.{n}")
    else:
        raise AssertionError(spec)


def _flag(r: Reader, what) -> bool:
    f = r.uint(1)
    if f > 1:
        fail("decode", f"{what}: flag byte {f} (only 0/1)")
    return f == 1


def _dcd(spec, r: Reader, ins: list, what: str):
    if spec == "hash":
        return r.take(48).hex()
    if spec == "id":
        return r.take(32).hex()
    if isinstance(spec, str) and spec in _UINT_W:
        return r.uint(_UINT_W[spec])
    if isinstance(spec, str) and spec in ("u64", "amt"):
        v = r.uint(8)
        if spec == "amt" and v > MAX_AMOUNT:
            fail("range", f"{what}: amount {v} exceeds MAX_AMOUNT")
        return str(v)
    if spec == "bool":
        return _flag(r, what)
    if spec[0] == "bytes":
        n = r.uint(4)
        if n > spec[1]:
            fail("size", f"{what}: length {n} exceeds {spec[1]}")
        b = r.take(n)
        _check_kind(b, spec[2], what)
        return b.hex()
    if spec[0] == "enum":
        i = r.uint(1)
        if i >= len(spec[1]):
            fail("decode", f"{what}: enum value {i}")
        return spec[1][i]
    if spec[0] == "opt":
        return _dcd(spec[1], r, ins, what) if _flag(r, what) else None
    if spec[0] in ("list", "ins"):
        n = r.uint(2)
        if n > spec[-1]:
            fail("size", f"{what}: count {n} exceeds {spec[-1]}")
        items = [_dcd(PREV if spec[0] == "ins" else spec[1], r, ins, f"{what}[{i}]") for i in range(n)]
        if spec[0] == "ins":
            ins.extend(items)
        return items
    if spec[0] == "struct":
        return {n: _dcd(s, r, ins, f"{what}.{n}") for n, s in spec[1]}
    if spec[0] == "union":
        tag = r.uint(1)
        for name, (t, fields) in spec[2].items():
            if t == tag:
                o = {spec[1]: name}
                for n, s in fields:
                    o[n] = _dcd(s, r, ins, f"{what}<{name}>.{n}")
                return o
        fail("decode", f"{what}: unknown {spec[1]} tag {tag}")
    raise AssertionError(spec)


def encode(spec: str | tuple, v: object, what: str = "value") -> bytes:
    """Encode one value according to a schema, without transaction witnesses.

    Args:
        spec: A public schema constant or a supported primitive/composite schema.
            Primitive names include hash, u8, u16, u32, u64, amt, and bool;
            composite tuples describe bytes, enum, opt, list, struct, and union.
        v: Value matching the schema; amounts are decimal strings in atoms,
            u64 values are decimal strings, and hashes and bytes are lowercase hex.
        what: Field label included in validation errors.

    Returns:
        Canonical binary encoding of the value.

    Raises:
        BombyxError: If the value has invalid fields, encodings, ranges, or sizes,
            or encoding collects any signing inputs. Use ``encode_tx`` for those.
        AssertionError: If an unsupported schema reaches the schema dispatcher."""
    out, wit = bytearray(), []
    _enc(spec, v, out, wit, what)
    if wit:
        fail("format", f"{what}: signed inputs only appear in transactions")
    return bytes(out)


def decode(spec: str | tuple, b: bytes, what: str = "value") -> dict | list | str | int | bool | None:
    """Decode exactly one schema value and reject trailing bytes.

    Args:
        spec: A public schema constant or supported primitive/composite schema.
        b: Encoded value, without transaction version bytes or witnesses.
        what: Field label included in validation errors.

    Returns:
        The decoded value: mappings and lists for composites, lowercase hex for
        hashes and bytes, decimal strings for u64 and atom amounts, integers for
        smaller unsigned values, booleans, and None for absent options. Signing
        inputs contain previous-output references only; use ``decode_tx`` to
        decode full transactions with witnesses.

    Raises:
        BombyxError: If input is truncated, has trailing bytes, or contains
            invalid flags, tags, lengths, policies, signatures, or amount ranges.
        AssertionError: If an unsupported schema reaches the schema dispatcher."""
    r = Reader(bytes(b))
    v = _dcd(spec, r, [], what)
    r.finish()
    return v


def _enc_reference(sigs, out: bytearray, what: str) -> None:
    if not isinstance(sigs, list) or not 1 <= len(sigs) <= MAX_KEYS:
        fail("format", f"{what}: reference witness takes 1..={MAX_KEYS} signatures")
    out += le(0, 4) + bytes([len(sigs)])
    for j, s in enumerate(sigs):
        _keys_exact(s, ("key_index", "signature"), f"{what}.sigs[{j}]")
        k = s["key_index"]
        if type(k) is not int or not 0 <= k <= 255:
            fail("format", f"{what}.sigs[{j}]: key_index must be a byte")
        out.append(k)
        _enc(SIG, s["signature"], out, [], f"{what}.sigs[{j}].signature")


def _enc_witness(x, out: bytearray, what: str) -> None:
    if "policy" not in x:
        _enc_reference(x.get("sigs"), out, what)
        return
    p = from_hex(x["policy"], None, f"{what}.policy")
    if len(p) > MAX_POLICY_LEN:
        fail("size", f"{what}.policy: too long")
    t = check_spend_policy(p, f"{what}.policy")
    out += le(len(p), 4) + p
    if t is None:
        if "signature" not in x:
            fail("format", f"{what}: single-key witness takes signature")
        _enc(SIG, x["signature"], out, [], f"{what}.signature")
        return
    m, n = t
    sigs = x.get("sigs")
    if not isinstance(sigs, list) or len(sigs) != m:
        fail("format", f"{what}: expected exactly m = {m} signatures")
    last = -1
    for j, s in enumerate(sigs):
        _keys_exact(s, ("key_index", "signature"), f"{what}.sigs[{j}]")
        k = s["key_index"]
        if type(k) is not int or not last < k < n:
            fail("format", f"{what}.sigs[{j}]: key_index must increase and be below n")
        last = k
        out.append(k)
        _enc(SIG, s["signature"], out, [], f"{what}.sigs[{j}].signature")


def _dcd_witness(r: Reader, what: str) -> dict:
    n = r.uint(4)
    if n > MAX_POLICY_LEN:
        fail("size", f"{what}.policy: length {n} exceeds {MAX_POLICY_LEN}")
    if n == 0:
        c = r.uint(1)
        if not 1 <= c <= MAX_KEYS:
            fail("format", f"{what}: reference witness signature count {c} not in 1..={MAX_KEYS}")
        return {"sigs": [{"key_index": r.uint(1), "signature": _dcd(SIG, r, [], f"{what}.sigs[{j}]")} for j in range(c)]}
    p = r.take(n)
    t = check_spend_policy(p, f"{what}.policy")
    if t is None:
        return {"policy": p.hex(), "signature": _dcd(SIG, r, [], f"{what}.signature")}
    return {"policy": p.hex(), "sigs": [{"key_index": r.uint(1), "signature": _dcd(SIG, r, [], f"{what}.sigs[{j}]")}
                                        for j in range(t[0])]}


def encode_tx_value(v, what: str = "tx") -> tuple[bytes, bytes]:
    """Returns ``(full encoding, stripped encoding)``. The stripped encoding is a prefix of the full one."""
    out, wit = bytearray([TX_V1]), []
    _enc(TX, v, out, wit, what)
    stripped = bytes(out)
    for i, w in enumerate(wit):
        _enc_witness(w, out, f"{what}.witness[{i}]")
    if len(out) > MAX_TX_BYTES:
        fail("size", "transaction too large")
    return bytes(out), stripped


def decode_tx_value(b: bytes) -> tuple[dict, int]:
    """Strictly decodes a full transaction encoding. Returns ``(decoded form, stripped length)``."""
    if len(b) > MAX_TX_BYTES:
        fail("size", "transaction too large")
    r = Reader(bytes(b))
    if r.uint(1) != TX_V1:
        fail("decode", "tx version")
    ins: list = []
    tx = _dcd(TX, r, ins, "tx")
    stripped_len = r.pos
    for k, i in enumerate(ins):
        i.update(_dcd_witness(r, f"witness[{k}]"))
    r.finish()
    return tx, stripped_len
