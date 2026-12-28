import ts from "typescript";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const entries = [["index", "@bombyx/sdk"], ["node", "@bombyx/sdk/node"], ["signing", "@bombyx/sdk/signing"]];
const groups = [
  ["Addresses", "地址", `Network NETWORKS NETWORK_NAME HRP ALG_ML_DSA_65 PUBKEY_LEN POLICY_LEN SIG_LEN chainId networkOf checkPolicy
    MAX_KEYS MAX_POLICY_LEN checkSpendPolicy addressOfPolicy addressToText addressFromText parseAddress`],
  ["Transactions", "交易", `Hex48 Hex32 U64 Prev Input Auth Terms Lock Output Receipt Action Call Tx encodeTx encodeStripped
    decodeTx txid wtxid signedInputs encodeOutput decodeOutput sighash`],
  ["Order authorizations", "订单授权", `orderId encodeTerms decodeTerms AuthKind AUTH_KINDS AuthFields authMessage encodeAuth decodeAuth
    authSigner AuthFile parseAuthFile formatAuthFile checkAuthFile`],
  ["Contracts", "智能合约", `MAX_SEEDS MAX_SEED_LEN ACCOUNT_OVERHEAD_BYTES STORAGE_ATOMS_PER_BYTE minBalance PROGRAM_META_HEADER
    deployDeposit IdlType IdlField IdlInstruction IdlEvent IdlState Idl fixedLen parseIdl ArgValue
    EncodeOptions encodeInstruction DecodedEvent decodeEvent DecodedAccount decodeAccount errorName
    loaderId programMetaId programId saltedProgramId systemProgramId SYSTEM_PROGRAMS encodeSeeds decodeSeeds pda`],
  ["Verification", "交易核验", `Prepared Checked PaymentIntent checkPayment CallIntent checkCall DeployIntent checkDeploy`],
  ["Node RPC", "节点 RPC", `RpcError RpcCode MAX_BATCH Params RpcCall BatchResult BlockRef NodeInfo PeersInfo HeaderFields
    BlockPlace BlockHeader MinedEntry BlockSummary BlockV1 BlockV2 TxInfo TxStatus Utxo SeatStatus
    SeatInfo Settlement AddressTxs TestTxResult FeeEstimate OutRef OrderInfo Role OrdersOf AccountState
    AccountInfo PolicyInfo ContractReceipt SimulateArgs SimulateResult Template SubmitResult AddressValidation
    RpcOptions NodeRpc TipEvent TxEvent AddrEvent WebSocketLike SocketOptions Subscription RpcSocket`],
  ["Explorer", "区块浏览器", `ExplorerStats ExplorerBlock ExplorerBlockDetail ExplorerSeat ExplorerLock ExplorerTx ExplorerAccount
    ExplorerAddress ExplorerOrder SupplyRange SearchHit Page Explorer`],
  ["Wallet", "钱包", `WalletStatus WalletBalance WalletHistory SendPrepared CallPrepared DeployPrepared
    AuthorizeRequest AuthPreview Pairing PendingBridgeRequest FlowOptions TxResult AuthorizeResult
    WalletOptions Wallet`],
  ["AI batch client", "AI 批处理客户端", `FileObject ModelObject Quote BatchStatus Batch BatchReview BillingOpenOrder BillingClosedOrder
    Billing List BATCH_FINAL BatchClient EXTRACT_ARTICLE_ENDPOINT Article ArticleResult extractArticleLine`],
  ["Signing", "签名", `recoveryWords isRecoveryWord recover messageDigest deriveSigner verifyMessage`],
  ["Node.js helpers", "Node.js 辅助函数", `readCookie readPasswordFile rpcFromCookie rpcFromPasswordFile localNodeCookie localNode`],
  ["Bytes and amounts", "字节与金额", `BombyxError U64_MAX MAX_AMOUNT ATOMS_PER_BOMX AmountJson formatBomx parseBomx toHex fromHex concat equalBytes
    utf8 le readLe parseDec taggedHash taggedHash32 Tag Reader Writer`],
  ["Binary codec", "二进制编解码", `Spec Value PREV TERMS LOCK OUTPUT AUTH TX encode decode`],
  ["HTTP", "HTTP", `Json Fetch HttpError`],
];
const config = ts.getParsedCommandLineOfConfigFile(path.join(root, "tsconfig.json"), {}, ts.sys);
const sourcePath = file => path.join(root, "src", file + ".ts");
const program = ts.createProgram(entries.map(([file]) => sourcePath(file)), {
  ...config.options, declaration: false, sourceMap: false,
});
const checker = program.getTypeChecker();
const printer = ts.createPrinter({ removeComments: true });
const print = node => printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile())
  .replace(/^ +/gm, spaces => " ".repeat(spaces.length / 2));
