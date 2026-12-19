import inspect
import re
import sys
import textwrap
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import bombyx

GROUPS = {
    "address": "Addresses", "tx": "Transactions", "auth": "Order authorizations", "contract": "Contracts",
    "verify": "Verification", "rpc": "Node RPC", "explorer": "Explorer", "wallet": "Wallet",
    "client": "AI batch client", "openai_compat": "AI batch client", "_bytes": "Bytes and amounts",
    "codec": "Binary codec", "_http": "HTTP",
}
SECTIONS = {"args": "Parameters", "arguments": "Parameters", "parameters": "Parameters", "returns": "Returns",
            "yields": "Yields", "raises": "Raises", "attributes": "Attributes", "example": "Example",
            "examples": "Example", "note": "Note"}


def render_doc(obj) -> str:
    doc = inspect.getdoc(obj)
    if doc:
        doc = rst(doc)
    if not doc:
        return ""
    out, section, block = [], None, []

    def flush():
        if section is None:
            return
        title = SECTIONS[section]
        body = textwrap.dedent("\n".join(block)).strip("\n")
        if title == "Example":
            out.append(f"**Example**\n\n```python\n{body}\n```")
        elif title in ("Parameters", "Raises", "Attributes"):
            items, current = [], None
            for line in body.splitlines():
                m = re.match(r"^(\S[^:]*?):\s*(.*)$", line)
                if m and not line.startswith(" "):
                    current = [m.group(1), m.group(2)]
                    items.append(current)
                elif current is not None:
                    current[1] += " " + line.strip()
            out.append(f"**{title}**\n\n" + "\n".join(f"- `{n.strip()}`: {d.strip()}" for n, d in items))
        else:
            out.append(f"**{title}** " + " ".join(l.strip() for l in body.splitlines()))

    prose = []
    for line in doc.splitlines():
        m = re.match(r"^(\w+):{1,2}\s*$", line)
        if m and m.group(1).lower() in SECTIONS:
            flush() if section else out.append("\n".join(prose).strip())
            section, block = m.group(1).lower(), []
        elif section:
            block.append(line)
        else:
            prose.append(line)
    if section:
        flush()
    else:
        out.append("\n".join(prose).strip())
    return "\n\n".join(p for p in out if p)


class _Bare(str):
    def __repr__(self):
        return str(self)


def _bare(annotation):
    return _Bare(annotation.strip("'\"")) if isinstance(annotation, str) else annotation


def signature(name, obj, prefix="def "):
    try:
        sig = inspect.signature(obj)
    except (TypeError, ValueError):
        return f"{prefix}{name}(...)"
    params = [p.replace(annotation=_bare(p.annotation)) for p in sig.parameters.values() if p.name not in ("self", "cls")]
    return f"{prefix}{name}{sig.replace(parameters=params, return_annotation=_bare(sig.return_annotation))}"


def rst(text):
    text = re.sub(r":\w+:`~?(?:[\w.]+\.)?([\w]+)`", r"`\1`", text)
    return re.sub(r"``([^`]+)``", r"`\1`", text)


def code(text):
    return f"```python\n{text}\n```"


def render_class(name, cls):
    bases = [b.__name__ for b in cls.__bases__ if b is not object]
    parts = [f"### {name}", "*class*", code(f"class {name}" + (f"({', '.join(bases)})" if bases else ""))]
    doc = render_doc(cls)
    if doc:
        parts.append(doc)
    init = cls.__dict__.get("__init__")
    if init is not None:
        parts += [f"#### {name}()", code(signature(name, cls, ""))]
        if inspect.getdoc(init) and init.__doc__ is not None:
            parts.append(render_doc(init))
    for member, value in cls.__dict__.items():
        if member.startswith("_"):
            continue
        if isinstance(value, property):
            parts += [f"#### {name}.{member}", "*property*"]
            if render_doc(value):
                parts.append(render_doc(value))
        elif isinstance(value, (staticmethod, classmethod)):
            fn = value.__func__
            parts += [f"#### {name}.{member}", code(("@staticmethod\n" if isinstance(value, staticmethod) else "@classmethod\n") + signature(member, getattr(cls, member)))]
            if render_doc(fn):
                parts.append(render_doc(fn))
        elif inspect.isfunction(value):
            parts += [f"#### {name}.{member}", code(signature(member, value))]
            if render_doc(value):
                parts.append(render_doc(value))
    return parts


def render_constant(name, value):
    shown = repr(value) if isinstance(value, (int, str, bytes)) and len(repr(value)) <= 80 else None
    parts = [f"### {name}", "*constant*", code(f"{name} = {shown}" if shown else f"{name}: {type(value).__name__}")]
    return parts


def main(out_path):
    by_module = {}
    for name, value in vars(bombyx).items():
        if name.startswith("_") or inspect.ismodule(value):
            continue
        module = getattr(value, "__module__", None) if (inspect.isclass(value) or inspect.isfunction(value)) else None
        if module is None:
            module = next((m for m in GROUPS if name in vars(sys.modules.get(f"bombyx.{m}", bombyx))), "_bytes")
        by_module.setdefault(module.removeprefix("bombyx."), []).append((name, value))

    sections, done = [], set()
    for module, title in GROUPS.items():
        if title in done:
            continue
        done.add(title)
        members = [m for mod, t in GROUPS.items() if t == title for m in by_module.get(mod, [])]
        if not members:
            continue
        source = sys.modules[f"bombyx.{module}"]
        order = {n: i for i, n in enumerate(vars(source))}
        parts = [f"## {title}"]
        for name, value in sorted(members, key=lambda nv: (getattr(nv[1], "__module__", "") or "", inspect.getsourcelines(nv[1])[1] if inspect.isclass(nv[1]) or inspect.isfunction(nv[1]) else order.get(nv[0], 0))):
            if inspect.isclass(value):
                parts += render_class(name, value)
            elif inspect.isfunction(value):
                parts += [f"### {name}", "*function*", code(signature(name, value))]
                if render_doc(value):
                    parts.append(render_doc(value))
            else:
                parts += render_constant(name, value)
        sections.append("\n\n".join(parts))

    intro = """# Python SDK reference

The Python SDK uses only the standard library and needs Python 3.10 or later. Import it as `bombyx`. To install it and for a guided introduction, see the [Python SDK guide](../developers/python.md).

This page is generated from the SDK source. The [TypeScript SDK reference](sdk-typescript.md) has the same sections."""
    Path(out_path).write_text(intro + "\n\n" + "\n\n".join(sections) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1])
