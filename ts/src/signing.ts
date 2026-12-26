import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { entropyToMnemonic, mnemonicToEntropy, mnemonicToSeed } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { ALG_ML_DSA_65, POLICY_LEN, SIG_LEN, addressOfPolicy, addressToText, chainId, checkPolicy, parseAddress, networkOf, type Network } from "./address.js";
import { concat, fail, fromHex, le, taggedHash, toHex, utf8 } from "./bytes.js";
import { encodeTx, sighash, signedInputs, txid } from "./tx.js";
import { checkCall, checkPayment, type CallIntent, type Checked, type PaymentIntent, type Prepared } from "./verify.js";

const networkId = { main: 0, test: 1, dev: 2 } as const;
const messageContext = utf8("bombyx/v1/dapp-message/ml-dsa-65");
const context = utf8("bombyx/v1/ml-dsa-65");

/**
 * Creates a 24-word English BIP39 recovery phrase.
 * @param entropy - Exactly 32 bytes of entropy. Defaults to random bytes from Web Crypto.
 * @returns The recovery words separated by spaces.
 * @throws BombyxError if the entropy is not 32 bytes long.
 */
export function recoveryWords(entropy = crypto.getRandomValues(new Uint8Array(32)) as Uint8Array): string {
  if (entropy.length !== 32) fail("format", "Expected 32 bytes of entropy");
  return entropyToMnemonic(entropy, wordlist);
}

/**
 * Reports whether a word belongs to the English BIP39 list used for recovery phrases.
 * @param word - Lowercase word without surrounding whitespace.
 * @returns Whether the list contains the exact word.
 */
export const isRecoveryWord = (word: string): boolean => wordlist.includes(word);

/**
 * Validates a recovery phrase and derives its wallet seed.
 * @param words - A 24-word English BIP39 phrase. Case and whitespace are normalized.
 * @param passphrase - BIP39 passphrase, empty by default.
 * @returns The original 32 bytes of entropy and the 64-byte seed for `deriveSigner`.
 * @throws If the word count, vocabulary, or checksum is invalid.
 */
export async function recover(words: string, passphrase = ""): Promise<{
  /** Entropy encoded by the phrase. */
  entropy: Uint8Array;
  /** Wallet seed derived from the phrase and passphrase. */
  seed: Uint8Array;
}> {
  const normalized = words.normalize("NFKD").trim().toLowerCase().split(/\s+/);
  if (normalized.length !== 24) fail("format", "Expected 24 words");
  const phrase = normalized.join(" ");
  const entropy = mnemonicToEntropy(phrase, wordlist);
  return { entropy, seed: await mnemonicToSeed(phrase, passphrase) };
}

/**
 * Binds a message to a chain and web origin for signing.
 * @param network - Full chain name, including any suffix.
 * @param origin - Canonical HTTP or HTTPS origin without a trailing slash.
 * @param message - Message text occupying 1 to 4096 UTF-8 bytes.
 * @returns The 48-byte message digest.
 * @throws If the origin is invalid or the message fails the UTF-8 or length check.
 */
export function messageDigest(network: string, origin: string, message: string): Uint8Array {
  const url = new URL(origin);
  if (url.origin !== origin || !["https:", "http:"].includes(url.protocol)) fail("format", "Invalid origin");
  const site = utf8(origin);
  const text = utf8(message);
  if (!text.length || text.length > 4096 || new TextDecoder().decode(text) !== message)
    fail("format", "Invalid message");
  return taggedHash("bombyx/v1/dapp-message", chainId(network), le(site.length, 4), site, le(text.length, 4), text);
}

/**
 * Derives an ML-DSA-65 signer for one wallet address.
 * @param seed - The 64-byte seed returned by `recover`.
 * @param net - Address network class.
 * @param account - Unsigned 32-bit account number, defaulting to zero.
 * @param index - Unsigned 32-bit address index within the account, defaulting to zero.
 * @returns A signer for messages, payments, and contract calls. Call `close()` to erase its secret key.
 * @throws If the seed length, network, account, or index is invalid.
 */
