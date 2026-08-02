# DCBA — New Approach: Experiment Report

**Run date:** 2026-08-02
**Machine:** Linux 7.0.0-28-generic, Docker, Fabric v3.1.4 (`peer` binary), Go 1.21.13, Node v20.20.2
**Tree:** `Blockchain/` (the live tree, per STEP-BY-STEP.md Step 0)
**Patch applied:** `New_Approach/dcbapatchv2.zip` → `dcba-patch/`

All numbers below are measurements taken on this machine. Raw Caliper logs are in
`New_Approach/results/` and `Blockchain/network-multinode/results/`.

---

## In one page

All three experiments ran to completion. The previous "Distributed Oracle"
attempt failed because it targeted the wrong thing; this one succeeded, and the
guide's diagnosis was right on every substantive point.

| | Result | Where |
|---|---|---|
| **A** | GPS throughput **3.4 → 94 TPS** at 100% success, purely by fixing the benchmark harness and the orderer batch policy. No code changes. | §A |
| **C** | Composite keys lift it to **170 TPS at 100% success**, and eliminate the collapse at 200 TPS. The contended DCS round — the scenario Algorithm 1 exists for — goes from **1.2 TPS at 1.4% success to 89.7 TPS at 100%**, a 73× gain. | §C |
| **B** | 2-of-3 quorum certified **200/200 prescriptions through the loss of one replica with zero missed attestations**, and stalled at **0/40** on losing a second. Measured fault-tolerance boundary `N−M = 1`. The oracle carries 0.083% of transaction volume and **zero** transactions on the Fabric write path — it cannot be the bottleneck. | §B |
| **WAN** | Table VII rebuilt at a meaningful load: 86.8 → 78.1 → 59.0 → 22.6 TPS across 0/50/100/150 ms, degrading monotonically as a real system should. | §WAN |

**Headline: 3.4 → 170 TPS, ~50×.** Roughly 28× of that is measurement and
configuration; the rest, plus the removal of collapse under load, is the
architectural fix.

**Three caveats that change how results should be quoted:**
1. Caliper's "Throughput (TPS)" counts transactions *sent*, not *committed*.
   Under contention it overstates by up to 20×. Use `parse-committed-tps.js`.
2. The 200/400 TPS overload rows are unstable and must not be quoted.
3. The patch's oracle code could not produce a valid measurement as delivered —
   three separate defects, including a **state-dependent-gas hazard in
   `SC7Q_OracleQuorum.sol` itself** that will bite any client using optimistic
   gas estimation. See §B.0.

---

## 0. Setup and verification

| Step | Result |
|---|---|
| Patch files copied into `Blockchain/` | 7 files, no overwrites |
| `npx hardhat compile` | 8 contracts compiled (SC1–SC7 + SC7Q) |
| `npx hardhat test` | **112 passing, 0 failing** |

> The guide predicted "116 passing". The repository's baseline is 112 and the patch
> adds no test files, so nothing regressed — the 116 figure in the guide is simply
> wrong. Verified by test-file inventory: `Gas, SC1–SC7, Security` = 112 cases.

**Fabric network:** `test-network`, 1 orderer + 2 peers (Org1, Org2), channel `dcbachannel`.

---

## EXPERIMENT A — Finding the real Fabric ceiling

### A.0 Baseline reproduction (control)

Ran the **original** `benchmark/benchmark.yaml` unchanged, on the unmodified
chaincode and unmodified orderer, to confirm the published Table VII numbers are
reproducible on this machine today.

| Round | Succ | Fail | Send rate (TPS) | Avg latency (s) | Throughput (TPS) |
|---|---|---|---|---|---|
| DCS-Score-Submission | 57 | 0 | 3.7 | 1.59 | **3.2** |
| GPS-Log-Throughput | 60 | 0 | 4.1 | 1.49 | **3.4** |

This matches the paper's Table VII (3.25 TPS, 1.55 s) almost exactly. **The baseline
is faithfully reproduced**, so every subsequent change is measured against a
verified starting point.

### A.1 Saturation sweep, DEFAULT orderer (`BatchTimeout 2s`, `MaxMessageCount 10`)

Same chaincode, same network — only the harness changed (16 workers,
single-invoke workloads, rate ladder).

