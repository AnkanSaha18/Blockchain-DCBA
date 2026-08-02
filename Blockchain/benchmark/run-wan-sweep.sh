#!/usr/bin/env bash
# WAN-delay sweep: 0/50/100/150 ms injected inter-node latency at 100 TPS.
# Run from Blockchain/, with Fabric up and chaincode ccv 3.0 deployed.
set -uo pipefail
OUT="network-multinode/results"
mkdir -p "$OUT"

for ms in 0 50 100 150; do
  echo "############ injecting ${ms}ms ############"
  ./network-multinode/fabric/apply-latency.sh "$ms" || { echo "netem failed at ${ms}ms"; exit 1; }
  sleep 5
  DCBA_RUN_TAG="wan${ms}$(date +%s)" npx caliper launch manager \
    --caliper-workspace . \
    --caliper-networkconfig benchmark/network.yaml \
    --caliper-benchconfig benchmark/benchmark-wan.yaml \
    --caliper-flow-only-test --caliper-fabric-gateway-enabled \
    > "$OUT/W-wan-${ms}ms-v3.log" 2>&1
  echo "  ${ms}ms done (exit $?)"
done

echo "############ clearing netem ############"
./network-multinode/fabric/apply-latency.sh 0
echo "sweep complete"