export function deriveSigner(seed: Uint8Array, net: Network, account = 0, index = 0): {
  /** Single-key spending policy as lowercase hexadecimal text. */
  policy: string;
  /** Raw address as 64 lowercase hexadecimal digits. */
  owner: string;
  /** Bech32m address for the selected network. */
  address: string;
  /** Erases the secret key and disables further signing. */
  close(): void;
  /** Signs a message bound to the full chain name and web origin. */
  signMessage(network: string, origin: string, text: string): {
    /** Signer's single-key spending policy as hexadecimal text. */
    policy: string;
    /** ML-DSA-65 signature as hexadecimal text. */
    signature: string;
  };
  /** Checks the payment intent, change address, and fee limit before signing the funding inputs. */
  signPayment(network: string, prepared: Prepared, intent: PaymentIntent & {
    /** Maximum fee in atoms. */
    maxFee: bigint;
  }): Prepared;
  /**
   * Signs every funding input of a prepared contract call after `checkCall` confirms it matches the intent.
   * Change may only return to this signer. A fee above `intent.maxFee` is rejected.
   */
  signCall(network: string, prepared: Prepared, intent: CallIntent & {
    /** Maximum fee in atoms. */
    maxFee: bigint;
  }): Prepared;
} {
  if (seed.length !== 64 || !Object.hasOwn(networkId, net)) fail("format", "Invalid wallet seed or network");
  const digest = taggedHash(
    "bombyx/v1/wallet-key",
    seed,
    le(ALG_ML_DSA_65, 2),
    le(networkId[net], 4),
    le(account, 4),
    le(index, 4),
  );
  const { publicKey, secretKey } = ml_dsa65.keygen(digest.subarray(0, 32));
  digest.fill(0);
  const policyBytes = concat(Uint8Array.of(1, ALG_ML_DSA_65), publicKey);
  const policy = toHex(policyBytes);
  const raw = addressOfPolicy(policyBytes);
  const owner = toHex(raw);
  let closed = false;
  function sign(network: string, hash: Uint8Array, context: Uint8Array) {
    if (closed || networkOf(network) !== net) fail("network", "Locked or wrong network");
    return toHex(ml_dsa65.sign(hash, secretKey, { context, extraEntropy: crypto.getRandomValues(new Uint8Array(32)) }));
  }
  function signChecked(network: string, prepared: Prepared, { tx, spent, changeAddress }: Checked): Prepared {
    if (changeAddress && changeAddress !== owner) fail("mismatch", "Unexpected change address");
    const seen = new Set<string>();
    for (const [i, input] of signedInputs(tx).entries()) {
      const id = input.txid + ":" + input.index;
      const ref = !("policy" in input) && input.sigs.length === 1 && input.sigs[0]!.key_index === 0;
      const own = "signature" in input && input.policy === policy;
      const lock = spent[i]!.lock;
      const spentBy = (lock.type === "pay" || lock.type === "timed") && lock.address === owner;
      if (seen.has(id) || !(own || ref) || !spentBy) fail("mismatch", "Invalid funding input");
      seen.add(id);
      const s = sign(network, sighash(chainId(network), tx, spent, i), context);
      if ("signature" in input) input.signature = s;
      else input.sigs[0]!.signature = s;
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
    signCall(network: string, prepared: Prepared, intent: CallIntent & { maxFee: bigint }): Prepared {
      if (typeof intent.maxFee !== "bigint") fail("format", "Missing fee limit");
      return signChecked(network, prepared, checkCall(prepared, intent));
    },
  };
}

/**
 * Verifies a signed message against the expected address, chain, and web origin.
 * @param network - Full chain name used for signing.
 * @param origin - Canonical HTTP or HTTPS origin used for signing.
 * @param text - Original message text.
 * @param expectedAddress - Expected signer address in Bech32m or hexadecimal form.
 * @param proof - Policy and signature returned by `signMessage`.
 * @returns True for a matching address and valid signature, false for invalid or mismatched inputs.
 */
export function verifyMessage(
  network: string,
  origin: string,
  text: string,
  expectedAddress: string,
  proof: {
    /** Single-key spending policy as lowercase hexadecimal text. */
    policy: string;
    /** ML-DSA-65 signature as lowercase hexadecimal text. */
    signature: string;
  },
): boolean {
  try {
    const policy = fromHex(proof.policy, POLICY_LEN);
    checkPolicy(policy);
    if (toHex(addressOfPolicy(policy)) !== toHex(parseAddress(expectedAddress, networkOf(network)))) return false;
    return (
      ml_dsa65.verify(fromHex(proof.signature, SIG_LEN), messageDigest(network, origin, text), policy.subarray(2), {
        context: messageContext,
      })
    );
  } catch {
    return false;
  }
}