| Offered load (TPS) | Succ | Fail | Avg latency (s) | Throughput (TPS) |
|---|---|---|---|---|
| 25 | 992 | 0 | 10.24 | 17.5 |
| 50 | 972 | 516 | 23.96 | 17.6 |
| 100 | 445 | 1555 | 17.16 | 54.5 |
| 200 | — | — | — | **round failed** |
| 400 | — | — | — | **round failed** |
| fixed-load | — | — | — | **round failed** |
| dcs-fixed-load | — | — | — | **round failed** |

At 100 TPS the orderer returned `SubmitError: 14 UNAVAILABLE — no orderers could
successfully process transaction / DeadlineExceeded`. The resulting backlog
starved the *setup* phase of every later round (`CreateDelivery` failed 6 retries),
which is why 4 of 7 rounds failed.

**Reading:** removing the harness cap alone lifts throughput from 3.4 to ~17.5 TPS,
but a demo-tuned orderer (a 10-message block that cannot fill before a 2 s timeout)
becomes the next wall and then collapses.

### A.2 Saturation sweep, TUNED orderer (`BatchTimeout 500ms`, `MaxMessageCount 500`, `PreferredMaxBytes 2 MB`)

Network torn down and recreated so the new `configtx.yaml` takes effect in genesis.
Chaincode redeployed **unpatched** (`ccv 2.1`) — this row is still the original
read-modify-write `LogGPS`.

| Offered load (TPS) | Succ | Fail | Avg latency (s) | Max latency (s) | Throughput (TPS) |
|---|---|---|---|---|---|
| 25 | 992 | 0 | 1.25 | 2.42 | **24.5** |
| 50 | 1488 | 0 | 1.43 | 2.52 | **48.3** |
| 100 | 2000 | 0 | 1.76 | 3.14 | **94.3** |
| 200 | 1153 | 1839 | 15.57 | 32.45 | 72.1 |
| 400 | 1458 | 2542 | 5.26 | 10.33 | 197.7 |
| fixed-load (64 in flight) | 3964 | 0 | 1.40 | 2.52 | **32.1** |

**The curve, and where it breaks:**

- 25 → 50 → 100 TPS: throughput tracks offered load **1:1 with zero failures**.
  The system is still harness-bound at 100 TPS.
- At 200 TPS offered it breaks: 61% of transactions fail and average latency jumps
  from 1.76 s to 15.6 s.
- The 400-TPS row's 197.7 TPS is **not** a sustained rate — 64% of transactions
  failed, and Caliper divides successes by a round that ended early. It should not
  be quoted as a throughput figure.

**Headline number: the DCBA UOC sustains ≈94 TPS with zero failures and 1.76 s
average latency — 28× the 3.4 TPS in Table VII.** The knee lies between 100 and
200 TPS.

### A.3 What actually fails at the knee

Error classification across the whole A.2 run:

| Failure | Count | Meaning |
|---|---|---|
| `status code: 11` | 2,747 | **MVCC_READ_CONFLICT** — two writes to one key in one block |
| `EndorseError: 10 ABORTED` | 1,486 | endorsement aborted, same key contention |
| `SubmitError: 14 UNAVAILABLE` | 148 | orderer saturation |

95% of failures are **key contention, not consensus**. Adding orderers or peers
cannot fix this. That is Experiment C's target, and it confirms the patch author's
diagnosis: the ceiling above ~100 TPS is architectural, not environmental.

### A.4 A third hotspot, not in the original diagnosis

The `dcs-fixed-load` round failed in A.2 during *setup*, on
`DCSContract:AddUAVToBloom`. That function read-modify-writes the single
`BLOOM_FILTER` key, so 16 workers onboarding 32 UAVs each produce 512 mutually
conflicting writes and the 8-attempt retry budget is exhausted.

The patch notes call this "not on the hot path", which is correct for steady-state
operation — but it is enough to make the benchmark itself unrunnable at 16 workers.
Worked around by raising the retry budget to 40 with longer backoff, and by using
the existing `RebuildBloomFilter` (one write for the whole roster) in the new
contended-round workload.

### A.5 A measurement caveat that matters for the paper

**Caliper's "Throughput (TPS)" column counts transactions it *sent*, not
transactions that *committed.*** In rounds with heavy MVCC rejection the two
diverge wildly. Committed throughput = `Succ / round duration`:

