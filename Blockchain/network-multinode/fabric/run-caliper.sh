#!/usr/bin/env bash
# Runs the existing Caliper benchmark against whatever Fabric network is
# currently up, parses the summary table, and saves labeled JSON results.
# Usage: ./run-caliper.sh <label> <nodeCount> <latencyMs>
set -euo pipefail
cd "$(dirname "$0")/../.."   # -> Blockchain/

LABEL="${1:?Usage: run-caliper.sh <label> <nodeCount> <latencyMs>}"
NODE_COUNT="${2:?nodeCount required}"
LATENCY_MS="${3:?latencyMs required}"

RESULTS_DIR="network-multinode/results"
mkdir -p "$RESULTS_DIR"
OUT="$RESULTS_DIR/fabric-${LABEL}.json"

export SAVE_PATH="$(pwd)/${OUT}"
npx caliper launch manager \
  --caliper-workspace . \
  --caliper-networkconfig benchmark/network.yaml \
  --caliper-benchconfig benchmark/benchmark.yaml \
  --caliper-flow-only-test \
  --caliper-fabric-gateway-enabled 2>&1 | tee "$RESULTS_DIR/fabric-${LABEL}.log" \
  | node network-multinode/fabric/parse-caliper-output.js "$LABEL" "$NODE_COUNT" "$LATENCY_MS" > /dev/null

echo "Saved -> ${OUT}"
cat "$OUT"
