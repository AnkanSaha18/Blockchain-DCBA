# DCBA — Step-by-Step Guide

Written against commit `f281d7c` of `AnkanSaha18/Blockchain-DCBA`.

---

## STEP 0 — Know which tree you are in

Your repo contains **two copies** of the project:

```
Blockchain-DCBA/
├── contracts/  benchmark/  chaincode/  oracle/  scripts/  test/   <- STALE copy
└── Blockchain/
    ├── contracts/  benchmark/  chaincode/  oracle/  scripts/  test/
    └── network-multinode/        <- only here; this is the LIVE tree
```

They have drifted apart:

| File | root/ | Blockchain/ |
|---|---|---|
| `package.json` | `dcba-benchmark`, Caliper deps only, no `"type": "module"` | `dcba-contracts`, Hardhat + Caliper, `"type": "module"` |
| `benchmark/network.yaml` | keystore `a678d29…_sk`, profile in `/home/ankan/dcba/` | keystore `priv_sk`, profile in fabric-samples |
| `benchmark/workload/dcs_submit.js` | differs | differs |
| `network-multinode/` | absent | present |

`network-multinode/fabric/run-caliper.sh` does `cd "$(dirname "$0")/../.."`, which
lands in `Blockchain/`. **Every command below runs from `Blockchain/`.**

> Housekeeping: delete the root duplicate, or add a `README` line saying which
> is authoritative. A reviewer who clones this and runs the root copy gets a
> `package.json` with no Hardhat in it.

```bash
git clone https://github.com/AnkanSaha18/Blockchain-DCBA.git
cd Blockchain-DCBA/Blockchain
npm install
```

---

## STEP 1 — Copy the new files in

From the unzipped patch folder:

```bash
PATCH=/path/to/dcba-patch

cp $PATCH/benchmark/benchmark-scale.yaml            benchmark/
cp $PATCH/benchmark/workload/gps_log_single.js      benchmark/workload/
cp $PATCH/benchmark/workload/dcs_submit_single.js   benchmark/workload/
cp $PATCH/oracle/quorum/SC7Q_OracleQuorum.sol       contracts/
cp $PATCH/oracle/bridge-distributed.js              oracle/
cp $PATCH/oracle/bench-oracle.js                    oracle/
cp $PATCH/scripts/setup-oracle-quorum.js            scripts/
```

Note `SC7Q_OracleQuorum.sol` goes in **`contracts/`**, not `oracle/quorum/` —
Hardhat only compiles what is under `contracts/`.

Verify nothing broke:

```bash
npx hardhat compile      # should compile 8 contracts now
npx hardhat test         # should still be 116 passing, 0 failing
```

---

## EXPERIMENT A — Find the real Fabric ceiling

**Do this one first.** It is cheap, it needs no code changes, and it is the
result the paper actually needs.

### A.1 Fix the hardcoded paths in `benchmark/network.yaml`

`benchmark/network.yaml` currently hardcodes `/home/ankan/...` **and** a
keystore filename. Fabric regenerates the keystore on every `network.sh up`, so
this path breaks on a fresh network and on anyone else's machine. Replace the
three paths with a generated file:

```bash
cat > benchmark/gen-network-yaml.sh <<'EOF'
#!/usr/bin/env bash
# Regenerates benchmark/network.yaml against the CURRENT test-network crypto.
set -euo pipefail
FS="${FABRIC_SAMPLES:-$HOME/fabric/fabric-samples}"
ORG1="$FS/test-network/organizations/peerOrganizations/org1.example.com"
KEY=$(ls "$ORG1/users/Admin@org1.example.com/msp/keystore/" | head -1)

cat > benchmark/network.yaml <<YAML
name: dcba-uoc-network
version: "2.0.0"

caliper:
  blockchain: fabric

channels:
  - channelName: dcbachannel
    contracts:
      - id: dcba-uoc
        contractID: dcba-uoc

organizations:
  - mspid: Org1MSP
    identities:
      certificates:
        - name: Admin@org1
          clientPrivateKey:
            path: $ORG1/users/Admin@org1.example.com/msp/keystore/$KEY
          clientSignedCert:
            path: $ORG1/users/Admin@org1.example.com/msp/signcerts/Admin@org1.example.com-cert.pem
    connectionProfile:
      path: $ORG1/connection-org1.yaml
      discover: true
YAML
echo "network.yaml regenerated (keystore: $KEY)"
EOF
chmod +x benchmark/gen-network-yaml.sh
```