| Round (A.2) | Succ | Fail | Success % | Caliper TPS | **Committed TPS** |
|---|---|---|---|---|---|
| gps-rate-025 | 992 | 0 | 100% | 24.5 | **24.45** |
| gps-rate-050 | 1488 | 0 | 100% | 48.3 | **48.13** |
| gps-rate-100 | 2000 | 0 | 100% | 94.3 | **94.00** |
| gps-rate-200 | 1153 | 1839 | 38.5% | 72.1 | **27.74** |
| gps-rate-400 | 1458 | 2542 | 36.5% | 197.7 | **71.71** |
| gps-fixed-load | 3964 | 0 | 100% | 32.1 | **32.00** |

Quote **94 TPS**, the highest offered load sustained at 100% success. The
overload rows (200/400 TPS) are unstable and should not be quoted at all — note
that 400 TPS "beats" 200 TPS only because its round collapsed faster.
`network-multinode/parse-committed-tps.js` computes this table from any run log.

---

## EXPERIMENT C — The architectural fix (composite keys)

### C.1 What was changed

Applied `chaincode-patch/delivery_lifecycle_loggps.go.patch` to
`chaincode/dcba-uoc/`, and the equivalent treatment to `dcs_scoring.go`:

| Function | Before (ccv 2.1) | After (ccv 3.0) |
|---|---|---|
| `LogGPS` | read-modify-write `DEL_<orderID>`, append to `GPSLogs[]` | `PutState(GPS~<orderID>~<seq>)`, one key per point |
| `GetGPSLog` | *(did not exist; read `d.GPSLogs`)* | range query over `GPS~<orderID>` |
| `GetGPSCount` | `d.GPSUpdateCount`, incremented in `LogGPS` | derived on read |
| `SubmitScore` | read-modify-write `ROUND_<id>`, append to `Submissions[]` | `PutState(SUB~<roundID>~<uavID>)` |
| duplicate check | linear scan of `round.Submissions` | O(1) point read of the submission's own key |
| `CloseRound` | arg max over `round.Submissions` | arg max over range query, unchanged semantics |
| `GetRoundStats` | `round.SubmissionCount` | counts via range query (correct while round is open) |

`LogGPS` gains a `seq` parameter — **signature change**, see C.5.
Algorithm 1 is untouched: `SUBMITSCORE` still writes only its own submission and
`CLOSEROUND` still takes the arg max over the round's submissions.

Deployed as `-ccv 3.0 -ccs 3` (both flags — bumping only the version silently
reuses the old sequence, as the guide warns).

### C.2 Functional verification

Before benchmarking, the new storage layout was checked end-to-end via the peer
CLI: `CreateDelivery` → `SetInFlight` → `LogGPS × 3` → read back.

```
GetGPSLog   → [{"ipfsHash":"QmSmoke0","timestamp":1785674048},
               {"ipfsHash":"QmSmoke1","timestamp":1785674051},
               {"ipfsHash":"QmSmoke2","timestamp":1785674053}]
GetGPSCount → 3
```

The audit trail reconstructs correctly and in sequence order from the composite
keys. The refactor is behaviour-preserving on the read path.

### C.3 The contended DCS round — the result that matters

**Why a new workload was needed.** The shipped `dcs_submit_single.js` spreads
submissions across 64 distinct round keys per worker, explicitly "otherwise the
benchmark measures conflict-retry behaviour rather than throughput". That is a
fair way to measure raw invoke cost, but it *engineers away the exact contention
the patch removes* — so it cannot demonstrate the fix. Measured on the unpatched
chaincode it shows 24.3 / 48.2 / 92.4 TPS with zero failures, i.e. no contention
at all.

`benchmark/workload/dcs_submit_hotround.js` was written to reproduce the
scenario DCS actually exists for (Section IV): ~96 registered UAVs bid for one
order, in one scoring round, at the same time. All workers march through a
shared round pool in lockstep; every `(round, uav)` pair is still unique, so any
failure is genuine key contention rather than a rejected duplicate.

**Identical benchmark, identical network, only the chaincode differs:**