const inline = node => print(node).replace(/\s*\n\s*/g, " ").trim();
const has = (node, flag) => !!(ts.getCombinedModifierFlags(node) & flag);
const internal = node => ts.getJSDocTags(node).some(tag => tag.tagName.text === "internal");
const publicNode = node => !internal(node) && !has(node, ts.ModifierFlags.Private | ts.ModifierFlags.Protected)
  && !(node.name && ts.isPrivateIdentifier(node.name));
const symbols = new Map();
const order = new Set(groups.flatMap(([, , names]) => names.split(/\s+/)));
for (const [file, specifier] of entries) {
  const source = program.getSourceFile(sourcePath(file));
  for (const exp of checker.getExportsOfModule(checker.getSymbolAtLocation(source))) {
    const target = exp.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exp) : exp;
    const node = target.declarations?.[0];
    if (!node) throw new Error(`Missing declaration: ${specifier}.${exp.name}`);
    if (!publicNode(node)) continue;
    const groupKey = order.has(target.name) ? target.name : exp.name;
    if (!order.has(groupKey)) throw new Error(`Ungrouped export: ${specifier}.${exp.name}`);
    if (!symbols.has(target)) symbols.set(target, { groupKey, name: exp.name, node, entries: [] });
    symbols.get(target).entries.push({ file, specifier, name: exp.name });
  }
}

const text = comment => (ts.getTextOfJSDocComment(comment) ?? "").trim();
function summary(node, key) {
  const description = ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc).map(doc => text(doc.comment)).join("\n").trim();
  if (!description) throw new Error(`Missing description: ${key}`);
  return description;
}

const code = value => "```ts\n" + value + "\n```";
const quote = value => "`" + value + "`";
function docs(node, key, tr, zh, shared = new Set()) {
  const lines = [tr(key, summary(node, key))];
  if (!zh) {
    function validate(type) {
      if (ts.isTypeLiteralNode(type)) {
        for (const field of type.members.filter(publicNode)) summary(field, key + "." + (field.name?.getText() ?? "[]"));
      }
      ts.forEachChild(type, validate);
    }
    if (node.type) validate(node.type);
    for (const param of node.parameters ?? []) if (param.type) validate(param.type);
    if (ts.isVariableDeclaration(node) && ts.isAsExpression(node.initializer) && ts.isObjectLiteralExpression(node.initializer.expression)) {
      for (const field of node.initializer.expression.properties) summary(field, key + "." + field.name.getText());
    }
  }
  if (ts.isParameter(node)) return lines;
  const params = [], errors = [], examples = [];
  let returns, thrown = 0;
  for (const tag of ts.getJSDocTags(node)) {
    const name = tag.tagName.text;
    const value = text(tag.comment);
    if (ts.isJSDocParameterTag(tag)) {
      const param = tag.name.getText();
      params.push(`${param}: ${tr(key + ".param." + param, value.replace(/^-\s*/, ""))}`);
    } else if (name === "return" || name === "returns") returns = tr(key + ".returns", value);
    else if (name === "throws") {
      if (!shared.has(value)) errors.push(tr(key + ".throws." + thrown, value));
      thrown++;
    } else if (name === "example") examples.push(value);
  }
  if (params.length) lines.push((zh ? "**参数** " : "**Parameters** ") + params.join("\\\n"));
  if (returns) lines.push((zh ? "**返回值** " : "**Returns** ") + returns);
  if (errors.length) lines.push((zh ? "**异常** " : "**Throws** ") + errors.join("\\\n"));
  for (const example of examples) lines.push(zh ? "**示例**" : "**Example**", example.includes("```") ? example : code(example));
  return lines;
}