### A.2 Raise the orderer batch limits

This is half the latency. In `$FABRIC_SAMPLES/test-network/configtx/configtx.yaml`,
under `Orderer:`:

```yaml
BatchTimeout: 500ms          # was 2s
BatchSize:
  MaxMessageCount: 500       # was 10
  AbsoluteMaxBytes: 99 MB
  PreferredMaxBytes: 2 MB
```

**Why:** at your configured 5 TPS, a 10-message block can never fill before the
2 s timeout fires. Nearly all of the 1.55 s average latency in Table VII is
idle block-wait, not work.

### A.3 Bring up the network and run

```bash
cd "$FABRIC_SAMPLES/test-network"
./network.sh down
./network.sh up createChannel -c dcbachannel
./network.sh deployCC -ccn dcba-uoc \
  -ccp ~/Blockchain-DCBA/Blockchain/chaincode/dcba-uoc \
  -ccl go -c dcbachannel -ccv 2.0

cd ~/Blockchain-DCBA/Blockchain
./benchmark/gen-network-yaml.sh

mkdir -p network-multinode/results
npx caliper launch manager \
  --caliper-workspace . \
  --caliper-networkconfig benchmark/network.yaml \
  --caliper-benchconfig benchmark/benchmark-scale.yaml \
  --caliper-flow-only-test \
  --caliper-fabric-gateway-enabled \
  2>&1 | tee network-multinode/results/saturation-3node-0ms.log
```

### A.4 Read the result

The summary table now has 7 rows. Plot **offered load (x)** against
**throughput (y)**:

- while throughput tracks offered load 1:1, you are **harness-bound**
- where it flattens is the **actual system ceiling**
- the `gps-fixed-load` and `dcs-fixed-load` rows converge on that ceiling
  automatically

Expect a number an order of magnitude above 4.5 TPS. If it flattens early
(< 50 TPS), that is Experiment C's problem, not the harness — go to C.

### A.5 Repeat under WAN delay

To keep Table VII's structure but with meaningful numbers:

```bash
cd network-multinode/fabric
for ms in 0 50 100 150; do
  ./apply-latency.sh $ms
  cd ../..
  npx caliper launch manager --caliper-workspace . \
    --caliper-networkconfig benchmark/network.yaml \
    --caliper-benchconfig benchmark/benchmark-scale.yaml \
    --caliper-flow-only-test --caliper-fabric-gateway-enabled \
    2>&1 | tee network-multinode/results/saturation-3node-${ms}ms.log
  cd network-multinode/fabric
done
./apply-latency.sh 0
```

---

## EXPERIMENT B — Distributed oracle feasibility

This answers your question empirically. It will **not** raise UOC TPS — but it
removes the SPOF and closes a real security gap, and the harness prints the
numbers that let you say so in the paper with evidence.

### B.1 Start the PDC

**Option 1 — Hardhat (fast, for the logic):**

```bash
cd ~/Blockchain-DCBA/Blockchain
npx hardhat node               # terminal 1, leave running
```

**Option 2 — the 5-node Clique cluster (realistic, matches Section VI-8):**

```bash
cd network-multinode/ethereum
./start-cluster.sh 5
cd ../..
```

### B.2 Deploy

```bash
# terminal 2, from Blockchain/
npx hardhat run scripts/deploy.js --network localhost

# Hardhat:
node scripts/setup-oracle-quorum.js --replicas 3 --quorum 2
# Clique cluster instead:
# node scripts/setup-oracle-quorum.js --replicas 3 --quorum 2 --cluster 5
```

`setup-oracle-quorum.js` does everything the harness needs in one shot:
deploys `SC7Q`, derives and funds 3 replica wallets, registers them, registers
a benchmark HP and patient in SC-1, and grants SC-2 consent. Without that last
part `SC3.addRecord` reverts with *"No patient consent"* — which is why the
existing `oracle/bridge.js` has never been driven at load.

It writes `oracle-replicas.json` and adds `SC7Q` to `deployed-addresses.json`.

### B.3 Start the replicas

Three terminals:

```bash
node oracle/bridge-distributed.js --id 0
node oracle/bridge-distributed.js --id 1
node oracle/bridge-distributed.js --id 2
```

### B.4 Run the harness

```bash
node oracle/bench-oracle.js --prescriptions 200
```

It reports oracle share of transaction volume (Q1), certification throughput
and quorum latency p50/p95 (Q2), and replication cost/benefit (Q3), then prints
a verdict block you can quote.

### B.5 The failover test — this is the result worth publishing

While the harness is running, kill one replica:

```bash
# in replica 1's terminal
Ctrl-C
```

Quorum is 2-of-3, so certification continues uninterrupted. Then kill a second
and watch certification stall — that is your measured fault-tolerance boundary,
`N − M = 1`. Compare against today's single `bridge.js`, where `N − M = 0`.

For the paper: *"the replicated bridge sustained certification through the loss
of ⌊(N−M)⌋ = 1 of 3 replicas with zero missed attestations; the single-process
bridge halts on any failure."*

---

## EXPERIMENT C — The architectural fix

Apply this if Experiment A flattens early. It addresses the real ceiling.

### C.1 The defect

`chaincode/dcba-uoc/delivery_lifecycle.go`, `LogGPS`:

```go
data, _ := ctx.GetStub().GetState("DEL_" + orderID)
json.Unmarshal(data, &d)
d.GPSLogs = append(d.GPSLogs, GPSLog{...})
d.GPSUpdateCount++
return ctx.GetStub().PutState("DEL_"+orderID, updated)
```

Every GPS log for an order reads and writes the **same key**. Two logs in one
block are an MVCC read-write conflict and one is rejected — so per-order GPS
throughput is capped at ~1 write per block *regardless of cluster size*. And
the `GPSLogs` array grows by one entry per second, re-marshalled on every
write: a 20-minute flight ends up serialising a 1200-element array, making
total work O(n²) per delivery.

`DCSContract.SubmitScore` in `dcs_scoring.go` has the identical pattern on
`roundKey(roundID)` — meaning 100 UAVs competing in one round serialise at one
submission per block, which is exactly the case DCS exists for.

### C.2 Apply

Follow `chaincode-patch/delivery_lifecycle_loggps.go.patch`: one composite key
per GPS point (`GPS~orderID~seq`), range query for the audit trail. Same
treatment for `SubmitScore` (`SUB~roundID~uavID`).

Algorithm 1 is unaffected — `SUBMITSCORE` still writes only its own submission
and `CLOSEROUND` still takes the arg max over the round's submissions. Only the
storage layout changes.

### C.3 Redeploy and re-measure

```bash
cd "$FABRIC_SAMPLES/test-network"
./network.sh deployCC -ccn dcba-uoc \
  -ccp ~/Blockchain-DCBA/Blockchain/chaincode/dcba-uoc \
  -ccl go -c dcbachannel -ccv 3.0 -ccs 3     # bump version AND sequence
```

Then re-run A.3. Note the workload signature changed (`LogGPS` now takes a
`seq` argument) — update `gps_log_single.js` `submitTransaction` to pass
`String(this.txCounter)` as the third argument.

Also update `test/SC6.test.js` for the new `logGPS` signature if you mirror the
change into the Solidity SC-6.

---

## Ordering and expected effort

| | Experiment | Effort | Moves TPS? | Why do it |
|---|---|---|---|---|
| 1 | **A** — saturation sweep | ~1 hour | **Yes, large** | Replaces the 4.4 TPS apology with a real ceiling |
| 2 | **C** — chaincode keys | ~half a day | **Yes, if A flattens** | Removes the genuine architectural cap |
| 3 | **B** — distributed oracle | ~2 hours | **No** | Closes the SPOF + an unverified-`rxHash` security gap |

If you only have time for one, do **A**. It is the difference between
*"throughput is low, we argue it is the environment"* and *"throughput is N TPS;
here is the curve."*

---

## Two repo issues to fix regardless

1. **Root/`Blockchain/` duplication** — pick one, delete or clearly mark the
   other. Anyone reproducing your work from the root gets a `package.json` with
   no Hardhat.
2. **`benchmark/network.yaml` hardcodes `/home/ankan/...`** and a keystore
   filename that Fabric regenerates on every `network.sh up`. Use
   `gen-network-yaml.sh` from A.1 and gitignore the generated file.