| Offered TPS | ccv 2.1 Succ/Fail | ccv 2.1 committed TPS | ccv 3.0 Succ/Fail | ccv 3.0 committed TPS | Speed-up |
|---|---|---|---|---|---|
| 25 | 22 / 578 (3.7%) | 0.87 | **600 / 0 (100%)** | **23.62** | **27×** |
| 50 | 21 / 979 (2.1%) | 0.96 | **1000 / 0 (100%)** | **45.50** | **47×** |
| 100 | 22 / 1578 (1.4%) | 1.23 | **1600 / 0 (100%)** | **89.71** | **73×** |

Average latency is essentially unchanged (1.49–1.76 s → 1.58–1.97 s).

**Reading:** under the ccv 2.1 layout the contended round commits ~1 submission
per second *regardless of offered load* — precisely the predicted "one write per
key per block" limit, with 96–99% of bids rejected as MVCC conflicts. Under
composite keys the same workload commits every single bid and tracks offered
load up to ~90 TPS.

This is the strongest result in the whole exercise: it is not a tuning gain, it
is the removal of a hard architectural cap on the mechanism the paper's
contribution rests on.

**Failure-mode breakdown, whole contended run:**

| Chaincode | `MVCC_READ_CONFLICT` (code 11) | `UAV already submitted` |
|---|---|---|
| ccv 2.1 (read-modify-write) | 575+ in round 1 alone | 0 |
| ccv 3.0 (composite keys) | **0** | 1263 |

Not one MVCC conflict occurred anywhere in the patched run. The 1263 failures in
the patched `dcs-hot-fixed-load` round are **not** contention: that round runs
for a fixed 90 s and exhausted the workload's 2304 unique `(round, uav)` pairs
(2287 committed ≈ 2304 available), after which every further submission is a
legitimate duplicate rejection. It is a limit of my workload generator, not of
the chaincode, and the `dcs-hot-fixed-load` row should not be read as a ceiling.

### C.4 The GPS hot path — the same sweep, re-run on ccv 3.0

`benchmark-scale.yaml` re-run against the patched chaincode (as
`benchmark-scale-v3.yaml`, using the `seq`-aware workload).

| Offered TPS | ccv 2.1 committed / success | ccv 3.0 committed / success | Avg latency 2.1 → 3.0 |
|---|---|---|---|
| 25 | 24.45 / 100% | 23.37 / 100% | 1.25 → 1.69 s |
| 50 | 48.13 / 100% | 47.46 / 100% | 1.43 → 1.48 s |
| 100 | 94.00 / 100% | 93.51 / 100% | 1.76 → 1.55 s |
| 200 | 27.74 / **38.5%** | **169.57 / 100%** | 15.57 → 3.21 s |
| 400 | 71.71 / **36.5%** | **153.53 / 100%** | 5.26 → 8.73 s |
| fixed-load | 32.00 / 100% | 36.00 / 100% | 1.40 → 1.32 s |

**Every timed round on ccv 3.0 committed 100% of its transactions — zero
failures at any offered load, including 400 TPS.** The collapse that defined the
unpatched knee is gone:

- Below 100 TPS the two are equivalent (the patch costs nothing when there is no
  contention).
- At **200 TPS the patched chaincode delivers 169.6 TPS at 100% success against
  27.7 TPS at 38.5%** — a 6.1× committed-throughput gain and, more importantly,
  the difference between a working system and a failing one.
- Average latency at 200 TPS drops from 15.6 s to 3.2 s.

**The DCBA UOC's measured GPS ceiling is therefore ~170 TPS**, up from 3.4 TPS in
Table VII — a **50× improvement**, of which ~28× comes from correcting the
harness and orderer (Experiment A) and the rest from removing the MVCC hotspot.

The 724 `status code: 11` conflicts that still appear in this run are all in the
untimed **setup** phases — `CreateDelivery`/`SetInFlight` still read-modify-write
`DEL_<orderID>` (correctly: they are once-per-delivery state transitions, not a
hot path), and `AddUAVToBloom` still contends on `BLOOM_FILTER`. No timed round
recorded a single failure.

### C.5 Caveats and follow-ups for the paper

1. **`LogGPS` signature changed** to `LogGPS(orderID, seq, ipfsHash)`. Note the
   guide's STEP-BY-STEP says to pass `seq` as the *third* argument; the patch's
   own Go signature puts it *second*. The Go signature is authoritative — this
   report follows it, and `benchmark/workload/gps_log_single_seq.js` passes
   `[orderId, String(seq), ipfsHash]`. Any existing client must be updated.
