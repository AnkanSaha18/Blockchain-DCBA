# Fabric UOC multi-node experiments

Two topologies, built on the real `~/fabric/fabric-samples/test-network`:

- **baseline-3node** — 1 orderer + peer0.org1 + peer0.org2 (the network the
  original paper already used, unchanged).
- **scaled-6node** — 4-orderer SmartBFT cluster (`network.sh ... -bft`) +
  peer0.org1 + peer0.org2. Requires Fabric v3.1+ binaries/images (BFT support
  was added in Fabric 3.0; `test-network`'s default installed binaries may be
  v2.5 — see the top-level reproduction guide for the one-line upgrade).

`apply-latency.sh <ms>` injects symmetric tc-netem delay on every currently
running peer/orderer container's `eth0`, emulating WAN-distributed nodes.
Requires `NET_ADMIN` capability on those containers, which fabric-samples'
compose files don't grant by default — `patch-net-admin.py` patches them
in-place (idempotent, safe to re-run) the first time you set this up.

## One-time setup

```bash
python3 patch-net-admin.py    # adds cap_add: [NET_ADMIN] to fabric-samples compose files
```

## Baseline (3-node)

```bash
cd ~/fabric/fabric-samples/test-network
./network.sh up createChannel -c dcbachannel
./network.sh deployCC -ccn dcba-uoc -ccp <repo>/Blockchain/chaincode/dcba-uoc -ccl go -c dcbachannel -ccv 2.0

cd <repo>/Blockchain/network-multinode/fabric
for ms in 0 50 100 150; do
  ./apply-latency.sh $ms
  ./run-caliper.sh "baseline-3node-${ms}ms" 3 $ms
done
./apply-latency.sh 0
```

## Scaled (6-node BFT)

```bash
cd ~/fabric/fabric-samples/test-network
./network.sh down
./network.sh up createChannel -bft -c dcbachannel
./network.sh deployCC -ccn dcba-uoc -ccp <repo>/Blockchain/chaincode/dcba-uoc -ccl go -c dcbachannel -ccv 2.0

cd <repo>/Blockchain/network-multinode/fabric
for ms in 0 50 100 150; do
  ./apply-latency.sh $ms
  ./run-caliper.sh "scaled-6node-${ms}ms" 6 $ms
done
./apply-latency.sh 0
```

Results land in `../results/fabric-<label>.json` (parsed) and `.log` (raw
Caliper output).

## Note on Org3 (7-node)

We attempted to combine the BFT orderer cluster with a third organization
(`addOrg3.sh`) to reach a 7-node topology (4 orderers + 3 peers), but
`addOrg3.sh`'s channel-join step fails with a deliver-service `FORBIDDEN` on
this fabric-samples version when the channel's consensus is SmartBFT — this
looks like an upstream rough edge in the `addOrg3` tutorial script rather
than anything specific to this project (the tutorial assumes a single/Raft
orderer). We used the 6-node BFT topology instead, which already exercises
the interesting distributed-consensus dimension (orderer cluster size). If a
future fabric-samples release fixes this, `addOrg3.sh up -c dcbachannel`
against the running BFT network is the only extra step needed.
