#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
CHAIN="$ROOT/bombyx/chain"
T0=$SECONDS

echo "== Build bombyxd (release) and standard contracts"
(cd "$CHAIN" && cargo build --release -p bombyxd)
BIN="$CHAIN/target/release/bombyxd"
(cd "$CHAIN" && "$BIN" contract build --dir contracts) | sed 's/^/  /'
WASM="$CHAIN/contracts/target/wasm32v1-none/release/bombyx_std_brc1.wasm"
[ -f "$WASM" ] || { echo "FAIL: $WASM not built"; exit 1; }

echo "== Build @bombyx/sdk and this example"
(cd "$ROOT/ts" && { [ -d node_modules ] || npm install --no-audit --no-fund; } && npm run -s build)
(cd "$HERE" && { [ -d node_modules ] || npm install --no-audit --no-fund; } && npm run -s build)

D="$(mktemp -d)"
trap 'kill $(jobs -p) 2>/dev/null || true; wait 2>/dev/null || true; echo "logs kept in $D"' EXIT
P=$((21500 + RANDOM % 400))
R1=127.0.0.1:$((P+1))
CK="$D/n1.cookie"
RA=(--rpc "$R1" --rpc-cookie "$CK")
rpc() { "$BIN" rpc "${RA[@]}" "$@"; }
coins_at_least() { [ "$(rpc getutxos "[\"$1\"]" | jq length)" -ge "$2" ]; }
wait_for() {
  local what=$1 secs=$2; shift 2
  for _ in $(seq $((secs * 4))); do "$@" >/dev/null 2>&1 && return 0; sleep 0.25; done
  echo "TIMEOUT: $what"; exit 1
}

source "$CHAIN/scripts/devnet-lib.sh"
"$BIN" keygen --out "$D/miner" >/dev/null
echo "== Premine until rewards settle"
devnet_vote_key
devnet_premine "$D/n1.redb" "$D/miner"
"$BIN" --data "$D/n1.redb" run --listen 127.0.0.1:$((P+0)) --json-rpc "$R1" "${VOTE[@]}" \
  --mine-key "$D/miner" --mine-interval-ms 200 2>"$D/node.log" &
wait_for "node up" 30 rpc getinfo

new_wallet() {
  local n=$1 amount=$2 port=$3 a
  BOMBYX_WALLET_PASSWORD="pw-$n" "$BIN" wallet create --file "$D/$n.json" --kdf-mem-mib 64 --yes >"$D/$n.create" 2>/dev/null
  a=$(awk '/^address/{print $2}' "$D/$n.create")
  "$BIN" node-send "${RA[@]}" --key "$D/miner" --to "$a" --amount "$amount" >/dev/null
  wait_for "$n funded" 60 coins_at_least "$a" 1
  BOMBYX_WALLET_PASSWORD="pw-$n" "$BIN" wallet serve --file "$D/$n.json" "${RA[@]}" --listen "127.0.0.1:$port" \
    --idle-lock-mins 0 >"$D/$n.serve" 2>"$D/$n.log" &
  wait_for "$n wallet up" 20 grep -q "#token=" "$D/$n.serve"
  grep -o 'http://[^ ]*#token=[^ ]*' "$D/$n.serve" | head -1
}
echo "== Two wallets: Alice 30 BOMX, Bob 5 BOMX"
ALICE=$(new_wallet alice 30 $((P+2)))
BOB=$(new_wallet bob 5 $((P+3)))

echo "== token-dapp"
BOMBYX_RPC_URL="http://$R1" BOMBYX_RPC_COOKIE="$CK" ALICE_WALLET="$ALICE" BOB_WALLET="$BOB" \
  BRC1_WASM="$WASM" BRC1_IDL="$CHAIN/contracts/standards/brc1/brc1.idl.json" TOKEN_TAG=SILK \
  node "$HERE/dist/token-dapp.js"
echo "PASS token-dapp on devnet ($((SECONDS - T0))s)"