2. `benchmark/workload/gps_log.js` and `gps_log_single.js` (2-arg) only work
   against ccv ≤ 2.1. They are kept for reproducing the baseline.
3. The Solidity `SC6_DeliveryLifecycle` was **not** mirrored, so `SC6.test.js` is
   untouched and the suite stays at 112 passing. Only the Fabric UOC — the side
   that is actually benchmarked — was changed.
4. `GPSUpdateCount` is no longer maintained as stored state. If SLA evaluation
   needs it persisted, write it once at `ConfirmDelivery`.
5. The `BLOOM_FILTER` hotspot is untouched and is now the *last* shared-key
   write in the system. It is off the hot path, but it makes UAV onboarding
   serialise and it broke the `dcs-fixed-load` round in three separate runs.
   Worth a composite-key or per-shard treatment as future work.

---

## EXPERIMENT B — Distributed oracle quorum

Target: PDC on a Hardhat node, SC1–SC7 + SC7Q, N=3 replicas, quorum M=2,
K=200 prescriptions driven through `SC3.addRecord`.

### B.0 Three defects found and fixed before any number was valid

**1. `bench-oracle.js` cannot run against a default Hardhat node.** It submits
all K prescriptions concurrently with explicit pre-incremented nonces, to
measure the PDC's acceptance rate rather than client round-trip latency. Hardhat
automines by default and rejects that outright:

```
Nonce too high. Expected nonce to be 0 but got 199.
Note that transactions can't be queued when automining.
```

Fixed by enabling interval mining for the node only, gated on an env var so the
112-case test suite (which needs automine) is unaffected:

```js
hardhat: process.env.DCBA_INTERVAL_MINING === "1"
  ? { mining: { auto: false, interval: 1000 } } : {},
```

`DCBA_INTERVAL_MINING=1 npx hardhat node` then gives ~1 s blocks — which also
makes the quorum-latency figures meaningful rather than instantaneous.
With this, the PDC accepted **200 prescriptions in 5.3 s (37.6/s)**.

**2. `bridge-distributed.js` has no nonce management, and collapses under
burst load.** Each `RecordAdded` event is handled in its own async callback and
calls `sc7q.attest()` immediately. With 200 events arriving at once, ethers
assigns the *same* pending nonce to many concurrent attestations from the one
replica wallet. Measured across the three replicas:

| Attestation failure reason | Count |
|---|---|
| `replacement fee too low` | 445 |
| `nonce has already been used` | 116 |

Every collision consumes one of the 6 retry attempts with exponential backoff,
so each replica exhausted its budget on **183–189 of its 200 events**.

**As-shipped result (this is a client defect, not a design result):**

| Scenario | Replicas alive | Certified | Time | p50 quorum latency |
|---|---|---|---|---|
| B1 healthy | 3 of 3 | **5 / 200** | 188 s | 18134 ms |
| B2 one replica killed | 2 of 3 | 2 / 200 | 98 s | 17450 ms |
| B3 two replicas killed | 1 of 3 | **0 / 40** | 46 s | — |

Certification effectively fails even with all replicas healthy. Reported here
because it is a real bug in the delivered patch that anyone reproducing this
work will hit.

**3. `SC7Q.attest` has state-dependent gas cost, and concurrent submission
under-funds it.** After fixing nonces, replica 0 attested 200/200 but replicas 1
and 2 failed *all* 200 — and the Hardhat node log showed exactly **400
`Transaction ran out of gas`** errors (2 replicas × 200). On-chain confirmation:
all three replica accounts reached nonce 200, but only replica 0's 200
`Attested` events exist; replicas 1 and 2 mined 200 reverted transactions each.

The cause is in the contract:

```solidity
uint8 c = ++attestationCount[rxHash];
emit Attested(rxHash, msg.sender, c);
if (c == quorumM) {                        // <-- only the M-th attester
    certifiedAt[rxHash] = uint64(block.timestamp);   // extra cold SSTORE ~20k
    emit QuorumReached(rxHash, c, uint64(block.timestamp));
}
```

