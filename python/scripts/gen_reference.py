import ast
import dataclasses
import inspect
import json
import re
import sys
import textwrap
from pathlib import Path
from pprint import PrettyPrinter

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import bombyx

GROUPS = [
    ("Addresses", "地址", "NETWORKS NETWORK_NAME HRP POLICY_LEN SIG_LEN chain_id network_of address_of_policy "
                         "address_to_text address_from_text parse_address"),
    ("Transactions", "交易", "encode_tx encode_stripped decode_tx txid wtxid signed_inputs encode_output decode_output sighash"),
    ("Order authorizations", "订单授权", "order_id encode_terms decode_terms AUTH_KINDS auth_message encode_auth "
                                     "decode_auth auth_signer AuthFile parse_auth_file"),
    ("Contracts", "智能合约", "min_balance deploy_deposit IdlType Idl parse_idl encode_instruction decode_account "
                            "decode_event loader_id program_meta_id program_id salted_program_id system_program_id SYSTEM_PROGRAMS "
                            "encode_seeds decode_seeds pda"),
    ("Verification", "交易核验", "Checked check_payment check_call check_deploy"),
    ("Node RPC", "节点 RPC", "RpcError read_cookie local_node_cookie local_node NodeRpc WsClosed RpcSocket Subscription"),
    ("Explorer", "区块浏览器", "Explorer"),
    ("Wallet", "钱包", "SentTx Authorized Wallet"),
    ("AI batch client", "AI 批处理客户端", "BatchClient openai_client EXTRACT_ARTICLE_ENDPOINT extract_article_line"),
    ("Bytes and amounts", "字节与金额", "BombyxError U64_MAX MAX_AMOUNT ATOMS_PER_BOMX format_bomx from_hex "
                                   "tagged_hash tagged_hash32 Tag"),
    ("Binary codec", "二进制编解码", "PREV TERMS LOCK OUTPUT AUTH TX encode decode"),
    ("HTTP", "HTTP", "ApiError"),
]
LABELS = {"Args": ("Parameters", "参数"), "Returns": ("Returns", "返回值"), "Raises": ("Throws", "异常"),
          "Attributes": ("Attributes", "属性"), "Example": ("Example", "示例")}


def parse_doc(obj):
    doc = inspect.cleandoc(obj.__doc__ or "")
    doc = re.sub(r":\w+:`~?(?:[\w.]+\.)?([\w]+)`", r"`\1`", doc)
    doc = re.sub(r"``([^`]+)``", r"`\1`", doc)
    parts = re.split(r"^(Args|Returns|Raises|Attributes|Example)::?\s*$", doc, flags=re.M)
    sections = {}
    for label, body in zip(parts[1::2], parts[2::2]):
        body = textwrap.dedent(body).strip()
        if label in ("Args", "Raises", "Attributes"):
            items = re.split(r"^(\S[^:\n]*):\s*", body, flags=re.M)
            sections[label] = {name: " ".join(desc.split()) for name, desc in zip(items[1::2], items[2::2])}
        else:
            sections[label] = body if label == "Example" else " ".join(body.split())
    return parts[0].strip(), sections


def signature(name, obj, constructor=False):
    sig = inspect.signature(obj)
    params = []
    fields = {f.name: f for f in dataclasses.fields(obj)} if dataclasses.is_dataclass(obj) else {}
    arguments = [p for p in sig.parameters.values() if p.name not in ("self", "cls")]
    for i, p in enumerate(arguments):
        previous = arguments[i - 1].kind if i else None
        if previous == p.POSITIONAL_ONLY and p.kind != previous:
            params.append("/")
        if p.kind == p.KEYWORD_ONLY and previous not in (p.VAR_POSITIONAL, p.KEYWORD_ONLY):
            params.append("*")
        param = str(p.replace(annotation=inspect.Parameter.empty, default=inspect.Parameter.empty))
        if p.annotation is not inspect.Parameter.empty:
            param += ": " + inspect.formatannotation(p.annotation).strip("'\"")
        if p.name in fields and fields[p.name].default_factory is not dataclasses.MISSING:
            param += f" = field(default_factory={fields[p.name].default_factory.__name__})"
        elif p.default is not inspect.Parameter.empty:
            param += f" = {p.default!r}"
        params.append(param)
    if arguments and arguments[-1].kind == inspect.Parameter.POSITIONAL_ONLY:
        params.append("/")
    if not constructor and sig.return_annotation is inspect.Signature.empty:
        sys.exit(f"Missing return annotation: {obj.__qualname__}")
    start = ("" if constructor else "def ") + name + "("
    end = ")" if constructor else ") -> " + inspect.formatannotation(sig.return_annotation).strip("'\"")
    result = start + ", ".join(params) + end
    if len(result) > 90 and params:
        result = start + "\n    " + ",\n    ".join(params) + ",\n" + end
    return result


