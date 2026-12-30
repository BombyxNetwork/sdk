"""Build Bombyx applications with node RPC, explorer, wallet API, and AI service clients.

The SDK also provides address conversion, transaction encoding, AI service order
authorization, contract IDL helpers, and transaction intent checks. Amounts in
encoded dictionaries and API responses are decimal strings in atoms unless a
helper explicitly accepts or returns integers; 1 BOMX = 100 000 000 atoms.

Attributes:
    __version__: Installed SDK version string."""
from ._bytes import ATOMS_PER_BOMX, MAX_AMOUNT, U64_MAX, BombyxError, Tag, from_hex, tagged_hash, tagged_hash32
from .address import (HRP, NETWORK_NAME, NETWORKS, POLICY_LEN, SIG_LEN, address_from_text, address_of_policy,
                      address_to_text, chain_id, network_of, parse_address)
from .auth import (AUTH_KINDS, AuthFile, auth_message, auth_signer, decode_auth, decode_terms, encode_auth,
                   encode_terms, order_id, parse_auth_file)
from .codec import AUTH, LOCK, OUTPUT, PREV, TERMS, TX, decode, encode
from .contract import (BUILTIN_ERRORS, Idl, IdlType, decode_account, decode_event, decode_receipt_events, decode_seeds,
                       deploy_deposit, encode_instruction, encode_seeds, error_name, loader_id, min_balance, parse_idl, pda,
                       program_id, program_meta_id, salted_program_id, system_program_id, wasm_idl_section, SYSTEM_PROGRAMS)
from .tx import (decode_output, decode_tx, encode_output, encode_stripped, encode_tx, sighash, signed_inputs, txid,
                 wtxid)
from .verify import Checked, check_call, check_deploy, check_payment

__version__ = "0.6.0"
from ._http import ApiError
from .client import EMBEDDING_ENDPOINT, EXTRACT_ARTICLE_ENDPOINT, RERANK_ENDPOINT, BatchClient, embedding_line, extract_article_line, rerank_line
from .explorer import Explorer
from .openai_compat import openai_client
from .rpc import NodeRpc, RpcError, RpcSocket, Subscription, WsClosed, local_node, local_node_cookie, read_cookie
from .wallet import Authorized, SentTx, Wallet, format_bomx

__all__ = [
    "ATOMS_PER_BOMX", "MAX_AMOUNT", "U64_MAX", "BombyxError", "Tag", "from_hex", "tagged_hash",
    "tagged_hash32",
    "HRP", "NETWORK_NAME", "NETWORKS", "POLICY_LEN", "SIG_LEN", "address_from_text", "address_of_policy",
    "address_to_text", "chain_id", "network_of", "parse_address",
    "AUTH_KINDS", "AuthFile", "auth_message", "auth_signer", "decode_auth", "decode_terms", "encode_auth",
    "encode_terms", "order_id", "parse_auth_file",
    "AUTH", "LOCK", "OUTPUT", "PREV", "TERMS", "TX", "decode", "encode",
    "BUILTIN_ERRORS", "Idl", "IdlType", "decode_account", "decode_event", "decode_receipt_events", "decode_seeds",
    "deploy_deposit", "encode_instruction", "encode_seeds", "error_name", "loader_id", "min_balance", "parse_idl",
    "pda", "program_id", "program_meta_id", "salted_program_id", "system_program_id", "wasm_idl_section", "SYSTEM_PROGRAMS",
    "decode_output", "decode_tx", "encode_output", "encode_stripped", "encode_tx", "sighash",
    "signed_inputs", "txid", "wtxid",
    "Checked", "check_call", "check_deploy", "check_payment",
    "ApiError",
    "BatchClient", "EMBEDDING_ENDPOINT", "EXTRACT_ARTICLE_ENDPOINT", "RERANK_ENDPOINT",
    "embedding_line", "extract_article_line", "rerank_line",
    "Explorer",
    "openai_client",
    "NodeRpc", "RpcError", "RpcSocket", "Subscription", "WsClosed", "local_node", "local_node_cookie",
    "read_cookie",
    "Authorized", "SentTx", "Wallet", "format_bomx",
]
