# DCBA — Throughput Diagnosis & Distributed Oracle Feasibility

Drop-in additions for `AnkanSaha18/Blockchain-DCBA`. Nothing here overwrites an
existing file.

```
benchmark/benchmark-scale.yaml              <- new saturation sweep
benchmark/workload/gps_log_single.js        <- 1 invoke per Caliper tx
benchmark/workload/dcs_submit_single.js     <- 1 invoke per Caliper tx
oracle/quorum/SC7Q_OracleQuorum.sol         <- M-of-N attestation contract
oracle/bridge-distributed.js                <- replica process (run N of them)
oracle/bench-oracle.js                      <- feasibility harness
chaincode-patch/delivery_lifecycle_loggps.go.patch  <- the architectural fix
```

---

## Finding in one paragraph

The oracle is **not** the throughput bottleneck, and cannot be: it issues zero
transactions on the Fabric write path that Caliper measures. The measured
3.3–4.5 TPS is 64–94% of the **5 TPS offered load configured in
`benchmark/benchmark.yaml`** — the harness never asked for more. Three stacked
causes, in order of size:

| # | Cause | Evidence | Effect |
|---|---|---|---|
| 1 | `rateControl: fixed-rate, tps: 5` | `benchmark/benchmark.yaml` | Hard ceiling at 5 TPS |
| 2 | 3 sequential awaited invokes per Caliper tx | `dcs_submit.js`, `gps_log.js` | Reported TPS is 3× low; workers stall below their own send rate |
| 3 | Read-modify-write on one shared key per order/round | `LogGPS`, `SubmitScore` | Real architectural cap: ~1 write per key per block |

Causes 1 and 2 are harness artifacts and explain every number in Table VII.
Cause 3 is the genuine architectural limit and is what would bite at city scale.

---

## Experiment A — find the real ceiling (do this first)

Cheap, and it is what the paper actually needs.

```bash
cd ~/fabric/fabric-samples/test-network
./network.sh up createChannel -c dcbachannel
./network.sh deployCC -ccn dcba-uoc -ccp <repo>/Blockchain/chaincode/dcba-uoc \
    -ccl go -c dcbachannel -ccv 2.0

cd <repo>/Blockchain
cp -n <patch>/benchmark/benchmark-scale.yaml benchmark/
cp -n <patch>/benchmark/workload/*_single.js benchmark/workload/

npx caliper launch manager \
  --caliper-workspace . \
  --caliper-networkconfig benchmark/network.yaml \
  --caliper-benchconfig benchmark/benchmark-scale.yaml \
  --caliper-flow-only-test --caliper-fabric-gateway-enabled \
  2>&1 | tee network-multinode/results/saturation.log
```

Read the summary table. The rate ladder gives you a throughput/latency curve;
the `fixed-load` rounds converge on the actual ceiling. Expect the reported
number to rise by roughly an order of magnitude even before the chaincode
patch, purely from removing causes 1 and 2.

**Optional but recommended** — raise the orderer batch limits, which are tuned
for demos, not throughput. In `configtx.yaml`:

```yaml
BatchTimeout: 500ms      # was 2s
BatchSize:
  MaxMessageCount: 500   # was 10
  PreferredMaxBytes: 2 MB
```

At 5 TPS offered load, a 10-message block cannot fill before the 2 s timeout,
so nearly all of the observed 1.55 s average latency is idle block-wait.

---

## Experiment B — distributed oracle feasibility

```bash
# 1. deploy the quorum contract alongside the existing SC-7
cp -n <patch>/oracle/quorum/SC7Q_OracleQuorum.sol contracts/
# add to scripts/deploy.js:
#   const q = await (await ethers.getContractFactory("SC7Q_OracleQuorum"))
#                     .deploy(sc7.address, 2);
#   for (const r of replicaAddrs) await q.addReplica(r);
#   addresses.SC7Q = await q.getAddress();
npx hardhat run scripts/deploy.js --network localhost

# 2. start N replicas, each in its own terminal
cp -n <patch>/oracle/bridge-distributed.js oracle/
node oracle/bridge-distributed.js --id 0 --replicas 3 --quorum 2
node oracle/bridge-distributed.js --id 1 --replicas 3 --quorum 2
node oracle/bridge-distributed.js --id 2 --replicas 3 --quorum 2

# 3. run the harness
cp -n <patch>/oracle/bench-oracle.js oracle/
node oracle/bench-oracle.js --prescriptions 200 --replicas 3 --quorum 2

# 4. failover test: kill one replica mid-run, confirm certification continues
kill %2      # quorum is 2-of-3, so 1 failure is survivable
```

### What the harness will report

It measures, rather than assumes:

- **Q1** oracle relays per 1000 UOC transactions — the oracle fires once per
  prescription, against ~1204 UOC writes per delivery (1 Hz GPS × 20 min flight
  + lifecycle transitions), so it carries **under 0.1%** of system transaction
  volume.
- **Q2** certification throughput and quorum latency, 1 replica vs N.
- **Q3** the cost: N attestation writes per relay on the PDC, and N−M
  simultaneous replica failures survived.

### Expected verdict

Replication will **not** raise UOC TPS, and will slightly *increase* oracle
latency (you now wait for M attestations instead of 1). What it buys is the
thing Section IV-B-3 already identifies as the open weakness: removal of the
single point of failure, plus — via `SC7Q.attest`'s on-chain
`sc7.checkHash(rxHash) != 0` guard — the first actual verification that a
`rxHash` reaching the UOC was ever issued by the PDC. Today
`delivery_orders.go` accepts `rxHash` as an unverified string parameter.

That is a **security and availability** contribution, not a performance one.
Frame it that way in the paper; a reviewer will check.

---

## Experiment C — the architectural fix

`chaincode-patch/delivery_lifecycle_loggps.go.patch` replaces the per-order
read-modify-write with one composite key per GPS point. Apply it, redeploy the
chaincode with a bumped version, and re-run Experiment A. This is the change
that removes the last real ceiling; it also eliminates the O(n²) work per
delivery caused by re-marshalling a growing `GPSLogs` array on every write.