def code(value):
    return f"```python\n{value}\n```"


class Constants(PrettyPrinter):
    def __init__(self):
        super().__init__(width=86, compact=True, sort_dicts=False)
        self.names = {}

    def format(self, obj, context, maxlevels, level):
        if id(obj) in self.names:
            return self.names[id(obj)], True, False
        return super().format(obj, context, maxlevels, level)

    def signature(self, name, value, owner):
        annotation = owner.__annotations__.get(name)
        if not annotation:
            sys.exit(f"Missing constant annotation: {name}")
        prefix = f"{name}: {annotation} = "
        literal = self.pformat(value)
        if isinstance(value, tuple):
            self.names[id(value)] = name
        if len(prefix + literal) > 90:
            return prefix + "(\n" + textwrap.indent(literal, "    ") + "\n)"
        return prefix + literal


class Reference:
    def __init__(self, translations=None):
        self.zh = translations is not None
        self.translations = translations
        self.missing = set()
        self.parts = []
        self.constants = Constants()

    def text(self, key, english):
        if not english:
            sys.exit(f"Missing documentation: {key}")
        if self.zh:
            if self.translations.get(key):
                return self.translations[key]
            self.missing.add(key)
        return english

    def details(self, key, sections):
        for label in LABELS:
            if label not in sections:
                continue
            title = f"**{LABELS[label][self.zh]}**"
            body = sections[label]
            if label == "Example":
                self.parts.extend([title, code(body)])
            elif isinstance(body, dict):
                items = []
                for name, desc in body.items():
                    path = f"{key}.{name}" if label == "Attributes" else f"{key}.{label}.{name}"
                    items.append(f"- `{name}`: {self.text(path, desc)}")
                self.parts.extend([title, "\n".join(items)])
            else:
                self.parts.append(f"{title} {self.text(f'{key}.{label}', body)}")

    def fields(self, key, cls, attributes):
        rows = ["| 名称 | 类型 | 说明 |" if self.zh else "| Name | Type | Description |", "| --- | --- | --- |"]
        for field in dataclasses.fields(cls):
            desc = self.text(f"{key}.{field.name}", attributes.get(field.name))
            typ = str(field.type).replace("|", "\\|")
            desc = desc.replace("|", "\\|")
            rows.append(f"| `{field.name}` | `{typ}` | {desc} |")
        self.parts.append("\n".join(rows))

    def render_class(self, name, cls):
        summary, sections = parse_doc(cls)
        source = ast.parse(inspect.getsource(cls)).body[0]
        if not ast.get_docstring(source):
            sys.exit(f"Missing documentation: {name}")
        record = dataclasses.is_dataclass(cls)
        attributes = sections.pop("Attributes", {})
        if record:
            self.parts.extend([code(signature(name, cls, True)), self.text(name, summary)])
            self.fields(name, cls, attributes)
        else:
            bases = [b.__name__ for b in cls.__bases__ if b is not object]
            base = f"({', '.join(bases)})" if bases else ""
            self.parts.extend([code(f"class {name}{base}"), self.text(name, summary)])
            for node in source.body:
                if not isinstance(node, ast.FunctionDef) or node.name != "__init__":
                    continue
                for attr in ast.walk(node):
                    if (isinstance(attr, ast.Attribute) and isinstance(attr.ctx, ast.Store)
                            and isinstance(attr.value, ast.Name) and attr.value.id == "self"
                            and not attr.attr.startswith("_") and not attributes.get(attr.attr)):
                        sys.exit(f"Missing documentation: {name}.{attr.attr}")

        members = []
        for member, value in vars(cls).items():
            constructor = member == "__init__" and not record
            if member.startswith("_") and not constructor:
                continue
            fn = value.__func__ if isinstance(value, (staticmethod, classmethod)) else value
            if inspect.isfunction(fn) and (fn.__doc__ or "").startswith("@internal"):
                continue
            key = f"{name}.{'constructor' if constructor else member}"
            heading = f"#### {name}() {{#{key}}}" if constructor else f"#### {key} {{#{key}}}"
            if inspect.isfunction(fn) or isinstance(fn, property):
                desc, notes = parse_doc(fn)
                if isinstance(fn, property):
                    rank, sig = 1, "@property\n" + signature(member, fn.fget)
                elif isinstance(value, (staticmethod, classmethod)):
                    rank, sig = 3, f"@{type(value).__name__}\n" + signature(member, fn)
                else:
                    rank, sig = (0, signature(name, fn, True)) if constructor else (2, signature(member, fn))
            elif record and member in attributes:
                continue
            else:
                rank, sig = 1, self.constants.signature(member, value, cls)
                desc, notes = attributes.pop(member, None), {}
            members.append((rank, heading, sig, key, desc, notes))
        if record:
            attributes = {}
        self.details(name, sections)
        for rank, heading, sig, key, desc, notes in sorted(members, key=lambda entry: entry[0]):
            if rank and attributes:
                self.details(name, {"Attributes": attributes})
                attributes = {}
            self.parts.extend([heading, code(sig), self.text(key, desc)])
            self.details(key, notes)
        if attributes:
            self.details(name, {"Attributes": attributes})

    def render(self):
        intro = self.text("intro", "The Python SDK requires Python 3.10 or later and uses only the standard library. "
                          "Import it as `bombyx`. See the [Python SDK guide](../developers/python.md) "
                          "and the [TypeScript SDK reference](sdk-typescript.md).")
        self.parts.extend(["# Python SDK 参考" if self.zh else "# Python SDK reference", intro])
        exports = set(bombyx.__all__)
        sources = {alias.name: getattr(bombyx, stmt.module) for stmt in ast.parse(inspect.getsource(bombyx)).body
                   if isinstance(stmt, ast.ImportFrom) for alias in stmt.names if alias.name in exports}
        for english, chinese, names in GROUPS:
            active = [n for n in names.split() if n in exports]
            if not active:
                continue
            self.parts.append("## " + (chinese if self.zh else english))
            for name in active:
                exports.remove(name)
                obj = getattr(bombyx, name)
                self.parts.append(f"### {name} {{#{name}}}")
                if inspect.isclass(obj):
                    self.render_class(name, obj)
                elif inspect.isfunction(obj):
                    desc, sections = parse_doc(obj)
                    self.parts.extend([code(signature(name, obj)), self.text(name, desc)])
                    self.details(name, sections)
                else:
                    owner = sources[name]
                    desc = parse_doc(owner)[1].get("Attributes", {}).get(name)
                    self.parts.extend([code(self.constants.signature(name, obj, owner)), self.text(name, desc)])
        if exports:
            sys.exit(f"Ungrouped Python exports: {', '.join(sorted(exports))}")
        if self.missing:
            print("Missing Python translations:", *sorted(self.missing), sep="\n", file=sys.stderr)
        return "\n\n".join(self.parts) + "\n"


if __name__ == "__main__":
    translations = json.loads((ROOT / "docs/zh.json").read_text(encoding="utf-8"))
    Path(sys.argv[1]).write_text(Reference().render(), encoding="utf-8")
    Path(sys.argv[2]).write_text(Reference(translations).render(), encoding="utf-8")
