import json
import os
import sys
import time
from pathlib import Path

from bombyx import (BatchClient, NodeRpc, Wallet, deploy_deposit, encode_instruction, min_balance, parse_address, parse_idl,
                    pda)

env = os.environ.__getitem__
rpc = NodeRpc(env("E2E_RPC_URL"), cookie_file=env("E2E_RPC_COOKIE"))
wallet = Wallet(env("E2E_WALLET_URL"), env("E2E_WALLET_TOKEN"))


def ok(what, got, want):
    if got != want:
        sys.exit(f"FAIL {what}: got {got!r}, want {want!r}")
    print(f"  ok  {what} = {got}")


def confirmed(txid):
    for _ in range(600):
        t = rpc.gettx(txid)
        if t and t.get("height") is not None:
            return t
        time.sleep(0.2)
    sys.exit(f"TIMEOUT waiting for {txid}")


def held(address):
    return sum(int(u["amount"]) for u in rpc.getutxos(address))


def on_chain():
    return sum(held(a["address"]) for a in wallet.addresses()["addresses"])


def chain_phase():
    _, net = wallet.network()
    start = on_chain()
    print(f"[py] wallet on chain {start} atoms")

    print("[py] == transfer 1.5 BOMX")
    to = env("E2E_TO")
    before = held(to)
    pay = wallet.send(to, 150_000_000, max_fee=1_000_000)
    confirmed(pay.txid)
    ok("recipient received", held(to) - before, 150_000_000)

    print("[py] == deploy the token contract")
    code = Path(env("E2E_WASM")).read_bytes().hex()
    dep = wallet.deploy(code, max_fee=50_000_000)
    confirmed(dep.txid)
    program = dep.prepared["program_id"]
    ok("program executable", (rpc.getaccount(program) or {}).get("executable"), True)
    ok("deploy locked = deploy_deposit(code)", dep.checked.locked, deploy_deposit(len(code) // 2))

    print("[py] == call init_mint (authority = deployment change address; from_index makes it the signer)")
    authority = dep.checked.change_address
    auth_index = next(a["index"] for a in wallet.addresses()["addresses"] if parse_address(a["address"], net).hex() == authority)
    idl = parse_idl(Path(env("E2E_IDL")).read_text())
    mint = pda(program, [b"mint", bytes.fromhex(authority), b"SILK"])
    data = encode_instruction(idl, "init_mint", {"tag": "text:SILK", "authority": authority, "decimals": 8})
    deposit = {"account": 0, "amount": min_balance(42)}
    call = wallet.call_contract(program, [{"id": mint, "writable": True}], data.hex(), deposit, max_fee=50_000_000,
                                 from_index=auth_index)
    ok("simulation ok", call.prepared["simulation"]["ok"], True)
    ok("call signer = authority", parse_address(call.prepared["refund_address"], net).hex(), authority)
    call_tx = confirmed(call.txid)
    ok("mint account balance = deposit", int((rpc.getaccount(mint) or {}).get("balance", -1)), deposit["amount"])
    receipt = next(r for r in rpc.getreceipts(call_tx["block"]) if r["tx"] == call_tx["index"])
    refund = (int(call.prepared["gas_limit"]) - receipt["gas_used"]) * int(call.prepared["gas_price"])
    ok("unused gas refunded", sum(int(o["amount"]) for o in receipt["appended"]), refund)

    spent = 150_000_000 + pay.checked.fee + dep.checked.locked + dep.checked.fee + call.checked.locked + call.checked.fee - refund
    ok("wallet on chain after 3 txs", on_chain(), start - spent)

    print("[py] == pair with the bridge (address holding the remaining coins)")
    index = max(a["index"] for a in wallet.addresses()["addresses"] if held(a["address"]))
    pair = wallet.bridge_pair(env("E2E_GATEWAY"), index, int(env("E2E_CAP")))
    tf = Path(env("E2E_BRIDGE_TOKEN_FILE"))
    tf.write_text(pair["token"] + "\n")
    tf.chmod(0o600)
    Path(env("E2E_STATE")).write_text(json.dumps({"balance": start - spent, "pairing": pair["pairing"]["id"]}))
    print(f"[py] paired index {index}")


def ai_phase():
    st = json.loads(Path(env("E2E_STATE")).read_text())
    c = BatchClient(env("E2E_BRIDGE_URL"), env("E2E_BRIDGE_KEY"))
    print("[py] == run a batch of AI tasks through the bridge")
    f = c.upload_file(Path(env("E2E_INPUT")).read_bytes(), "in.jsonl")
    idem = f"e2e-py-{f['id']}"
    b = c.create_batch(f["id"], idempotency_key=idem)
    ok("idempotent replay = same batch", c.create_batch(f["id"], idempotency_key=idem)["id"], b["id"])
    done = c.wait_batch(b["id"], interval=0.3, timeout=240)
    ok("batch status", done["status"], "completed")
    output, _ = c.results(done)
    ok("output = dev-echo", output == Path(env("E2E_EXPECT")).read_text(), True)
    bill = c.billing()
    ok("orders opened", len(bill["orders"]), 1)
    budget = int(env("E2E_BUDGET"))
    info = rpc.getorder(bill["orders"][0]["order"])
    ok("escrow holds the budget", int(info["escrow"]["amount"]), budget)
    ok("billing authorized = metered", int(bill["authorized_unsettled"]), int(done["bombyx"]["metered"]))
    ok("wallet on chain after order", on_chain(), st["balance"] - budget)
    p = next(x for x in wallet.bridge_pairings()["pairings"] if x["id"] == st["pairing"])
    ok("pairing spent = budget", int(p["spent"]), budget)
    print("[py] PASS")


if __name__ == "__main__":
    {"chain": chain_phase, "ai": ai_phase}[sys.argv[1]]()