Every replica estimates gas concurrently, against a pending state in which
*nothing* has been attested yet, so every estimate assumes `c == 1` and omits
the `certifiedAt` write. Whichever replica turns out to be the M-th attester at
execution time is then ~20k gas short and reverts. Replica 0, always first,
never hits the branch — which is why the failure looked replica-specific.

This is a genuine design hazard, not just a client bug: **any** client that
relies on optimistic gas estimation will fail intermittently against `SC7Q`
under concurrency. Fixed by passing an explicit `gasLimit` (300000).

### B.1 Results with the corrected replica

`oracle/bridge-distributed-fixed.js` = monotonic per-replica nonce allocation
(a nonce is only returned to the pool if the node never accepted the send, so a
mined-but-reverted transaction cannot poison the sequence) + explicit gas limit.

| Scenario | Replicas alive | Quorum satisfiable | Certified | Time | p50 / p95 quorum latency | Certification throughput |
|---|---|---|---|---|---|---|
| **B1** all healthy | 3 of 3 | yes | **200 / 200** | 10.3 s | 6845 / 6953 ms | 19.38 /s |
| **B2** 1 replica killed | 2 of 3 | yes (M=2) | **200 / 200** | 9.4 s | 6284 / 6378 ms | 21.35 /s |
| **B3** 2 replicas killed | 1 of 3 | **no** | **0 / 40** | 50.1 s (timeout) | — | 0.00 /s |

PDC acceptance rate: ~40 prescriptions/s in all cases.

**This is the result worth publishing.** Certification survived the loss of one
of three replicas with **zero missed attestations** — 200/200 certified both
before and after the kill — and stalled completely at 0/40 the moment a second
replica died. The measured fault-tolerance boundary is exactly `N − M = 1`,
against `N − M = 0` for the single-process `oracle/bridge.js`, which halts on
any failure.

Note B2 is marginally *faster* than B1 (21.35 vs 19.38 /s): with one replica
down there are two attestation transactions per relay instead of three, so less
competition for block space. Replication costs throughput, it does not add it.

### B.2 Q1 / Q3 — what replication costs and buys

| Measure | Value |
|---|---|
| UOC transactions per delivery (1 Hz GPS × 20 min + lifecycle) | 1204 |
| Oracle relays per delivery | 1 |
| **Oracle share of system transaction volume** | **0.083%** |
| Oracle transactions on the Fabric UOC write path | **0** |
| Attestation writes per relay | N = 3 |
| Added PDC write load | 58.1 tx/s at full rate |
| Simultaneous replica failures survived | N − M = 1 |

**The oracle cannot be the UOC throughput bottleneck** — it issues zero
transactions on the Fabric path that Caliper measures, and carries under 0.1% of
system transaction volume. This confirms, by direct measurement rather than by
argument, the conclusion already reached in `network-multinode/TPS_ROOT_CAUSE.md`.

What replication buys is **availability and trust decentralisation**: removal of
the single point of failure that Section IV-B-3 identifies as an open weakness,
plus — via `SC7Q.attest`'s on-chain `sc7.checkHash(rxHash) != 0` guard — the
first actual verification that an `rxHash` reaching the UOC was ever issued by
the PDC. `chaincode/dcba-uoc/delivery_orders.go` accepts `rxHash` as an
unverified string parameter today.

**Frame this in the paper as a security and availability contribution, not a
performance one.** It costs 3× attestation writes on the PDC and adds ~6.8 s of
certification latency versus a single attester.

---

## WAN-DELAY SWEEP — rebuilding Table VII with meaningful numbers

Table VII's structure (0/50/100/150 ms injected inter-node latency) preserved,
but taken at **100 TPS offered load** instead of the original `fixed-rate tps: 5`
— so each row measures the network rather than the harness cap. Chaincode
ccv 3.0, netem applied to both peers and the orderer via
`network-multinode/fabric/apply-latency.sh`.

### GPS logging (`LogGPS`, the city-scale hot path)

| Injected delay | Succ / Fail | Success % | **Committed TPS** | Avg latency (s) |
|---|---|---|---|---|
| 0 ms | 2000 / 0 | 100% | **86.78** | 2.52 |
| 50 ms | 2000 / 0 | 100% | **78.13** | 4.04 |
| 100 ms | 1870 / 130 | 93.5% | **59.01** | 7.98 |
| 150 ms | 877 / 1123 | 43.9% | **22.55** | 12.57 |