function sharedErrors(members, key, tr, zh, parts) {
  const errors = new Map();
  for (const [member, [node]] of members) {
    if (!ts.isMethodDeclaration(node)) continue;
    const tags = ts.getJSDocTags(node).filter(tag => tag.tagName.text === "throws");
    for (const [index, tag] of tags.entries()) {
      const value = text(tag.comment);
      if (!errors.has(value)) errors.set(value, { methods: [], key: key + "." + member + ".throws." + index });
      errors.get(value).methods.push(member);
    }
  }
  const shared = new Set();
  for (const [value, group] of errors) {
    if (group.methods.length < 3) continue;
    shared.add(value);
    const other = members.filter(([member, [node]]) => ts.isMethodDeclaration(node) && !group.methods.includes(member));
    let scope = group.methods.join(", ");
    if (other.length < group.methods.length) {
      const exceptions = other.map(([member]) => member).join(", ");
      scope = zh ? "除 " + exceptions + " 外的方法" : "methods except " + exceptions;
    }
    parts.push((zh ? "**异常**" : "**Throws**") + (other.length ? " (" + scope + ")" : "") + "\\\n" + tr(group.key, value));
  }
  return shared;
}

function fieldType(type) {
  if (ts.isTypeLiteralNode(type)) return "object";
  if (ts.isArrayTypeNode(type)) return fieldType(type.elementType) + "[]";
  return inline(type);
}

function fieldTable(node, name, tr, zh) {
  const rows = new Map();
  function visit(type, prefix = "") {
    if (ts.isIntersectionTypeNode(type)) {
      for (const part of type.types) {
        if (ts.isTypeReferenceNode(part)) {
          const base = checker.getTypeAtLocation(part);
          if (!symbols.has(base.symbol) || type.types.every(ts.isTypeReferenceNode)) {
            for (const field of base.getProperties()) add(field.declarations[0], prefix);
          }
        } else visit(part, prefix);
      }
    } else if (ts.isTypeLiteralNode(type)) {
      for (const field of type.members) add(field, prefix);
    } else ts.forEachChild(type, child => visit(child, prefix));
  }
  function add(field, prefix) {
    if (!publicNode(field)) return;
    const fieldName = field.name?.getText() ?? `[${field.parameters.map(inline).join(", ")}]`;
    const path = prefix + fieldName;
    const key = name + "." + path;
    const description = summary(field, key);
    const types = ts.isMethodSignature(field) || !field.type
      ? [checker.typeToString(checker.getTypeAtLocation(field), field, ts.TypeFormatFlags.NoTruncation)]
      : ts.isUnionTypeNode(field.type) ? field.type.types.map(fieldType) : [fieldType(field.type)];
    const id = path + "\n" + description;
    if (!rows.has(id)) {
      const variant = [...rows.values()].filter(row => row.path === path).length;
      const label = (has(field, ts.ModifierFlags.Readonly) ? "readonly " : "") + path + (field.questionToken ? "?" : "");
      rows.set(id, { path, label, types: new Set(),
        description: tr(variant ? key + "." + variant : key, description) });
    }
    for (const type of types) rows.get(id).types.add(type);
    if (field.type) visit(field.type, path + ".");
  }
  if (ts.isInterfaceDeclaration(node)) {
    for (const field of node.members) add(field, "");
  } else if (ts.isTypeAliasDeclaration(node) || ts.isFunctionDeclaration(node) && node.type?.members?.some(ts.isMethodSignature)) {
    visit(node.type);
  }
  if (!rows.size) return [];
  const table = [zh ? "| 名称 | 类型 | 说明 |" : "| Name | Type | Description |", "| --- | --- | --- |"];
  const cell = str => str.replaceAll("|", "\\|").replace(/\n/g, " ");
  for (const row of rows.values()) {
    table.push(`| ${cell(row.label)} | ${cell([...row.types].join(" | ")).replaceAll("<", "\\<")} | ${cell(row.description)} |`);
  }
  return [table.join("\n")];
}

