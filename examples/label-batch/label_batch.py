#!/usr/bin/env python3
"""label-batch: label the sentiment of a batch of texts with Bombyx decentralized inference.

Flow: read texts (JSONL or CSV) → one chat-completion request per line → submit as one batch through the client bridge
``bombyx-client serve --wallet`` (the wallet signs orders and receipts for the bridge; this program and the SDK hold no private keys) → wait for the batch → check each result →
write labeled JSONL and check billing (optionally, check the on-chain escrow through node RPC).

Commands:
  pair   pair the wallet with a gateway and get a bridge token (same as pairing in the web wallet)
  run    submit and fetch labels (--dry-run writes the request file without submitting)

For examples, see README.md in this directory.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import string
import sys
from pathlib import Path

from bombyx import ApiError, BatchClient, BombyxError, NodeRpc, Wallet

DEFAULT_LABELS = ("positive", "negative", "neutral")
SYSTEM_PROMPT = ("You are a sentiment classifier. Reply with exactly one word: {labels}. "
                 "No punctuation, no explanation.")


def die(msg: str):
    sys.exit(f"error: {msg}")


def read_texts(path: Path) -> list[dict]:
    if path.suffix.lower() == ".csv":
        with path.open(newline="", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            if not reader.fieldnames or "text" not in reader.fieldnames:
                die(f"{path}: CSV header must contain a 'text' column")
            rows = [dict(r) for r in reader]
    else:
        rows = []
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if line.strip():
                try:
                    rows.append(json.loads(line))
                except json.JSONDecodeError as e:
                    die(f"{path}:{n}: {e}")
    items, seen = [], set()
    for n, r in enumerate(rows, 1):
        text = r.get("text")
        if not isinstance(text, str) or not text.strip():
            die(f"{path}: row {n} has no text")
        rid = str(r.get("id") or f"row-{n}")
        if rid in seen:
            die(f"{path}: duplicate id {rid!r}")
        seen.add(rid)
        items.append({"id": rid, "text": text})
    if not items:
        die(f"{path}: no rows")
    return items


def build_requests(items: list[dict], model: str, labels: list[str], max_tokens: int) -> bytes:
    system = SYSTEM_PROMPT.format(labels=", ".join(labels))
    lines = []
    for it in items:
        body = {"model": model, "max_tokens": max_tokens, "temperature": 0,
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": it["text"]}]}
        lines.append(json.dumps({"custom_id": it["id"], "method": "POST", "url": "/v1/chat/completions", "body": body},
                                ensure_ascii=False, separators=(",", ":")))
    return ("\n".join(lines) + "\n").encode()


def normalize(answer: str) -> str:
    words = answer.strip().split()
    return words[0].strip(string.punctuation).lower() if words else ""


def collect(items: list[dict], output: str | None, errors: str | None, labels: list[str]) -> list[dict]:
    by_id: dict[str, dict] = {}
    for blob in (output, errors):
        for line in (blob or "").splitlines():
            if not line.strip():
                continue
            r = json.loads(line)
            cid = r.get("custom_id")
            if cid in by_id:
                die(f"result for {cid!r} appears twice")
            by_id[cid] = r
    want = {it["id"] for it in items}
    if set(by_id) != want:
        missing, extra = sorted(want - set(by_id)), sorted(set(by_id) - want)
        die(f"results do not match input: missing {missing[:5]}, unexpected {extra[:5]}")
    out = []
    for it in items:
        r = by_id[it["id"]]
        resp = r.get("response") or {}
        row = {"id": it["id"], "text": it["text"], "label": None, "raw": None, "error": None}
        if r.get("error") or resp.get("status_code") != 200:
            row["error"] = r.get("error") or f"status {resp.get('status_code')}"
        else:
            raw = resp["body"]["choices"][0]["message"]["content"]
            row["raw"] = raw
            label = normalize(raw)
            if label in labels:
                row["label"] = label
            else:
                row["error"] = "answer is not one of the labels"
        out.append(row)
    return out


def check_billing(c: BatchClient, batch: dict, rpc: NodeRpc | None) -> dict:
    bx = batch["bombyx"]
    metered, quote, cap = int(bx["metered"]), int(bx["quote"]), int(bx["max_price"])
    if not metered <= quote <= cap:
        die(f"billing: metered {metered} / quote {quote} / max_price {cap} out of order")
    bill = c.billing()
    mine = [b for b in bill["batches"] if b["batch"] == batch["id"]]
    if len(mine) != 1 or int(mine[0]["metered"]) != metered:
        die(f"billing: batch entry {mine} does not match batch metered {metered}")
    orders = []
    for o in bill["orders"]:
        if not o["open"]:
            continue
        budget = int(o["budget"])
        parts = int(o["settled"]) + int(o["authorized_unsettled"]) + int(o["refundable"])
        if parts != budget:
            die(f"billing: order {o['order']} budget {budget} != settled + authorized + refundable ({parts})")
        entry = {"order": o["order"], "budget": budget, "settled": int(o["settled"]),
                 "authorized_unsettled": int(o["authorized_unsettled"]), "refundable": int(o["refundable"])}
        if rpc is not None:
            info = rpc.getorder(o["order"])
            escrow = int(info["escrow"]["amount"]) if info.get("escrow") else None
            if o["open"] and escrow != budget:
                die(f"billing: order {o['order']} on-chain escrow {escrow} != budget {budget}")
            entry["escrow_on_chain"] = escrow
        orders.append(entry)
    return {"batch": batch["id"], "quote": quote, "metered": metered, "max_price": cap,
            "authorized_unsettled": int(bill["authorized_unsettled"]), "orders": orders}


def cmd_pair(a):
    w = Wallet.from_url(a.wallet)
    p = w.bridge_pair(a.gateway, a.index, a.cap)
    tf = Path(a.token_out)
    tf.write_text(p["token"] + "\n")
    tf.chmod(0o600)
    print(json.dumps({"pairing": p["pairing"]["id"], "address": p["pairing"]["address"], "cap": p["pairing"]["cap"],
                      "token_file": str(tf)}))


def cmd_run(a):
    labels = [x.strip().lower() for x in a.labels.split(",") if x.strip()]
    items = read_texts(Path(a.input))
    requests = build_requests(items, a.model, labels, a.max_tokens)
    if a.requests_out:
        Path(a.requests_out).write_bytes(requests)
    if a.dry_run:
        print(f"wrote {len(items)} requests to {a.requests_out or '(nowhere: give --requests-out)'}")
        return

    key = a.api_key or os.environ.get("BOMBYX_API_KEY") or die("give --api-key or set BOMBYX_API_KEY")
    c = BatchClient(a.bridge, key)
    rpc = NodeRpc(a.rpc, cookie_file=a.rpc_cookie) if a.rpc else None

    f = c.upload_file(requests, "label-requests.jsonl")
    b = c.create_batch(f["id"], metadata={"app": "label-batch"}, max_price_atoms=a.max_price)
    print(f"batch {b['id']}: {len(items)} texts, waiting …", file=sys.stderr)
    done = c.wait_batch(b["id"], interval=a.poll, timeout=a.timeout)
    if done["status"] != "completed":
        die(f"batch {done['id']} ended {done['status']}: {json.dumps(done.get('errors'))}")
    output, errors = c.results(done)
    rows = collect(items, output, errors, labels)

    with open(a.out, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    summary = check_billing(c, done, rpc)
    summary["labeled"] = sum(r["label"] is not None for r in rows)
    summary["failed"] = len(rows) - summary["labeled"]
    if a.summary:
        Path(a.summary).write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary))
    if a.strict and summary["failed"]:
        die(f"{summary['failed']} of {len(rows)} texts got no valid label (see {a.out})")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("pair", help="pair the wallet with a gateway, write the bridge token file")
    p.add_argument("--wallet", required=True, help="wallet URL printed by `bombyxd wallet serve` (with #token=…)")
    p.add_argument("--gateway", required=True, help="gateway address (dbx1…) the bridge will open orders with")
    p.add_argument("--index", type=int, default=0, help="wallet address index that pays for orders (default 0)")
    p.add_argument("--cap", type=int, required=True, help="spending cap for the bridge, in atoms")
    p.add_argument("--token-out", required=True, help="where to write the bridge token (mode 0600)")
    p.set_defaults(fn=cmd_pair)

    r = sub.add_parser("run", help="label texts through the client bridge")
    r.add_argument("input", help="texts: .jsonl ({\"id\"?, \"text\"} per line) or .csv (header with text[,id])")
    r.add_argument("--out", default="labels.jsonl", help="labeled output JSONL (default labels.jsonl)")
    r.add_argument("--bridge", default=os.environ.get("BOMBYX_BRIDGE_URL", "http://127.0.0.1:8090"))
    r.add_argument("--api-key", help="bridge API key (or BOMBYX_API_KEY)")
    r.add_argument("--model", default="toy-1")
    r.add_argument("--labels", default=",".join(DEFAULT_LABELS), help="comma separated label set")
    r.add_argument("--max-tokens", type=int, default=4)
    r.add_argument("--max-price", type=int, help="per-batch price cap in atoms (may only lower the bridge cap)")
    r.add_argument("--rpc", help="node JSON-RPC URL, to check the on-chain escrow")
    r.add_argument("--rpc-cookie", help="node RPC cookie file")
    r.add_argument("--summary", help="also write the billing summary JSON here")
    r.add_argument("--requests-out", help="write the generated request JSONL here")
    r.add_argument("--dry-run", action="store_true", help="only build requests (with --requests-out)")
    r.add_argument("--strict", action="store_true", help="exit 1 if any text has no valid label")
    r.add_argument("--poll", type=float, default=1.0, help="poll interval, seconds")
    r.add_argument("--timeout", type=float, default=600.0, help="give up after this many seconds")
    r.set_defaults(fn=cmd_run)

    a = ap.parse_args()
    try:
        a.fn(a)
    except (ApiError, BombyxError) as e:
        die(str(e))


if __name__ == "__main__":
    main()