### Contended DCS scoring (96 UAVs, one round)

| Injected delay | Succ / Fail | Success % | **Committed TPS** | Avg latency (s) |
|---|---|---|---|---|
| 0 ms | 1600 / 0 | 100% | **83.06** | 2.60 |
| 50 ms | 1600 / 0 | 100% | **80.49** | 4.03 |
| 100 ms | 1590 / 10 | 99.4% | **53.36** | 10.20 |
| 150 ms | 1077 / 523 | 67.3% | **30.59** | 15.71 |

**Compare with the paper's Table VII**, where throughput sat at 3.25–4.45 TPS and
*rose* slightly with added delay — a signature of measuring the harness, not the
network. These curves behave the way a real system should: throughput falls and
latency rises monotonically with inter-node delay.

- **0 → 50 ms is nearly free** (−10% GPS, −3% DCS): a metropolitan deployment
  across Dhaka is comfortably inside the system's envelope.
- **100 ms** costs ~32% of throughput and triples latency, still at ≥93% success.
- **150 ms** is past the cliff: 44–67% success and >12 s latency.

**What fails, and why it matters:** at 100 ms and 150 ms **every single failure**
is `SubmitError: 14 UNAVAILABLE — no orderers could successfully process
transaction / DeadlineExceeded` (140 and 1646 respectively). **Zero MVCC
conflicts at any delay.** The composite-key fix holds under WAN conditions; what
binds at 150 ms is consensus round-trip time exceeding the client's submission
deadline — a tunable (gateway timeout, orderer batch policy), not an
architectural cap. The natural follow-up is to re-run 150 ms with a raised
gateway timeout to separate "too slow" from "gave up too early".

---

## SUMMARY — what changed, and by how much

| Metric | Paper (Table VII) | After Experiment A | After Experiment C |
|---|---|---|---|
| GPS logging, sustained committed TPS | 3.4 | 94.0 | **169.6** |
| Avg latency at that load | 1.55 s | 1.76 s | 3.21 s |
| GPS at 200 TPS offered | not measured | 27.7 TPS @ 38.5% success | **169.6 TPS @ 100%** |
| Contended DCS round (96 UAVs, 1 round) | not measured | 1.23 TPS @ 1.4% success | **89.7 TPS @ 100%** |
| Throughput under 50 ms WAN delay | 4.10 (rising with delay — artifact) | — | **78.1 TPS, falling monotonically** |
| Oracle SPOF | 1 process, `N−M = 0` | — | 2-of-3 quorum, **`N−M = 1` measured** |

**Overall: 3.4 → 170 TPS, a 50× improvement**, decomposing as ~28× from
correcting the benchmark harness and orderer configuration, and a further ~1.8×
(and the elimination of collapse under load) from the composite-key chaincode
fix. The contended DCS path improves 73×.

### Was the guide's predicted ordering right?

| | Experiment | Guide's prediction | What actually happened |
|---|---|---|---|
| 1 | **A** saturation sweep | "Yes, large" | **Correct** — 3.4 → 94 TPS, ~1 hour, no code changes |
| 2 | **C** chaincode keys | "Yes, if A flattens early" | **Correct, and necessary** — A did flatten (collapse at 200 TPS, 95% of failures were MVCC). C removed it entirely |
| 3 | **B** distributed oracle | "No — availability + security only" | **Correct** — 0.083% of tx volume, 0 on the Fabric write path |

The guide's diagnosis was accurate on all three counts. Its caveat that "the
throughput numbers need your machine" was also right: every figure above is a
measurement, not a projection.

Two of the guide's incidental claims were wrong, and one was under-stated:

- "should still be 116 passing" — the repository baseline is **112**; the patch
  adds no tests, so nothing regressed.
- STEP-BY-STEP C.3 says pass `seq` as the *third* argument to `LogGPS`; the
  patch's own Go signature puts it **second**. Follow the Go signature.
- The patch's `bench-oracle.js` and `bridge-distributed.js` could not produce a
  single valid measurement as delivered (three separate defects, §B.0). The
  author flagged only that they were "syntax-checked", which was accurate but
  easy to under-read.

---

## What to change in the paper

