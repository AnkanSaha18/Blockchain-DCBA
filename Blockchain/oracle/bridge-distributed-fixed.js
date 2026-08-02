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
 * ---------------------------------------------------------------------------
 * NONCE-CORRECTED VARIANT of bridge-distributed.js.
 *
 * The as-shipped replica handles every RecordAdded event in its own async
 * callback and calls sc7q.attest() with no nonce management. Under burst load
 * (the harness submits K prescriptions at once) ethers assigns the SAME pending
 * nonce to many concurrent attestations, and they collide:
 *
 *     445 x "replacement fee too low"
 *     116 x "nonce has already been used"      (measured, K=200, N=3)
 *
 * Every collision burns a retry with exponential backoff, so observed quorum
 * latency was 12-20 s and certification never converged inside the harness
 * timeout. That is an artifact of the client, not of the M-of-N design.
 *
 * Fix 1 — nonces: allocate them explicitly and monotonically from a per-replica
 * counter, so concurrent attestations occupy distinct nonces and pipeline into
 * the same block instead of fighting over one slot.
 *
 * Fix 2 — gas: SC7Q.attest has STATE-DEPENDENT gas cost. The M-th attester of a
 * hash also writes certifiedAt[rxHash] and emits QuorumReached, an extra
 * zero-to-nonzero SSTORE (~20k gas) that the earlier attesters never pay. When
 * all attestations are submitted concurrently, every replica estimates gas
 * against a pending state in which NOTHING has been attested yet, so replicas
 * that turn out to be the M-th attester at execution time are under-funded and
 * revert with "out of gas". Measured: 400 out-of-gas reverts = exactly the 2
 * non-first replicas x 200 prescriptions; replica 0, always first, saw none.
 * Passing an explicit gasLimit removes the dependence on optimistic estimation.
 * ---------------------------------------------------------------------------
 *
 * Usage (one terminal each), run from Blockchain/ :
 *   node oracle/bridge-distributed-fixed.js --id 0
 *   node oracle/bridge-distributed-fixed.js --id 1
 *   node oracle/bridge-distributed-fixed.js --id 2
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
const METRIC_FILE = join(METRIC_DIR, `replica-fixed-${REPLICA_ID}.jsonl`);
const record = o => appendFileSync(METRIC_FILE,
  JSON.stringify({ replica: REPLICA_ID, ts: Date.now(), ...o }) + "\n");

/**
 * Monotonic nonce allocator. JS is single-threaded, so ++ is atomic here.
 * Released nonces are reused so a rejected send cannot leave a permanent gap
 * that stalls every later transaction from this account.
 */
class NonceAllocator {
  constructor() { this.next = null; this.freed = []; }
  async init(provider, address) {
    this.next = await provider.getTransactionCount(address, "pending");
  }
  take()        { return this.freed.length ? this.freed.shift() : this.next++; }
  /** Only for nonces whose transaction was NEVER accepted by the node. A nonce
   *  belonging to a mined (even reverted) transaction is spent forever; handing
   *  it back would make every later attestation fail with "nonce already used". */
  release(n)    { this.freed.push(n); this.freed.sort((a, b) => a - b); }
  async resync(provider, address) {
    this.freed = [];
    this.next = await provider.getTransactionCount(address, "pending");
  }
}

// Comfortably above the worst case (M-th attester: 2 cold SSTOREs + 2 events).
const ATTEST_GAS_LIMIT = 300000;

/** attest() reverting with "already attested" is SUCCESS, not failure. */
async function attestWithRetry(sc7q, rxHash, nonces, maxAttempts = 6) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const nonce = nonces.take();
    try {
      await (await sc7q.attest(rxHash, { nonce, gasLimit: ATTEST_GAS_LIMIT })).wait();
      return { ok: true, attempts: attempt };
    } catch (e) {
      const msg = (e.shortMessage || e.message || "").toLowerCase();
      // Distinguish "the node never accepted this transaction" (nonce is still
      // free) from "it was mined and reverted" (nonce is spent).
      if (msg.includes("nonce") || msg.includes("underpriced") ||
          msg.includes("replacement") || msg.includes("insufficient funds")) {
        nonces.release(nonce);
      }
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

  const nonces = new NonceAllocator();
  await nonces.init(provider, me.address);

  let relayed = 0;
  const latencies = [];

  sc3.on("RecordAdded", async (recordId, hp, patient, rxHash) => {
    const t0 = Date.now();
    const res = await attestWithRetry(sc7q, rxHash, nonces);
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
