#!/usr/bin/env bash
# Experiment B — distributed oracle quorum, end to end.
#
#   1. start a Hardhat node
#   2. deploy SC1-SC7
#   3. deploy SC7Q + fund/register 3 replicas + register bench HP/patient + consent
#   4. start 3 replica bridges
#   5. run the feasibility harness
#   6. FAILOVER: kill replica 2 (quorum 2-of-3 still met) -> re-run
#   7. FAILOVER: kill replica 1 (only 1 of 3 left, quorum unreachable) -> re-run
#
# Run from Blockchain/.  Logs land in network-multinode/results/.
set -uo pipefail

OUT="network-multinode/results"
mkdir -p "$OUT"
PRESCRIPTIONS="${PRESCRIPTIONS:-200}"

cleanup() {
  echo "--- cleaning up ---"
  for p in "${REPLICA_PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done
  [ -n "${NODE_PID:-}" ] && kill "$NODE_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT

echo "=== 1. hardhat node (interval mining, ~1s blocks) ==="
# Interval mining is required: bench-oracle.js queues K transactions with
# explicit nonces, which automining rejects. See hardhat.config.js.
DCBA_INTERVAL_MINING=1 npx hardhat node > "$OUT/BF-hardhat-node.log" 2>&1 &
NODE_PID=$!
for i in $(seq 1 60); do
  if grep -q "Started HTTP and WebSocket JSON-RPC server" "$OUT/BF-hardhat-node.log" 2>/dev/null; then break; fi
  sleep 1
done
grep -q "Started HTTP" "$OUT/BF-hardhat-node.log" || { echo "hardhat node failed to start"; tail -20 "$OUT/BF-hardhat-node.log"; exit 1; }
echo "hardhat node up (pid $NODE_PID)"

echo "=== 2. deploy SC1-SC7 ==="
npx hardhat run scripts/deploy.js --network localhost > "$OUT/BF-deploy.log" 2>&1 || { tail -20 "$OUT/BF-deploy.log"; exit 1; }
tail -3 "$OUT/BF-deploy.log"

echo "=== 3. setup oracle quorum (N=3, M=2) ==="
node scripts/setup-oracle-quorum.js --replicas 3 --quorum 2 > "$OUT/BF-setup-quorum.log" 2>&1 || { tail -30 "$OUT/BF-setup-quorum.log"; exit 1; }
cat "$OUT/BF-setup-quorum.log"

echo "=== 4. start 3 replicas ==="
rm -f oracle/metrics/replica-fixed-*.jsonl
REPLICA_PIDS=()
for id in 0 1 2; do
  node oracle/bridge-distributed-fixed.js --id "$id" > "$OUT/BF-replica-$id.log" 2>&1 &
  REPLICA_PIDS+=($!)
  echo "  replica $id -> pid ${REPLICA_PIDS[-1]}"
done
sleep 6
for id in 0 1 2; do grep -q "listening for SC3 RecordAdded" "$OUT/BF-replica-$id.log" || echo "  WARN replica $id may not be listening"; done

echo "=== 5. harness: all 3 replicas healthy ==="
node oracle/bench-oracle.js --prescriptions "$PRESCRIPTIONS" 2>&1 | tee "$OUT/BF1-quorum-3of3-healthy.log"

echo
echo "=== 6. FAILOVER: kill replica 2 (2 of 3 alive, quorum M=2 still satisfiable) ==="
kill "${REPLICA_PIDS[2]}" 2>/dev/null || true
sleep 3
node oracle/bench-oracle.js --prescriptions "$PRESCRIPTIONS" --timeout 90 2>&1 | tee "$OUT/BF2-quorum-1-replica-down.log"

echo
echo "=== 7. FAILOVER: kill replica 1 (1 of 3 alive, quorum M=2 UNREACHABLE) ==="
kill "${REPLICA_PIDS[1]}" 2>/dev/null || true
sleep 3
node oracle/bench-oracle.js --prescriptions 40 --timeout 45 2>&1 | tee "$OUT/BF3-quorum-2-replicas-down.log"

echo
echo "=== done — logs in $OUT/B*.log ==="