function members(node) {
  const result = new Map();
  for (const member of node.members) {
    if (ts.isConstructorDeclaration(member)) {
      for (const p of member.parameters) {
        if (ts.isParameterPropertyDeclaration(p, member) && publicNode(p)) result.set(p.name.getText(), [p]);
      }
    }
    if (!publicNode(member) || checker.isImplementationOfOverload(member)) continue;
    const name = ts.isConstructorDeclaration(member) ? "constructor" : member.name.getText();
    if (name === "[Symbol.asyncIterator]") continue;
    if (!result.has(name)) result.set(name, []);
    result.get(name).push(member);
  }
  const rank = ([, [m]]) => has(m, ts.ModifierFlags.Static) ? 3 : ts.isConstructorDeclaration(m) ? 0 : ts.isMethodDeclaration(m) ? 2 : 1;
  return [...result].sort((a, b) => rank(a) - rank(b));
}

async function constants() {
  const values = new Map();
  const dir = mkdtempSync(path.join(root, ".reference-"));
  try {
    const modules = new Map();
    const references = new Map();
    for (const { node, name, entries: [{ file }] } of symbols.values()) {
      if (!ts.isVariableDeclaration(node) || ts.isArrowFunction(node.initializer)) continue;
      const type = checker.getTypeAtLocation(node);
      if (type.isLiteral()) {
        values.set(node, checker.typeToString(type));
        continue;
      }
      if (!modules.size) {
        program.emit(undefined, (file, source) => writeFileSync(path.join(dir, path.basename(file)), source));
      }
      if (!modules.has(file)) modules.set(file, await import(pathToFileURL(path.join(dir, file + ".js"))));
      const value = modules.get(file)[name];
      values.set(node, literal(value, references));
      if (typeof value === "object") references.set(value, name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return values;
}

function literal(value, references, indent = "") {
  if (references.has(value)) return references.get(value);
  if (typeof value === "bigint") return value + "n";
  if (!value || typeof value !== "object") return JSON.stringify(value);
  const array = Array.isArray(value);
  const [open, close] = array ? "[]" : "{}";
  const pair = array && value.length === 2 && (typeof value[0] === "string" || typeof value[0] === "number");
  const entries = Object.entries(value).map(([key, item]) =>
    (array ? "" : key + ": ") + literal(item, references, pair ? indent : indent + "  "));
  const compact = array ? "[" + entries.join(", ") + "]" : "{ " + entries.join(", ") + " }";
  if (pair) return compact;
  if (!compact.includes("\n") && indent.length + compact.length <= 90) return compact;
  return open + "\n" + entries.map(item => indent + "  " + item).join(",\n") + "\n" + indent + close;
}

const values = await constants();
const byKey = new Map();
for (const item of symbols.values()) {
  if (!byKey.has(item.groupKey)) byKey.set(item.groupKey, []);
  byKey.get(item.groupKey).push(item);
}
const typeOf = node => node.type ? print(node.type)
  : checker.typeToString(checker.getTypeAtLocation(node), node, ts.TypeFormatFlags.NoTruncation);
const generics = node => node.typeParameters ? "<" + node.typeParameters.map(inline).join(", ") + ">" : "";
const indent = value => value.replace(/^/gm, "  ");

function callable(node, prefix) {
  const start = prefix + generics(node) + "(";
  const params = node.parameters.map(p =>
    (p.dotDotDotToken ? "..." : "") + print(p.name) + (p.questionToken || p.initializer ? "?" : "") + ": " + typeOf(p));
  const result = ts.isConstructorDeclaration(node) ? "" : node.type ? print(node.type)
    : checker.typeToString(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(node)), node, ts.TypeFormatFlags.NoTruncation);
  const end = ")" + (result ? (ts.isArrowFunction(node) ? " => " : ": ") + result : "") + ";";
  const compact = (start + params.join(", ") + end).replace(/\s*\n\s*/g, " ");
  if (compact.length <= 90) return compact;
  if (!params.length) return start + end;
  return start + "\n" + params.map(indent).join(",\n") + "\n" + end;
}

function signature(node, name) {
  if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
    const bases = node.heritageClauses?.map(inline).join(" ");
    return `${ts.isClassDeclaration(node) ? "class" : "interface"} ${name}${generics(node)}` + (bases ? " " + bases : "");
  }
  if (ts.isTypeAliasDeclaration(node)) {
    return print(ts.factory.updateTypeAliasDeclaration(node, undefined, ts.factory.createIdentifier(name), node.typeParameters, node.type));
  }
  if (ts.isVariableDeclaration(node)) {
    if (ts.isArrowFunction(node.initializer)) return callable(node.initializer, "const " + name + ": ");
    const asConst = ts.isAsExpression(node.initializer) && node.initializer.type.getText() === "const";
    const typed = node.type || ts.isCallExpression(node.initializer) || ts.isAsExpression(node.initializer) && !asConst;
    const prefix = "const " + name + (typed ? ": " + typeOf(node) : "") + " =";
    const value = values.get(node) + (asConst ? " as const;" : ";");
    return prefix + (!value.includes("\n") && prefix.length + value.length >= 90 ? "\n  " : " ") + value;
  }
  if (ts.isFunctionDeclaration(node)) return callable(node, "function " + name);
  const prefix = has(node, ts.ModifierFlags.Static) ? "static " : "";
  if (ts.isPropertyDeclaration(node) || ts.isParameter(node) || ts.isGetAccessorDeclaration(node)) {
    const readonly = has(node, ts.ModifierFlags.Readonly) || ts.isGetAccessorDeclaration(node);
    return prefix + (readonly ? "readonly " : "") + name + (node.questionToken ? "?" : "") + ": " + typeOf(node) + ";";
  }
  return callable(node, prefix + name);
}

function render(translations) {
  const zh = !!translations;
  const missing = new Set();
  function tr(key, value) {
    if (!zh) return value;
    if (translations[key]?.trim()) return translations[key];
    missing.add(key);
    return value;
  }
  const parts = [
    zh ? "# TypeScript SDK 参考" : "# TypeScript SDK reference",
    tr("intro", "The TypeScript SDK runs in browsers and Node.js 20 or later. Import the SDK from `@bombyx/sdk`, file helpers from `@bombyx/sdk/node`, and signing functions from `@bombyx/sdk/signing`. See the [TypeScript SDK guide](../developers/typescript.md) and the [Python SDK reference](sdk-python.md)."),
  ];
  const ids = new Set();
  function heading(level, id) {
    if (ids.has(id)) throw new Error(`Duplicate SDK anchor: ${id}`);
    ids.add(id);
    return `${level} ${id} {#${id}}`;
  }
  for (const [english, chinese, names] of groups) {
    const section = names.split(/\s+/).flatMap(key => byKey.get(key) ?? []);
    if (!section.length) continue;
    parts.push("## " + (zh ? chinese : english));
    for (const { node, name, entries } of section) {
      const signatureBlock = ts.isInterfaceDeclaration(node) ? quote : code;
      parts.push(heading("###", name), signatureBlock(signature(node, name)));
      if (entries.length > 1 || entries[0].specifier !== "@bombyx/sdk") {
        const routes = entries.map(e => quote(e.specifier) + (e.name === name ? "" : " (" + quote(e.name) + ")"));
        parts.push((zh ? "导入自 " : "Import from ") + routes.join(zh ? "、" : ", "));
      }
      parts.push(...docs(node, name, tr, zh), ...fieldTable(node, name, tr, zh));
      if (!ts.isClassDeclaration(node)) continue;
      const ordered = members(node);
      const shared = sharedErrors(ordered, name, tr, zh, parts);
      for (const [member, overloads] of ordered) {
        const key = name + "." + member;
        const signatures = overloads.map(m => signature(m, member));
        const descriptions = overloads.map(m => docs(m, key, tr, zh, shared).join("\n\n"));
        parts.push(heading("####", key), code(signatures.join("\n")), ...new Set(descriptions));
      }
    }
  }
  if (missing.size) console.error("Missing TypeScript translations:\n" + [...missing].sort().join("\n"));
  return parts.join("\n\n") + "\n";
}

const translations = JSON.parse(readFileSync(path.join(root, "docs/zh.json"), "utf8"));
writeFileSync(process.argv[2], render());
writeFileSync(process.argv[3], render(translations));
