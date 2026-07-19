# DCBA Multi-Node Experiment Results

Generated from `network-multinode/results/*.json` — every number below is a real measurement from a running Geth Clique cluster / Hyperledger Fabric test-network on this machine, not a projection.


## 1. Ethereum PDC — validator node-count sweep (0ms WAN delay, SC-6 `logGPS`)

| Nodes | Avg latency (ms) | p95 latency (ms) | Throughput (tx/s) |
|---|---|---|---|
| 1 | 4124 | 4161 | 0.24 |
| 3 | 4123 | 4140 | 0.24 |
| 5 | 4924 | 8138 | 0.2 |

## 2. Ethereum PDC — WAN-delay sweep (5-node cluster, SC-6 `logGPS`)

| Injected latency (ms) | Avg latency (ms) | p95 latency (ms) | Throughput (tx/s) |
|---|---|---|---|
| 0 | 4924 | 8138 | 0.2 |
| 50 | 4914 | 8640 | 0.2 |
| 100 | 5365 | 9141 | 0.19 |
| 150 | 5638 | 5683 | 0.18 |

## 3. Fabric UOC — baseline (3-node: 1 orderer + 2 peers) vs. scaled (6-node: 4 BFT orderers + 2 peers)

Average of the DCS-Score-Submission and GPS-Log-Throughput Caliper rounds. All runs: 0 failures.

| WAN delay (ms) | Baseline avg latency (s) | Baseline throughput (tx/s) | Scaled avg latency (s) | Scaled throughput (tx/s) |
|---|---|---|---|---|
| 0 | 1.55 | 3.25 | 2.17 | 4.30 |
| 50 | 2.27 | 4.10 | 3.70 | 3.95 |
| 100 | 2.85 | 4.45 | 3.88 | 3.95 |
| 150 | 3.71 | 4.30 | 4.39 | 4.30 |

## 4. DCS UAV-fleet scalability — co-located vs. WAN-distributed

| Fleet size | 0ms round time (ms) | 50ms round time (ms) | 100ms round time (ms) | 150ms round time (ms) |
|---|---|---|---|---|
| 10 | 2.26 | 54.88 | 108.73 | 166.30 |
| 25 | 4.90 | 55.92 | 110.32 | 165.81 |
| 50 | 8.86 | 58.90 | 113.20 | 168.35 |
| 75 | 9.07 | 59.42 | 114.13 | 171.09 |
| 100 | 11.23 | 61.60 | 116.10 | 170.82 |

## 5. Oracle bridge relay latency — old estimate vs. new multi-node measurement

| Deployment | Avg latency (ms) | Note |
|---|---|---|
| Single Hardhat dev node (original paper) | ~16 | Instant-mine dev node — no real consensus delay |
| 5-node Clique cluster, 0ms WAN | 5597 | Real PoA block-interval-bound confirmation, co-located |
| 5-node Clique cluster, 150ms WAN | 6707 | Real PoA confirmation + WAN propagation |
