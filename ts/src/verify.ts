import { fail, fromHex, toHex } from "./bytes.js";
import { addressOfPolicy } from "./address.js";
import { deployDeposit } from "./contract.js";
import { type Call, type Hex32, type Hex48, type Output, type Tx, decodeOutput, decodeTx, signedInputs, txid } from "./tx.js";

/**
 * Contains a wallet-prepared transaction and the claimed outputs spent by its signing inputs.
 */
export interface Prepared {
  /** Full transaction encoding returned by the wallet. */
  tx_hex: string;
  /** Encodings of the outputs spent by the signing inputs, in signing input order. */
  spent_hex: string[];
  /** txid claimed by the wallet. */
  txid: Hex48;
}

/**
 * Contains decoded transaction details and locally calculated amounts after an intent check.
 * All monetary values here are bigint atoms (1 BOMX = 100 000 000 atoms).
 * Checks use the supplied spent outputs; they do not authenticate those outputs against node RPC or verify signatures.
 */
export interface Checked {
  /** Decoded transaction whose structure matched the requested intent. */
  tx: Tx;
  /** Recomputed transaction ID as 96 lowercase hexadecimal digits. */
  txid: Hex48;
  /** Decoded claimed spent outputs in signing-input order. */
  spent: Output[];
  /** Sum of claimed signing-input values in bigint atoms. */
  inputsTotal: bigint;
  /** Amount paid to the intended recipient in bigint atoms; zero for calls and deployments. */
  paid: bigint;
  /** Contract account deposit or deployment storage deposit in bigint atoms; zero for payments. */
  locked: bigint;
  /** Total value of change outputs in bigint atoms. */
  change: bigint;
  /** Change address, or null if there is no change. */
  changeAddress: Hex32 | null;
  /** Input total minus outputs and deposits, in bigint atoms. */
  fee: bigint;
}

function open(p: Prepared, kind: Tx["kind"]): { tx: Tx; id: Hex48; spent: Output[]; inputsTotal: bigint } {
  const tx = decodeTx(fromHex(p.tx_hex, undefined, "tx_hex"));
  if (tx.kind !== kind) fail("mismatch", `transaction is a ${tx.kind}, expected ${kind}`);
  const id = txid(tx);
  if (id !== p.txid) fail("mismatch", "txid does not match the transaction");
  const ins = signedInputs(tx);
  if (!Array.isArray(p.spent_hex) || p.spent_hex.length !== ins.length) fail("mismatch", "spent outputs do not match the signed inputs");
  const spent = p.spent_hex.map((h) => decodeOutput(h));
  let inputsTotal = 0n;
  spent.forEach((o, i) => {
    if (o.lock.type !== "pay" && o.lock.type !== "timed") fail("mismatch", `input ${i} does not spend a pay or timed output`);
    const inp = ins[i]!;
    if ("policy" in inp && toHex(addressOfPolicy(fromHex(inp.policy))) !== o.lock.address) fail("mismatch", `input ${i}: revealed policy does not own the spent output`);
    inputsTotal += BigInt(o.value);
  });
  return { tx, id, spent, inputsTotal };
}

function split(outputs: Output[], to: Hex32 | null): { paid: bigint; change: bigint; changeAddress: Hex32 | null } {
  let paid = 0n,
    change = 0n,
    changeAddress: Hex32 | null = null;
  for (const o of outputs) {
    if (o.lock.type !== "pay") fail("mismatch", `unexpected ${o.lock.type} output`);
    if (o.lock.address === to) paid += BigInt(o.value);
    else {
      if (changeAddress !== null && changeAddress !== o.lock.address) fail("mismatch", "outputs pay more than one change address");
      changeAddress = o.lock.address;
      change += BigInt(o.value);
    }
  }
  return { paid, change, changeAddress };
}

function feeOf(inputsTotal: bigint, outs: bigint, locked: bigint, maxFee: bigint | undefined): bigint {
  const fee = inputsTotal - outs - locked;
  if (fee < 0n) fail("mismatch", "outputs exceed inputs");
  if (maxFee !== undefined && fee > maxFee) fail("fee", `fee ${fee} exceeds the limit ${maxFee}`);
  return fee;
}

/**
 * Specifies the exact recipient, payment amount, and optional transaction fee cap.
 */
export interface PaymentIntent {
  /** Expected recipient address as 64 lowercase hexadecimal digits. */
  to: Hex32;
  /** Exact amount to pay in bigint atoms. */
  amount: bigint;
  /** Maximum accepted transaction fee in bigint atoms; omitted means no fee cap. */
  maxFee?: bigint;
}

/**
 * Checks that a prepared transfer pays exactly the requested amount to its recipient.
 * Requires pay-locked inputs owned by the revealed policies, pay-locked outputs, and at most one other change address.
 * The change address is reported but is not checked for wallet ownership; signatures and spent-output provenance are not verified.
 * @param p - Wallet-prepared transaction and claimed spent outputs.
 * @param intent - Recipient address, exact payment in bigint atoms, and optional fee cap in bigint atoms.
 * @returns The decoded transfer, calculated fee, recipient payment, and change amounts.
 * @throws BombyxError if decoding fails, the transaction or claimed ID differs, input ownership or outputs fail checks, payment differs, outputs exceed inputs, or the fee exceeds the cap.
 */
