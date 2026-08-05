# DCBA — Why TPS Would Not Scale, and What Actually Fixed It

Experiment date: 2026-08-02. All numbers below are measurements taken on this
machine against the same 5-node Geth Clique cluster and the same Fabric
test-network used for the original multi-node run. Raw JSON in
`network-multinode/results/tps-*.json`.

---

## Verdict on the hypothesis

**The Oracle Bridge is not the bottleneck.** It is not on the critical path at
all, and a distributed oracle would not raise TPS.

Two independent reasons, both measured:

1. **The bridge issues zero transactions.** `SC7.registerHash` is an *internal
   call inside `SC3.addRecord`'s own transaction* — it consumes no extra block
   space and no extra consensus round. `SC7.checkHash` is declared `view`, so
   it is a local read that never touches consensus. The off-chain `bridge.js`
   only listens for events and makes that view call.
2. **It accounts for 0.77% of end-to-end time** (measured, 10 rounds):

   | Leg | Avg | Share |
   |---|---|---|
   | `addRecord` transaction (consensus) | 3210 ms | **99.2%** |
   | Event propagation to the bridge | 13 ms | 0.4% |
   | `SC7.checkHash` (view) | 12 ms | 0.37% |

   By Amdahl's law the maximum possible gain from making the oracle
   *infinitely fast* is **1.008× — under 1%**. A distributed oracle adds
   replicas to a stage that is neither saturated nor serialized.

**The real cause was the benchmark harness, not the architecture.**

---

## Root cause 1 — the published throughput number was 1 ÷ latency

`network-multinode/ethereum/bench.js` lines 79-87 submit one transaction and
`await tx.wait()` before submitting the next. With one transaction in flight
at a time, throughput is *arithmetically forced* to equal the reciprocal of
latency. Adding nodes cannot change that, and neither can any redesign of the
oracle.

Reproduced today: `throughputTps: 0.23` and `1000/avgLatency = 0.23`. Identical,
as the structure guarantees.

## Root cause 2 — most of that latency was a client-side timer

The original 1-node and 3-node runs report min 4117 ms / max 4161 ms across 15
transactions — a **44 ms spread on a 2-second block period**. Real
consensus-bound latency is roughly uniform over the block interval; it cannot
cluster that tightly.

The cause is ethers 6.16.0's default `pollingInterval: 4000` ms
(`node_modules/ethers/lib.esm/providers/abstract-provider.js:156`). The block
sealed in ~2 s, but the client did not *look* until its next 4 s tick.

Dropping `pollingInterval` to 50 ms, changing nothing else:

| | Original (poll 4000) | Poll 50 |
|---|---|---|
| avg latency | 4384 ms | **3319 ms** |
| min–max | 4114–8131 ms | 2628–3959 ms |
| throughput | 0.23 tx/s | 0.30 tx/s |

The spread becomes real consensus variance. **This also means the reported
"5 nodes are slower than 3" result is an artifact** — the 8138 ms p95 is one
missed 4-second poll tick, not consensus cost.

---

## The fix: open-loop submission

Replaced the serial loop with pre-signed, nonce-managed, concurrent submission
across a fleet of UAVs (each with its own delivery — which is also the
realistic DCBA workload). Same cluster, same contracts, same consensus, oracle
untouched.

| Run | Mode | Throughput |
|---|---|---|
| E1 baseline (published method) | serial closed-loop | 0.23 tx/s |
| E2 poll fix only | serial closed-loop | 0.30 tx/s |
| E3 20 UAVs × 25 tx | open-loop | **136.39 tx/s** |
| E3 40 UAVs × 50 tx (2000 tx) | open-loop | **148.02 tx/s** |

**0.23 → 148 tx/s is a 643× improvement**, with no change to the architecture.

The 2000-tx run is genuinely saturated: peak 549 transactions in a single
block, 46.68 M gas used against a 46.81 M block gas limit. Chain-side rate
(transactions ÷ block timestamps) was 200 tx/s.

### Where the ceiling now sits

The binding constraint has moved to **block gas ÷ gas-per-transaction ÷ block
period**. `logGPS` costs ~85 k gas amortized (119 696 measured cold), because
it pushes a *string* IPFS hash into storage. Levers, in order of payoff:

1. **Store the IPFS hash as `bytes32`, not `string`.** A CIDv1 multihash digest
   fits in 32 bytes. This is the single biggest lever — it cuts the dominant
   storage cost per GPS log and raises transactions-per-block proportionally.
2. **Batch GPS points** — `logGPSBatch(orderId, bytes32[] hashes)` amortizes
   the 21 000 gas base cost plus signature recovery across many points. A UAV
   logging every second can post every 10 s at ~1/10 the per-point overhead.
