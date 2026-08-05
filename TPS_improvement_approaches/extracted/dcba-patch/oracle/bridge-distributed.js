#!/usr/bin/env node
/**
 * DCBA Distributed Oracle Bridge — replica process.
 *
 * Replaces the single-process oracle/bridge.js with N independent replicas.
 * Each replica:
 *   1. subscribes to SC3.RecordAdded on the PDC
 *   2. independently re-verifies the hash against SC-7 (never trusts the event)
 *   3. posts an attestation to SC-7Q
 *   4. retries idempotently — SC7Q.attest reverts on a duplicate, so
 *      at-least-once delivery is safe with no deduplication bookkeeping
 *
 * Liveness: with N replicas and quorum M, the bridge survives N-M simultaneous
 * replica failures with no leader election and no operator intervention.
 *
 * Prerequisite: node scripts/setup-oracle-quorum.js --replicas N --quorum M
 *
 * Usage (one terminal each), run from Blockchain/ :
 *   node oracle/bridge-distributed.js --id 0
 *   node oracle/bridge-distributed.js --id 1
 *   node oracle/bridge-distributed.js --id 2
 */
import { ethers } from "ethers";
import { readFileSync, appendFileSync, mkdirSync, existsSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const REPLICA_ID = parseInt(arg("id", "0"), 10);
const CFG_PATH   = arg("config", "./oracle-replicas.json");
const ADDR_PATH  = arg("addresses", "./deployed-addresses.json");

const SC3_ABI = [
  "event RecordAdded(uint256 indexed recordId, address indexed hp, address indexed patient, bytes32 rxHash, uint8 parsScore)"
];
const SC7Q_ABI = [
  "function attest(bytes32 rxHash) external",
  "function isCertified(bytes32 rxHash) external view returns (bool)",
  "function quorumStatus(bytes32 rxHash) external view returns (uint8,uint8,uint8)",
  "event QuorumReached(bytes32 indexed rxHash, uint8 count, uint64 timestamp)"
];

const METRIC_DIR = join(__dirname, "metrics");
if (!existsSync(METRIC_DIR)) mkdirSync(METRIC_DIR, { recursive: true });
const METRIC_FILE = join(METRIC_DIR, `replica-${REPLICA_ID}.jsonl`);
const record = o => appendFileSync(METRIC_FILE,
  JSON.stringify({ replica: REPLICA_ID, ts: Date.now(), ...o }) + "\n");

/** attest() reverting with "already attested" is SUCCESS, not failure. */
async function attestWithRetry(sc7q, rxHash, maxAttempts = 6) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await (await sc7q.attest(rxHash)).wait();
      return { ok: true, attempts: attempt };
    } catch (e) {
      const msg = (e.shortMessage || e.message || "").toLowerCase();
      if (msg.includes("already attested")) {
        return { ok: true, attempts: attempt, duplicate: true };
      }
      // "no such hash": the replica saw the event before the record committed.
      // Back off and re-check rather than attesting to something unverified.
      if (attempt === maxAttempts) {
        return { ok: false, attempts: attempt, reason: msg.slice(0, 60) };
      }
      await new Promise(r => setTimeout(r, 2 ** attempt * 100 + Math.random() * 200));
    }
  }
  return { ok: false, attempts: maxAttempts, reason: "max-attempts" };
}

async function main() {
  const cfg = JSON.parse(readFileSync(CFG_PATH));
  const addresses = JSON.parse(readFileSync(ADDR_PATH));
  const me = cfg.replicas.find(r => r.id === REPLICA_ID);
  if (!me) { console.error(`replica id ${REPLICA_ID} not in ${CFG_PATH}`); process.exit(1); }

  const provider = new ethers.JsonRpcProvider(cfg.rpc);
  const signer   = new ethers.Wallet(me.privateKey, provider);

  const sc3  = new ethers.Contract(addresses.SC3, SC3_ABI,  provider);
  const sc7q = new ethers.Contract(cfg.sc7q,      SC7Q_ABI, signer);

  console.log(`Oracle replica ${REPLICA_ID}/${cfg.replicaCount} (quorum ${cfg.quorumM}-of-${cfg.replicaCount})`);
  console.log(`  signer : ${me.address}`);
  console.log(`  SC3    : ${addresses.SC3}`);
  console.log(`  SC7Q   : ${cfg.sc7q}`);
  console.log(`  metrics: ${METRIC_FILE}\n`);

  let relayed = 0;
  const latencies = [];

  sc3.on("RecordAdded", async (recordId, hp, patient, rxHash) => {
    const t0 = Date.now();
    const res = await attestWithRetry(sc7q, rxHash);
    const dt = Date.now() - t0;

    if (res.ok && !res.duplicate) { relayed++; latencies.push(dt); }
    record({ event: "attest", rxHash, ok: res.ok, duplicate: !!res.duplicate,
             attempts: res.attempts, latencyMs: dt, reason: res.reason || null });

    const sorted = [...latencies].sort((a, b) => a - b);
    const p50 = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    console.log(`[r${REPLICA_ID}] ${rxHash.slice(0, 12)}… ` +
      `${res.ok ? (res.duplicate ? "dup " : "OK  ") : "FAIL"} ` +
      `${dt}ms | relayed=${relayed} p50=${p50}ms`);
  });

  // Quorum certification is what the UOC side waits on — logged separately so
  // the harness measures end-to-end certification, not per-replica latency.
  sc7q.on("QuorumReached", (rxHash, count, timestamp) => {
    record({ event: "quorum", rxHash, count: Number(count), chainTs: Number(timestamp) });
    if (REPLICA_ID === 0) console.log(`  ==> QUORUM ${count}/${cfg.replicaCount} on ${rxHash.slice(0, 12)}…`);
  });

  console.log("listening for SC3 RecordAdded…\n");
  setInterval(() => {}, 10_000);
}

main().catch(e => { console.error(e); process.exit(1); });
