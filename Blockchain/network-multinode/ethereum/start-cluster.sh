#!/usr/bin/env bash
# Starts (generating if needed) an N-validator Geth Clique PoA cluster.
# Usage: ./start-cluster.sh <N> [basePort]
set -euo pipefail
cd "$(dirname "$0")"

N="${1:?Usage: start-cluster.sh <N> [basePort]}"
BASE_PORT="${2:-8545}"
DIR="cluster-${N}"

if [ ! -f "$DIR/docker-compose.yml" ]; then
  rm -rf "$DIR"
  echo "Generating ${N}-node cluster..."
  node generate-cluster.js "$N" "$BASE_PORT"
fi

echo "Starting ${N}-node Clique cluster..."
docker compose -f "${DIR}/docker-compose.yml" up -d

RPC="http://127.0.0.1:${BASE_PORT}"
echo "Waiting for RPC at ${RPC} ..."
for i in $(seq 1 60); do
  if curl -s -X POST -H 'Content-Type: application/json' \
     --data '{"jsonrpc":"2.0","method":"eth_blockNumber","params":[],"id":1}' "$RPC" | grep -q result; then
    echo "Cluster is up."
    exit 0
  fi
  sleep 1
done
echo "Timed out waiting for cluster RPC" >&2
exit 1