3. **Emit-only for the hot path.** The GPS trail is already reconstructible
   from `GPSUpdated` events; the `gpsLogs[orderId].push(...)` storage array is
   what costs the gas. Events cost ~8× less than storage.
4. Clique `period` 2 s → 1 s doubles block rate (latency and bandwidth
   trade-off; note the paper's WAN sweep showed propagation is not the limit).

---

## Fabric UOC — the same class of error

`benchmark/benchmark.yaml` pinned:

```yaml
rateControl:
  type: fixed-rate
  opts:
    tps: 5          # <-- the measurement was capped here
```

The published 3.25–4.45 tx/s was the **rate limiter**, not the network. Today's
re-run of that exact config reproduced it (3.6 and 3.5 TPS) — and Caliper
reports `Send Rate 4.3`, i.e. throughput merely tracked offered load. A system
at its ceiling shows throughput *below* send rate; these runs never approached
saturation.

Re-run with `fixed-load` (backlog-driven) and 8 workers:

| Round | Send rate | Throughput | Avg latency | Failures |
|---|---|---|---|---|
| Original `fixed-rate tps:5` | 4.2 | 3.5 | 2.05 s | 0 |
| `fixed-load` backlog 50 | 5.7 | 5.6 | 8.49 s | 0 |
| `fixed-load` backlog 100 | 8.7 | **8.5** | 10.23 s | 0 |
| `linear-rate` 5→40 | 9.2 | 9.2 | 23.97 s | 782 (past the knee) |

The knee is at ~8.5–9.2 TPS, where latency climbs and the 60 s gateway commit
deadline starts firing.

**Important correction to the reported figure:** each Caliper "transaction" in
`gps_log.js` and `dcs_submit.js` is actually **three chained, sequentially
awaited chaincode calls**. Real ledger throughput is 3× the number Caliper
prints — so the measured UOC ceiling is **~25 tx/s**, against a published ~4.

### A real Fabric bottleneck (unlike the oracle)

`DCSContract:AddUAVToBloom` read-modify-writes a **single global ledger key**,
`bloomKey()` → the literal `"BLOOM_FILTER"` (`chaincode/dcba-uoc/dcs_scoring.go:92`).
Under Fabric's MVCC, concurrent writers to one key mean at most one commits per
block. At 2 workers this was survivable; at 8 workers every attempt hit
`MVCC_READ_CONFLICT` and the round **never completed** (60 s
`DEADLINE_EXCEEDED`, repeatedly).

This caps UAV onboarding at **1 transaction per block regardless of node
count** — a genuine architectural serialization point. It affects onboarding
only (`SubmitScore` merely *reads* the filter), but it should be sharded, e.g.
one bloom shard per key-prefix (`BLOOM_FILTER_<shard>`) with the shard chosen
by hash of the UAV ID.

Also worth noting: the orderer runs test-network defaults —
`BatchTimeout: 2s`, `MaxMessageCount: 10`. Ten transactions per block is a
development setting; production Fabric commonly uses ~500.

---

## What this means for the paper

The multi-node section currently reports node-count and WAN sweeps against a
throughput metric that was structurally pinned to 1/latency, and a Fabric
metric pinned to a 5 TPS driver cap. Specifically:

- Table 1 (node-count sweep, 0.24 / 0.24 / 0.2 tx/s) does not measure
  throughput. The flatness is the harness, not a scaling property of the PDC.
- The "5-node is slower" reading in Tables 1–2 is a 4-second polling artifact.
- Section 5's oracle-bridge latency (~5597 ms) is ~99% ethers polling plus the
  underlying `addRecord` consensus wait, not bridge cost. The bridge's own
  work is 25 ms.
- Fabric Tables 3's throughput column is the configured rate cap.

Corrected headline numbers: **PDC ~148 tx/s** (open-loop, 5-node, gas-saturated)
and **UOC ~25 ledger tx/s** (backlog-saturated), with the honest caveat that
both are single-machine co-located figures.

## Reproducing

```bash
cd Blockchain/network-multinode/ethereum
./start-cluster.sh 5
node tps-experiment.js baseline 5 15     # E1 — reproduces 0.23 tx/s
node tps-experiment.js pollfix  5 15     # E2 — polling interval isolated
node tps-experiment.js openloop 5 40 50  # E3 — 148 tx/s
node tps-experiment.js oracle   5 10     # E4 — oracle cost breakdown

cd ../../   # Blockchain/
npx caliper launch manager --caliper-workspace . \
  --caliper-networkconfig benchmark/network.yaml \
  --caliper-benchconfig benchmark/benchmark-gps-saturate.yaml \
  --caliper-flow-only-test --caliper-fabric-gateway-enabled
```