export function checkPayment(p: Prepared, intent: PaymentIntent): Checked {
  const { tx, id, spent, inputsTotal } = open(p, "transfer");
  const { paid, change, changeAddress } = split(tx.outputs, intent.to);
  if (paid !== intent.amount) fail("mismatch", `pays ${paid} to the recipient, expected ${intent.amount}`);
  const fee = feeOf(inputsTotal, paid + change, 0n, intent.maxFee);
  return { tx, txid: id, spent, inputsTotal, paid, locked: 0n, change, changeAddress, fee };
}

/**
 * Specifies the contract call, deposit, and optional gas and fee constraints to check.
 */
export interface CallIntent {
  /** Expected program ID as 64 lowercase hexadecimal digits. */
  program: Hex32;
  /** Exact account list and write permissions, in call order. */
  accounts: {
  /** Account ID as 64 lowercase hexadecimal digits. */
  id: Hex32;
  /** Whether the account may be modified. */
  writable: boolean }[];
  /** Instruction data, in hex. */
  data: string;
  /** Expected deposit; omitted or null means the call must have no deposit. */
  deposit?: {
  /** Zero-based index in the call account list. */
  account: number;
  /** Deposit value in bigint atoms. */
  amount: bigint } | null;
  /** Exact allowed gas limit in gas units, if supplied; otherwise this check does not constrain it. */
  gas_limit?: bigint;
  /** Exact allowed gas price in bigint atoms per gas unit, if supplied. */
  gas_price?: bigint;
  /** Maximum accepted transaction fee in bigint atoms; omitted means no fee cap. */
  maxFee?: bigint;
}

/**
 * Checks that a prepared contract call matches its intended program, accounts, data, and deposit.
 * Optional gas constraints must match when supplied; outputs must be change to at most one address.
 * The change address is reported but is not checked for wallet ownership; signatures and spent-output provenance are not verified.
 * @param p - Wallet-prepared transaction and claimed spent outputs.
 * @param intent - Expected call details; deposit, gas price, and fee cap use bigint atoms, while gas limit is in gas units.
 * @returns The decoded call, deposited amount, change, and fee calculated from the supplied spent outputs.
 * @throws BombyxError if decoding fails, the transaction or claimed ID differs, input ownership or outputs fail checks, call details differ, outputs plus deposit exceed inputs, or the fee exceeds the cap.
 */
export function checkCall(p: Prepared, intent: CallIntent): Checked {
  const { tx, id, spent, inputsTotal } = open(p, "call");
  const c: Call = (tx as Extract<Tx, { kind: "call" }>).call;
  const same =
    c.program === intent.program &&
    c.data === intent.data.toLowerCase() &&
    c.accounts.length === intent.accounts.length &&
    c.accounts.every((a, i) => a.id === intent.accounts[i]!.id && a.writable === intent.accounts[i]!.writable) &&
    (intent.gas_limit === undefined || BigInt(c.gas_limit) === intent.gas_limit) &&
    (intent.gas_price === undefined || BigInt(c.gas_price) === intent.gas_price);
  if (!same) fail("mismatch", "call does not match the intent");
  const want = intent.deposit ?? null;
  const got = c.deposit;
  if ((want === null) !== (got === null) || (want && got && (want.account !== got.account || want.amount !== BigInt(got.amount))))
    fail("mismatch", "deposit does not match the intent");
  const locked = got ? BigInt(got.amount) : 0n;
  const { change, changeAddress } = split(tx.outputs, null);
  const fee = feeOf(inputsTotal, change, locked, intent.maxFee);
  return { tx, txid: id, spent, inputsTotal, paid: 0n, locked, change, changeAddress, fee };
}

/**
 * Specifies the program code and optional transaction fee cap for deployment.
 */
export interface DeployIntent {
  /** Program code, in hex. */
  code: string;
  /** Optional 32-byte salt as 64 hex digits for deterministic program ID deployment. */
  salt?: string;
  /** Maximum accepted transaction fee in bigint atoms; omitted means no fee cap. */
  maxFee?: bigint;
}

/**
 * Checks that a prepared deployment contains the intended program code and only change outputs.
 * Calculates the required storage deposits from code length and allows change to at most one address.
 * The change address is reported but is not checked for wallet ownership; signatures and spent-output provenance are not verified.
 * @param p - Wallet-prepared transaction and claimed spent outputs.
 * @param intent - Expected code as hexadecimal text and optional salt and fee cap in bigint atoms.
 * @returns The decoded deployment, calculated storage deposit, change, and fee.
 * @throws BombyxError if decoding fails, the transaction or claimed ID differs, input ownership or outputs fail checks, code or salt differs, outputs plus deposit exceed inputs, or the fee exceeds the cap.
 */
export function checkDeploy(p: Prepared, intent: DeployIntent): Checked {
  const { tx, id, spent, inputsTotal } = open(p, "deploy");
  const deployTx = tx as Extract<Tx, { kind: "deploy" }>;
  const code = deployTx.code;
  if (code !== intent.code.toLowerCase()) fail("mismatch", "code does not match the intent");
  if (intent.salt !== undefined) {
    if (!deployTx.salt || deployTx.salt.salt !== intent.salt.toLowerCase()) fail("mismatch", "salt does not match the intent");
  } else if (deployTx.salt !== null) {
    fail("mismatch", "unexpected salt on deployment");
  }
  const locked = deployDeposit(code.length / 2);
  const { change, changeAddress } = split(tx.outputs, null);
  const fee = feeOf(inputsTotal, change, locked, intent.maxFee);
  return { tx, txid: id, spent, inputsTotal, paid: 0n, locked, change, changeAddress, fee };
}
