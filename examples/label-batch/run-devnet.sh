#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
CHAIN="$ROOT/bombyx/chain"
T0=$SECONDS

python3 -c 'import sys; assert sys.version_info >= (3, 10), "need Python >= 3.10"'
echo "== Build bombyxd / bombyx-gw / bombyx-client (release)"
(cd "$CHAIN" && cargo build --release -p bombyxd -p bombyx-gateway -p bombyx-client)
BIN="$CHAIN/target/release/bombyxd"
GWB="$CHAIN/target/release/bombyx-gw"
CLB="$CHAIN/target/release/bombyx-client"
APP=(env PYTHONPATH="$ROOT/python" PYTHONDONTWRITEBYTECODE=1 python3 "$HERE/label_batch.py")

D="$(mktemp -d)"
trap 'kill $(jobs -p) 2>/dev/null || true; wait 2>/dev/null || true; echo "logs kept in $D"' EXIT
P=$((21000 + RANDOM % 400))
R1=127.0.0.1:$((P+1)); GWA=127.0.0.1:$((P+2)); WL=127.0.0.1:$((P+3)); BL=127.0.0.1:$((P+4))
CK="$D/n1.cookie"
RA=(--rpc "$R1" --rpc-cookie "$CK")
rpc() { "$BIN" rpc "${RA[@]}" "$@"; }
coins_at_least() { [ "$(rpc getutxos "[\"$1\"]" | jq length)" -ge "$2" ]; }
held() { rpc getutxos "[\"$1\"]" | jq '[.[] | .amount | tonumber] | add // 0'; }
wait_for() {
  local what=$1 secs=$2; shift 2
  for _ in $(seq $((secs * 4))); do "$@" >/dev/null 2>&1 && return 0; sleep 0.25; done
  echo "TIMEOUT: $what"; exit 1
}
fail() { echo "FAIL: $*"; exit 1; }
BOMX=100000000
BUDGET=$((5 * BOMX))

for k in miner prov gw arb; do "$BIN" keygen --out "$D/$k" >/dev/null; done
addr() { "$BIN" address --key "$D/$1"; }
PROV=$(addr prov); GW=$(addr gw); ARB=$(addr arb)
"$GWB" dev-model --dir "$D/model" --price-in 500000000 --price-out 125000000 >/dev/null

echo "== Premine until rewards settle; two provider bonds"
source "$CHAIN/scripts/devnet-lib.sh"
devnet_vote_key
devnet_premine "$D/n1.redb" "$D/miner"
"$BIN" --data "$D/n1.redb" run --listen 127.0.0.1:$((P+0)) --json-rpc "$R1" "${VOTE[@]}" \
  --mine-key "$D/miner" --mine-interval-ms 200 2>"$D/node.log" &
wait_for "node up" 30 rpc getinfo
send() { "$BIN" node-send "${RA[@]}" --key "$D/miner" --to "$1" --amount "$2" >/dev/null; }
send "$PROV" 10; wait_for "provider funded" 60 coins_at_least "$PROV" 1
send "$PROV" 10; wait_for "provider funded twice" 60 coins_at_least "$PROV" 2

echo "== Gateway; provider auto-accepts orders with toy_labeler.py as its model"
"$GWB" serve --data "$D/gw.d" --key "$D/gw" "${RA[@]}" --listen "$GWA" \
  --manifest "$D/model/manifest.json" --tokenizer "$D/model/tokenizer.json" 2>"$D/gw.log" &
wait_for "gateway up" 20 grep -q "listening on" "$D/gw.log"
"$GWB" provider work --gateway "$GWA" --key "$D/prov" --dir "$D/pdir" --cmd "python3 $HERE/toy_labeler.py" \
  --workers 2 --interval-ms 300 --heartbeat-secs 5 --auto-accept "${RA[@]}" --arbitrator "$ARB" \
  --max-budget 10 --max-bond-ratio 500 --max-bond-total 4 >"$D/provider.log" 2>&1 &

echo "== New wallet, fund 30 BOMX, wallet serve"
export BOMBYX_WALLET_PASSWORD="pw-label-batch"
"$BIN" wallet create --file "$D/w.json" --kdf-mem-mib 64 --yes >"$D/create.out" 2>/dev/null
A0=$(awk '/^address/{print $2}' "$D/create.out")
send "$A0" 30; wait_for "wallet funded" 60 coins_at_least "$A0" 1
"$BIN" wallet serve --file "$D/w.json" "${RA[@]}" --listen "$WL" --idle-lock-mins 0 >"$D/serve.out" 2>"$D/serve.log" &
wait_for "wallet up" 20 grep -q "#token=" "$D/serve.out"
WURL=$(grep -o 'http://[^ ]*#token=[^ ]*' "$D/serve.out" | head -1)
WTOKEN=${WURL##*#token=}
wget_api() { curl -fsS -H "authorization: Bearer $WTOKEN" "http://$WL$1"; }
wallet_on_chain() { local s=0 a; for a in $(wget_api /api/addresses | jq -r '.addresses[].address'); do s=$((s + $(held "$a"))); done; echo $s; }
START=$(wallet_on_chain)
[ "$START" = $((30 * BOMX)) ] || fail "wallet start $START"

echo "== label_batch.py pair: pair wallet with gateway (6 BOMX allowance), write the bridge token to a file"
"${APP[@]}" pair --wallet "$WURL" --gateway "$GW" --index 0 --cap $((6 * BOMX)) --token-out "$D/bridge.token" | tee "$D/pair.json"
PAIRING=$(jq -r .pairing "$D/pair.json")

echo "== Customer bridge signs with the wallet (no --key)"
"$CLB" keys create --data "$D/bridge" --label label-batch >"$D/apikey"
"$CLB" serve --data "$D/bridge" --wallet "$WL" --wallet-token-file "$D/bridge.token" --gateway "$GWA" "${RA[@]}" --listen "$BL" \
  --provider "$PROV" --arbitrator "$ARB" --bond 2 --deposit 1 --max-penalty 1 \
  --challenge-blocks 20 --review-blocks 60 --arb-blocks 60 \
  --min-budget 5 --max-batch-price 5 --deliver-in 120 --poll-ms 300 2>"$D/bridge.log" &
wait_for "bridge up" 20 grep -q "listening on" "$D/bridge.log"

echo "== label_batch.py run texts.csv"
BOMBYX_API_KEY="$(cat "$D/apikey")" "${APP[@]}" run "$HERE/texts.csv" --bridge "http://$BL" \
  --out "$D/labels.jsonl" --summary "$D/summary.json" --rpc "http://$R1" --rpc-cookie "$CK" \
  --poll 0.3 --timeout 240 --strict

echo "== Checks"
ok() { [ "$2" = "$3" ] || fail "$1: got $2, want $3"; echo "  ok  $1 = $2"; }
ok "labels" "$(jq -c '[.id, .label]' "$D/labels.jsonl" | tr -d '\n')" \
  '["r1","positive"]["r2","negative"]["r3","neutral"]["r4","positive"]["r5","negative"]["r6","neutral"]'
ok "errors" "$(jq -s '[.[] | select(.error != null)] | length' "$D/labels.jsonl")" 0
ok "orders opened" "$(jq '.orders | length' "$D/summary.json")" 1
ok "order budget" "$(jq '.orders[0].budget' "$D/summary.json")" "$BUDGET"
ok "escrow on chain = budget" "$(jq '.orders[0].escrow_on_chain' "$D/summary.json")" "$BUDGET"
ok "authorized unsettled = metered" "$(jq '.authorized_unsettled' "$D/summary.json")" "$(jq '.metered' "$D/summary.json")"
ok "wallet on chain" "$(wallet_on_chain)" $((START - BUDGET))
ok "pairing spent = budget" "$(wget_api /api/bridge/pairings | jq -r --arg p "$PAIRING" '.pairings[] | select(.id == $p) | .spent')" "$BUDGET"
echo "PASS label-batch on devnet ($((SECONDS - T0))s)"
