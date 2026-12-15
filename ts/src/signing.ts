import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { entropyToMnemonic, mnemonicToEntropy, mnemonicToSeed } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { addressOfPolicy, addressToText, chainId, parseAddress, networkOf, type Network } from "./address.js";
import { concat, fail, fromHex, le, taggedHash, toHex, utf8 } from "./bytes.js";
import { encodeTx, sighash, signedInputs, txid } from "./tx.js";
import { checkCall, checkPayment, type CallIntent, type Checked, type PaymentIntent, type Prepared } from "./verify.js";

const networkId = { main: 0, test: 1, dev: 2 } as const;
const messageContext = utf8("bombyx/v1/dapp-message/ml-dsa-87");
const context = utf8("bombyx/v1/ml-dsa-87");

export function recoveryWords(entropy = crypto.getRandomValues(new Uint8Array(32)) as Uint8Array): string {
  if (entropy.length !== 32) fail("format", "Expected 32 bytes of entropy");
  return entropyToMnemonic(entropy, wordlist);
}

/**
 * Reports whether a word belongs to the English BIP39 list used for recovery phrases.
 * @param word - Lowercase word without surrounding whitespace.
 */
export const isRecoveryWord = (word: string): boolean => wordlist.includes(word);

export async function recover(words: string, passphrase = "") {
  const normalized = words.normalize("NFKD").trim().toLowerCase().split(/\s+/);
  if (normalized.length !== 24) fail("format", "Expected 24 words");
  const phrase = normalized.join(" ");
  const entropy = mnemonicToEntropy(phrase, wordlist);
  return { entropy, seed: await mnemonicToSeed(phrase, passphrase) };
}

export function messageDigest(network: string, origin: string, message: string) {
  const url = new URL(origin);
  if (url.origin !== origin || !["https:", "http:"].includes(url.protocol)) fail("format", "Invalid origin");
  const site = utf8(origin);
  const text = utf8(message);
  if (!text.length || text.length > 4096 || new TextDecoder().decode(text) !== message)
    fail("format", "Invalid message");
  return taggedHash("bombyx/v1/dapp-message", chainId(network), le(site.length, 4), site, le(text.length, 4), text);
}

export function deriveSigner(seed: Uint8Array, net: Network, account = 0, index = 0) {
  if (seed.length !== 64 || !Object.hasOwn(networkId, net)) fail("format", "Invalid wallet seed or network");
  const digest = taggedHash(
    "bombyx/v1/wallet-key",
    seed,
    le(1, 2),
    le(networkId[net], 4),
    le(account, 4),
    le(index, 4),
  );
  const { publicKey, secretKey } = ml_dsa87.keygen(digest.subarray(0, 32));
  digest.fill(0);
  const policyBytes = concat(Uint8Array.of(1, 1), publicKey);
  const policy = toHex(policyBytes);
  const raw = addressOfPolicy(policyBytes);
  const owner = toHex(raw);
  let closed = false;
  function sign(network: string, hash: Uint8Array, context: Uint8Array) {
    if (closed || networkOf(network) !== net) fail("network", "Locked or wrong network");
    return toHex(ml_dsa87.sign(hash, secretKey, { context, extraEntropy: crypto.getRandomValues(new Uint8Array(32)) }));
  }
  function signChecked(network: string, prepared: Prepared, { tx, spent, changeAddress }: Checked): Prepared {
    if (changeAddress && changeAddress !== owner) fail("mismatch", "Unexpected change address");
    const seen = new Set<string>();
    for (const [i, input] of signedInputs(tx).entries()) {
      const id = input.txid + ":" + input.index;
      if (seen.has(id) || input.policy !== policy || !("signature" in input))
        fail("mismatch", "Invalid funding input");
      seen.add(id);
      input.signature = sign(network, sighash(chainId(network), tx, spent, i), context);
    }
    return { tx_hex: toHex(encodeTx(tx)), txid: txid(tx), spent_hex: [...prepared.spent_hex] };
  }
  return {
    policy,
    owner,
    address: addressToText(net, raw),
    close() {
      secretKey.fill(0);
      closed = true;
    },
    signMessage(network: string, origin: string, text: string) {
      return { policy, signature: sign(network, messageDigest(network, origin, text), messageContext) };
    },
    signPayment(network: string, prepared: Prepared, intent: PaymentIntent & { maxFee: bigint }): Prepared {
      if (intent.amount <= 0n || typeof intent.maxFee !== "bigint") fail("format", "Missing amount or fee limit");
      return signChecked(network, prepared, checkPayment(prepared, intent));
    },
    /**
     * Signs every funding input of a prepared contract call after `checkCall` confirms it matches the intent.
     * Change may only return to this signer; a fee above `intent.maxFee` is rejected.
     */
    signCall(network: string, prepared: Prepared, intent: CallIntent & { maxFee: bigint }): Prepared {
      if (typeof intent.maxFee !== "bigint") fail("format", "Missing fee limit");
      return signChecked(network, prepared, checkCall(prepared, intent));
    },
  };
}

export function verifyMessage(
  network: string,
  origin: string,
  text: string,
  expectedAddress: string,
  proof: { policy: string; signature: string },
) {
  try {
    const policy = fromHex(proof.policy, 2594);
    if (toHex(addressOfPolicy(policy)) !== toHex(parseAddress(expectedAddress, networkOf(network)))) return false;
    return (
      policy[0] === 1 &&
      policy[1] === 1 &&
      ml_dsa87.verify(fromHex(proof.signature, 4627), messageDigest(network, origin, text), policy.subarray(2), {
        context: messageContext,
      })
    );
  } catch {
    return false;
  }
}
