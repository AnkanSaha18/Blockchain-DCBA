#!/usr/bin/env bash
# Injects (or clears) symmetric WAN-like latency on every Fabric peer/orderer
# container's primary network interface, emulating geographic distribution.
# Usage: ./apply-latency.sh <delay_ms>   (delay_ms=0 clears/resets netem)
set -euo pipefail

DELAY_MS="${1:?Usage: apply-latency.sh <delay_ms>}"

CONTAINERS=$(docker ps --format '{{.Names}}' | grep -E '^(peer[0-9]*\.org[0-9]+\.example\.com|orderer[0-9]*\.example\.com)$' || true)

if [ -z "$CONTAINERS" ]; then
  echo "No running peer/orderer containers found. Is the Fabric network up?" >&2
  exit 1
fi

for CT in $CONTAINERS; do
  echo "Configuring ${CT}: iproute2 + netem delay ${DELAY_MS}ms"
  docker exec "$CT" bash -c "which tc >/dev/null 2>&1 || (apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq iproute2 >/dev/null 2>&1)"
  docker exec "$CT" tc qdisc del dev eth0 root 2>/dev/null || true
  if [ "$DELAY_MS" -gt 0 ]; then
    docker exec "$CT" tc qdisc add dev eth0 root netem delay "${DELAY_MS}ms"
  fi
done

echo "Done. Containers configured: $(echo "$CONTAINERS" | tr '\n' ' ')"
