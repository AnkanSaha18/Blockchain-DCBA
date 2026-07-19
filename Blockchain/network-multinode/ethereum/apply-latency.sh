#!/usr/bin/env bash
# Injects (or clears) symmetric WAN-like latency on every validator node's eth0
# interface in an N-node Clique cluster, emulating geographic distribution.
# Usage: ./apply-latency.sh <N> <delay_ms>   (delay_ms=0 clears/resets netem)
set -euo pipefail
cd "$(dirname "$0")"

N="${1:?Usage: apply-latency.sh <N> <delay_ms>}"
DELAY_MS="${2:?Usage: apply-latency.sh <N> <delay_ms>}"

for i in $(seq 0 $((N - 1))); do
  CT="dcba-eth-node${i}-${N}"
  echo "Configuring ${CT}: iproute2 + netem delay ${DELAY_MS}ms"
  docker exec "$CT" apk add --no-cache iproute2 >/dev/null 2>&1 || true
  docker exec "$CT" tc qdisc del dev eth0 root 2>/dev/null || true
  if [ "$DELAY_MS" -gt 0 ]; then
    docker exec "$CT" tc qdisc add dev eth0 root netem delay "${DELAY_MS}ms"
  fi
done
echo "Done. Current qdisc on node0:"
docker exec "dcba-eth-node0-${N}" tc qdisc show dev eth0
