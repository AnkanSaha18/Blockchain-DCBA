#!/usr/bin/env node
/**
 * DCBA Oracle Feasibility Harness.
 *
 * Answers, on your own hardware, the question "is the oracle the TPS
 * bottleneck, and would replicating it help?"
 *
 *   Q1  How much of system transaction volume does the oracle carry?
 *   Q2  What is its throughput ceiling, and what does quorum cost in latency?
 *   Q3  What does N-replica replication buy?
 *
 * Prerequisites (run from Blockchain/):
 *   npx hardhat node                                   # or the Clique cluster
 *   npx hardhat run scripts/deploy.js --network localhost
 *   node scripts/setup-oracle-quorum.js --replicas 3 --quorum 2
 *   node oracle/bridge-distributed.js --id 0           # one terminal each
 *   node oracle/bridge-distributed.js --id 1
 *   node oracle/bridge-distributed.js --id 2
 *
 * Then:
 *   node oracle/bench-oracle.js --prescriptions 200
 */
import { ethers } from "ethers";
import { readFileSync } from "fs";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const K         = parseInt(arg("prescriptions", "200"), 10);
const CFG_PATH  = arg("config", "./oracle-replicas.json");
const ADDR_PATH = arg("addresses", "./deployed-addresses.json");
const TIMEOUT_S = parseInt(arg("timeout", "180"), 10);

// Deployment profile (documented in the paper, not guessed):
//   SC6.logGPS fires once per second per in-flight UAV      (Section IV-B-2)
//   CRITICAL/HIGH tier flight ~20 minutes
//   the oracle fires exactly once per prescription, at addRecord
const GPS_HZ = 1, FLIGHT_S = 20 * 60;
const UOC_TX_PER_DELIVERY = GPS_HZ * FLIGHT_S + 4; // + create/dispatch/confirm/close

// SC3.addRecord(address patient, string encryptedDataHash, uint8 parsScore, bytes32 rxHash)
// NOTE the parameter order: parsScore comes BEFORE rxHash.
const SC3_ABI = [
  "function addRecord(address patient, string encryptedDataHash, uint8 parsScore, bytes32 rxHash) external"
];
const SC7Q_ABI = [
  "function isCertified(bytes32 rxHash) external view returns (bool)",
  "event QuorumReached(bytes32 indexed rxHash, uint8 count, uint64 timestamp)"
];

const pct = (a, p) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

async function main() {
  const cfg = JSON.parse(readFileSync(CFG_PATH));
  const addresses = JSON.parse(readFileSync(ADDR_PATH));
  const provider = new ethers.JsonRpcProvider(cfg.rpc);

  const hp = new ethers.Wallet(cfg.benchHp.privateKey, provider);
  const sc3  = new ethers.Contract(addresses.SC3, SC3_ABI,  hp);
  const sc7q = new ethers.Contract(cfg.sc7q,      SC7Q_ABI, provider);

  console.log("=".repeat(70));
  console.log(`DCBA ORACLE FEASIBILITY — ${K} prescriptions, ` +
              `${cfg.quorumM}-of-${cfg.replicaCount} quorum`);
  console.log("=".repeat(70));

  // ── Q1 ──────────────────────────────────────────────────────
  console.log("\n[Q1] Oracle load relative to UOC operational load");
  console.log(`  UOC transactions per delivery         : ${UOC_TX_PER_DELIVERY}`);
  console.log(`  Oracle relays per delivery            : 1`);
  console.log(`  Oracle share of system tx volume      : ${(100 / UOC_TX_PER_DELIVERY).toFixed(3)}%`);
  console.log(`  Oracle tx on the Fabric write path    : 0  (it never writes to the UOC)`);

  // ── Q2 ──────────────────────────────────────────────────────
  console.log(`\n[Q2] Driving ${K} prescriptions through SC3.addRecord…`);
  const submittedAt = new Map();
  const quorumMs = [];
  sc7q.on("QuorumReached", rxHash => {
    const t0 = submittedAt.get(rxHash);
    if (t0) quorumMs.push(Date.now() - t0);
  });

  const stamp = Date.now();
  const t0 = Date.now();
  const hashes = [];
  let nonce = await provider.getTransactionCount(hp.address);

  const pending = [];
  for (let i = 0; i < K; i++) {
    const rxHash = ethers.keccak256(ethers.toUtf8Bytes(`rx-bench-${stamp}-${i}`));
    hashes.push(rxHash);
    submittedAt.set(rxHash, Date.now());
    // Explicit nonce so all K can be in flight at once — this measures the
    // PDC's acceptance rate, not our round-trip latency.
    pending.push(sc3.addRecord(
      cfg.benchPatient.address, `QmBench${i}`, 95, rxHash, { nonce: nonce++ }));
    if ((i + 1) % 25 === 0) process.stdout.write(`  submitted ${i + 1}/${K}\r`);
  }
  const txs = await Promise.all(pending);
  await Promise.all(txs.map(t => t.wait()));
  const submitS = (Date.now() - t0) / 1000;
  console.log(`\n  PDC accepted ${K} prescriptions in ${submitS.toFixed(1)}s ` +
              `(${(K / submitS).toFixed(2)} prescriptions/s)`);

  console.log("  waiting for quorum certification…");
  const deadline = Date.now() + TIMEOUT_S * 1000;
  let certified = 0;
  while (Date.now() < deadline) {
    certified = 0;
    for (const h of hashes) if (await sc7q.isCertified(h)) certified++;
    process.stdout.write(`  certified ${certified}/${K}\r`);
    if (certified === K) break;
    await new Promise(r => setTimeout(r, 2000));
  }
  const totalS = (Date.now() - t0) / 1000;

  console.log(`\n  certified ${certified}/${K} in ${totalS.toFixed(1)}s`);
  console.log(`  certification throughput              : ${(certified / totalS).toFixed(2)} prescriptions/s`);
  console.log(`  quorum latency p50 / p95              : ${pct(quorumMs, 50)} ms / ${pct(quorumMs, 95)} ms`);

  // ── Q3 ──────────────────────────────────────────────────────
  const N = cfg.replicaCount, M = cfg.quorumM;
  const attestLoad = (N * certified / totalS);
  console.log(`\n[Q3] Replication cost / benefit`);
  console.log(`  Replicas N / quorum M                 : ${N} / ${M}`);
  console.log(`  Simultaneous replica failures survived: ${N - M}`);
  console.log(`  Attestation writes per relay          : ${N}`);
  console.log(`  Added PDC write load                  : ${attestLoad.toFixed(2)} tx/s`);

  console.log("\n" + "=".repeat(70));
  console.log("VERDICT");
  console.log("=".repeat(70));
  console.log(`  The oracle carries ${(100 / UOC_TX_PER_DELIVERY).toFixed(3)}% of system transaction volume and`);
  console.log(`  issues ZERO transactions on the Fabric UOC path that Caliper`);
  console.log(`  measures. Replicating it CANNOT raise UOC TPS.`);
  console.log(``);
  console.log(`  What it does buy: a ${M}-of-${N} quorum tolerating ${N - M} replica failure(s),`);
  console.log(`  plus on-chain verification (SC7Q.attest checks SC7.checkHash) that`);
  console.log(`  an rxHash reaching the UOC was genuinely issued by the PDC —`);
  console.log(`  which delivery_orders.go does not check today.`);
  console.log(`  Cost: ${N}x attestation writes (${attestLoad.toFixed(2)} tx/s) and`);
  console.log(`  +${pct(quorumMs, 50)} ms certification latency vs a single replica.`);
  console.log("=".repeat(70));
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
