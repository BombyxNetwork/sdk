import ts from "typescript";
import { writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = process.argv[2];
const entries = [["src/index.ts", "@bombyx/sdk"], ["src/node.ts", "@bombyx/sdk/node"]];
const groups = {
  address: "Addresses", tx: "Transactions", auth: "Order authorizations", contract: "Contracts", verify: "Verification",
  rpc: "Node RPC", explorer: "Explorer", wallet: "Wallet", client: "AI batch client", node: "Node.js helpers",
  bytes: "Bytes and amounts", codec: "Binary codec", http: "HTTP",
};
const order = Object.keys(groups);

const config = ts.getParsedCommandLineOfConfigFile(path.join(root, "tsconfig.json"), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: d => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n")); } });
const options = { ...config.options, declaration: true, emitDeclarationOnly: true, removeComments: false, sourceMap: false, declarationMap: false };
const program = ts.createProgram(entries.map(([f]) => path.join(root, f)), options);
const checker = program.getTypeChecker();
const dts = new Map();
program.emit(undefined, (file, text) => { if (file.endsWith(".d.ts")) dts.set(path.basename(file, ".d.ts"), ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)); });

const printer = ts.createPrinter({ removeComments: true });
const printerWithDocs = ts.createPrinter({ removeComments: false });
const exportsByModule = new Map();
const entryOf = new Map();
for (const [file, specifier] of entries) {
  const source = program.getSourceFile(path.join(root, file));
  for (const symbol of checker.getExportsOfModule(checker.getSymbolAtLocation(source))) {
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const declaration = target.declarations?.[0];
    if (!declaration) continue;
    const module = path.basename(declaration.getSourceFile().fileName, ".ts");
    if (!exportsByModule.has(module)) exportsByModule.set(module, new Set());
    exportsByModule.get(module).add(symbol.name);
    entryOf.set(`${module}:${symbol.name}`, specifier);
  }
}

const nameOf = node => node.name && ts.isIdentifier(node.name) ? node.name.text : node.declarationList?.declarations[0]?.name.getText();
const kindOf = node => ts.isClassDeclaration(node) ? "class" : ts.isFunctionDeclaration(node) ? "function" : ts.isInterfaceDeclaration(node) ? "interface" : ts.isTypeAliasDeclaration(node) ? "type" : ts.isVariableStatement(node) ? "constant" : ts.isEnumDeclaration(node) ? "enum" : "declaration";
const isPublic = member => !(ts.getCombinedModifierFlags(member) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) && !(member.name && ts.isPrivateIdentifier(member.name));
const text = comment => (ts.getTextOfJSDocComment(comment) ?? "").trim();

function docs(node) {
  const lines = [];
  const params = [], throws = [], examples = [];
  let returns = "";
  for (const doc of ts.getJSDocCommentsAndTags(node).filter(ts.isJSDoc)) {
    if (doc.comment) lines.push(text(doc.comment));
    for (const tag of doc.tags ?? []) {
      const name = tag.tagName.text;
      if (ts.isJSDocParameterTag(tag)) params.push(`- \`${tag.name.getText()}\`: ${text(tag.comment).replace(/^-\s*/, "")}`);
      else if (name === "returns" || name === "return") returns = text(tag.comment);
      else if (name === "throws") throws.push(`- ${text(tag.comment)}`);
      else if (name === "example") examples.push(text(tag.comment));
    }
  }
  if (params.length) lines.push(`**Parameters**\n\n${params.join("\n")}`);
  if (returns) lines.push(`**Returns** ${returns}`);
  if (throws.length) lines.push(`**Throws**\n\n${throws.join("\n")}`);
  for (const example of examples) lines.push(`**Example**\n\n${/```/.test(example) ? example : "```ts\n" + example + "\n```"}`);
  return lines.join("\n\n");
}

function code(node, sourceFile, withDocs = false) {
  const printed = (withDocs ? printerWithDocs : printer).printNode(ts.EmitHint.Unspecified, node, sourceFile);
  return "```ts\n" + printed.replace(/^\/\*\*[\s\S]*?\*\/\s*/, "").replace(/^export (declare )?/, "") + "\n```";
}

function signatureOnly(node, sourceFile) {
  const printed = printer.printNode(ts.EmitHint.Unspecified, node, sourceFile).replace(/^export (declare )?/, "");
  return "```ts\n" + printed.replace(/\s*\{[\s\S]*\}\s*$/, "") + "\n```";
}

const sections = [];
for (const module of order.filter(m => exportsByModule.has(m))) {
  const file = dts.get(module);
  const names = exportsByModule.get(module);
  const parts = [`## ${groups[module]}`];
  for (const statement of file.statements) {
    const name = nameOf(statement);
    if (!name || !names.has(name)) continue;
    const kind = kindOf(statement);
    const entry = entryOf.get(`${module}:${name}`);
    const where = entry === "@bombyx/sdk" ? "" : ` · import from \`${entry}\``;
    parts.push(`### ${name}`, `*${kind}*${where}`);
    const description = docs(statement);
    if (kind === "class") {
      parts.push(signatureOnly(statement, file));
      if (description) parts.push(description);
      let previous;
      for (const member of statement.members.filter(isPublic)) {
        const memberName = ts.isConstructorDeclaration(member) ? "constructor" : member.name?.getText();
        if (!memberName) continue;
        if (memberName === previous) parts.push(code(member, file));
        else parts.push(`#### ${name}.${memberName}`, code(member, file));
        previous = memberName;
        const memberDocs = docs(member);
        if (memberDocs) parts.push(memberDocs);
      }
    } else {
      if (description) parts.push(description);
      parts.push(code(statement, file, kind === "interface" || kind === "type"));
    }
  }
  sections.push(parts.join("\n\n"));
}

const intro = `# TypeScript SDK reference

The TypeScript SDK runs in browsers and Node.js 20 or later. Import it from \`@bombyx/sdk\`. Helpers that read files, such as cookie files, are in \`@bombyx/sdk/node\`. To install it and for a guided introduction, see the [TypeScript SDK guide](../developers/typescript.md).

This page is generated from the SDK source. The [Python SDK reference](sdk-python.md) has the same sections.`;
writeFileSync(out, `${intro}\n\n${sections.join("\n\n")}\n`);
