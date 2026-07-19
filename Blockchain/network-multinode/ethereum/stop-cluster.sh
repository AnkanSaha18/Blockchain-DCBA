#!/usr/bin/env bash
# Stops an N-validator Geth Clique cluster. Pass --clean to also delete chain data.
# Usage: ./stop-cluster.sh <N> [--clean]
set -euo pipefail
cd "$(dirname "$0")"

N="${1:?Usage: stop-cluster.sh <N> [--clean]}"
DIR="cluster-${N}"

if [ -d "$DIR" ]; then
  docker compose -f "${DIR}/docker-compose.yml" down -v || true
fi

if [ "${2:-}" == "--clean" ] && [ -d "$DIR" ]; then
  # geth writes chain data as root inside the container; use a throwaway
  # container to remove it instead of a host-side rm (which would fail on perms).
  docker run --rm -v "$(pwd)/${DIR}:/data" --entrypoint sh ethereum/client-go:v1.13.15 \
    -c "rm -rf /data/*" >/dev/null 2>&1 || true
  rm -rf "$DIR"
  echo "Removed ${DIR}"
fi