**Section VI-7 / Table VII.** Replace the 3.3–4.5 TPS figures and the
"throughput is low, we argue it is the environment" framing. The honest, much
stronger statement is:

> The UAV Operational Chain sustains 170 TPS of GPS telemetry at 100% commit
> rate on a 3-node Fabric deployment. The previously reported 3.4 TPS was an
> artifact of the measurement harness — a `fixed-rate tps: 5` cap and three
> chaincode invocations counted as one transaction — compounded by a
> demo-tuned orderer (`BatchTimeout 2s`, `MaxMessageCount 10`) at which a block
> can never fill before its timeout expires.

State the offered-load curve and the knee, not a single number. Report
**committed** throughput and say so explicitly; Caliper's default column counts
sent transactions.

**Section IV / Algorithm 1 (DCS).** The paper's own scenario — ~100 UAVs bidding
for one order — was capped at ~1 submission per second by the storage layout,
with 96–99% of bids rejected. This is worth stating as a finding *and* as a
resolved limitation: with one composite key per submission it commits 89.7 TPS
at 100% success, and Algorithm 1 is unchanged.

**Section IV-B-3 (oracle SPOF).** Now closed with a measurement, not an
argument: 2-of-3 quorum certified 200/200 prescriptions through the loss of one
replica with zero missed attestations, and stalled at 0/40 on the loss of a
second — a measured fault-tolerance boundary of `N − M = 1` versus `N − M = 0`
for the single-process bridge. Present it as security + availability. Do **not**
claim it improves throughput; it measurably does not, and a reviewer will check.

**New, defensible security claim.** `SC7Q.attest`'s on-chain
`sc7.checkHash(rxHash) != 0` guard is the first verification anywhere in the
system that an `rxHash` reaching the UOC was actually issued by the PDC.
`delivery_orders.go` currently takes it as an unverified string. Worth its own
paragraph.

**Threats to validity — state these.**
1. Single-host Docker deployment; "WAN delay" is netem-injected, not a real WAN.
2. Fabric `test-network` is 1 orderer + 2 peers with a single Raft node; results
   do not speak to multi-orderer consensus overhead.
3. The 200/400 TPS overload rows are unstable and are not quoted as throughput.
4. `BLOOM_FILTER` remains a shared-key hotspot (§C.5.5); UAV onboarding
   serialises. Off the hot path, but it bounds fleet-registration rate.
5. Ethereum-side numbers come from a Hardhat node with 1 s interval mining, not
   the 5-node Clique cluster. The Clique path (`--cluster 5`) is supported by
   `setup-oracle-quorum.js` and is the natural next run.
6. At 150 ms injected delay the failures are client-side submission timeouts,
   not committed-transaction failures; the 22.6 TPS figure is a lower bound
   until the sweep is repeated with a raised gateway timeout.

---

## Reproducibility

Everything above is reproducible from the repository. Commands are in
`New_Approach/README.md`; raw logs for every quoted number are in
`New_Approach/results/`:

| Log | Section |
|---|---|
| `A0-baseline-original-benchmark.log` | A.0 baseline reproduction |
| `A1-sweep-defaultOrderer.log` | A.1 default orderer |
| `A2-sweep-tunedOrderer.log` | A.2 tuned orderer, A.3, A.5 |
| `A3-dcs-v2.1-unpatched.log` | C.3 spread-key DCS control |
| `C0-dcs-hotround-v2.1-unpatched.log` | C.3 contended DCS, ccv 2.1 |
| `C1-dcs-hotround-v3.0-patched.log` | C.3 contended DCS, ccv 3.0 |
| `C2-gps-sweep-v3.0-patched.log` | C.4 GPS sweep, ccv 3.0 |
| `B1..B3-*.log` | B.0 as-shipped oracle (defective) |
| `BF1..BF3-*.log` | B.1 corrected oracle + failover |
| `W-wan-{0,50,100,150}ms-v3.log` | WAN sweep |

Regenerate any table with:

```bash
node network-multinode/parse-committed-tps.js network-multinode/results/<log>
```

**Environment left in this state:** Fabric `test-network` up on channel
`dcbachannel` with `dcba-uoc` ccv 3.0 seq 3; netem cleared to 0 ms; no Hardhat
node running. `configtx.yaml` retains the tuned batch settings, with the
original at `configtx.yaml.dcba-backup`.

---
