#!/usr/bin/env node
/**
 * DCBA — one-shot setup for the distributed oracle quorum.
 *
 *   1. deploys SC7Q_OracleQuorum against the SC-7 already in deployed-addresses.json
 *   2. derives N replica wallets deterministically, funds them from the TA
 *   3. registers them as authorised replicas
 *   4. registers a benchmark HP + patient in SC-1 and grants consent in SC-2
 *      (addRecord reverts without both, so the harness cannot run otherwise)
 *   5. writes oracle-replicas.json and updates deployed-addresses.json
 *
 * Works against BOTH targets used in the paper:
 *   Hardhat node   : node scripts/setup-oracle-quorum.js --replicas 3 --quorum 2
 *   Clique cluster : node scripts/setup-oracle-quorum.js --replicas 3 --quorum 2 \
 *                      --cluster 5
 *
 * Run from the Blockchain/ directory, AFTER scripts/deploy.js.
 */
import { ethers } from "ethers";
import hre from "hardhat";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const N        = parseInt(arg("replicas", "3"), 10);
const M        = parseInt(arg("quorum", "2"), 10);
const CLUSTER  = arg("cluster", null);           // e.g. "5" -> network-multinode/ethereum/cluster-5
const RPC      = arg("rpc", CLUSTER ? "http://127.0.0.1:8545" : "http://127.0.0.1:8545");
const FUND_ETH = arg("fund", "10");

if (M > N) { console.error("quorum M cannot exceed replicas N"); process.exit(1); }

/** Deterministic keys so replicas can be restarted without re-registration. */
const replicaKey = i => ethers.keccak256(ethers.toUtf8Bytes(`dcba-oracle-replica-${i}`));
const BENCH_HP_KEY      = ethers.keccak256(ethers.toUtf8Bytes("dcba-bench-hp"));
const BENCH_PATIENT_KEY = ethers.keccak256(ethers.toUtf8Bytes("dcba-bench-patient"));

async function main() {
  const provider = new ethers.JsonRpcProvider(RPC);

  // ── TA signer: Hardhat account 0, or the Clique cluster deployer ──
  let ta;
  if (CLUSTER) {
    const info = JSON.parse(readFileSync(
      join("network-multinode", "ethereum", `cluster-${CLUSTER}`, "cluster-info.json")));
    ta = new ethers.Wallet(info.deployer.privateKey, provider);
  } else {
    ta = await provider.getSigner(0);
  }
  const taAddr = await ta.getAddress();

  const addresses = JSON.parse(readFileSync("./deployed-addresses.json"));
  if (!addresses.SC7) { console.error("SC7 missing — run scripts/deploy.js first"); process.exit(1); }

  console.log("DCBA oracle quorum setup");
  console.log(`  RPC      : ${RPC}`);
  console.log(`  TA       : ${taAddr}`);
  console.log(`  N / M    : ${N} / ${M}`);
  console.log("─".repeat(58));

  // ── 1. deploy SC7Q ──────────────────────────────────────────
  const artifact = await hre.artifacts.readArtifact("SC7Q_OracleQuorum");
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, ta);
  const sc7q = await factory.deploy(addresses.SC7, M);
  await sc7q.waitForDeployment();
  const sc7qAddr = await sc7q.getAddress();
  console.log(`✓ SC7Q deployed          : ${sc7qAddr}`);

  // ── 2. fund + register replicas ─────────────────────────────
  const replicas = [];
  for (let i = 0; i < N; i++) {
    const w = new ethers.Wallet(replicaKey(i), provider);
    await (await ta.sendTransaction({ to: w.address, value: ethers.parseEther(FUND_ETH) })).wait();
    await (await sc7q.addReplica(w.address)).wait();
    replicas.push({ id: i, address: w.address, privateKey: replicaKey(i) });
    console.log(`✓ replica ${i} registered   : ${w.address}`);
  }

  // ── 3. benchmark actors: SC-1 registration + SC-2 consent ───
  // addRecord requires sc1.isActive(hp) AND sc2.hasAccess(hp, patient).
  const SC1_ABI = ["function register(address who, string role, string pubKeyHash) external",
                   "function isActive(address who) external view returns (bool)"];
  const SC2_ABI = ["function grantAccess(address hp, uint256 durationDays) external"];

  const sc1 = new ethers.Contract(addresses.SC1, SC1_ABI, ta);
  const hp      = new ethers.Wallet(BENCH_HP_KEY, provider);
  const patient = new ethers.Wallet(BENCH_PATIENT_KEY, provider);

  for (const w of [hp, patient]) {
    await (await ta.sendTransaction({ to: w.address, value: ethers.parseEther(FUND_ETH) })).wait();
  }
  if (!await sc1.isActive(hp.address)) {
    await (await sc1.register(hp.address, "hp", ethers.id("bench-hp-pubkey"))).wait();
  }
  if (!await sc1.isActive(patient.address)) {
    await (await sc1.register(patient.address, "patient", ethers.id("bench-patient-pubkey"))).wait();
  }
  console.log(`✓ bench HP registered    : ${hp.address}`);
  console.log(`✓ bench patient reg.     : ${patient.address}`);

  // durationDays = 0 -> indefinite consent (SC-2 semantics)
  const sc2 = new ethers.Contract(addresses.SC2, SC2_ABI, patient);
  await (await sc2.grantAccess(hp.address, 0)).wait();
  console.log(`✓ consent granted        : patient -> HP (indefinite)`);

  // ── 4. persist ──────────────────────────────────────────────
  addresses.SC7Q = sc7qAddr;
  writeFileSync("./deployed-addresses.json", JSON.stringify(addresses, null, 2));

  writeFileSync("./oracle-replicas.json", JSON.stringify({
    rpc: RPC, quorumM: M, replicaCount: N, sc7q: sc7qAddr,
    replicas,
    benchHp:      { address: hp.address,      privateKey: BENCH_HP_KEY },
    benchPatient: { address: patient.address, privateKey: BENCH_PATIENT_KEY }
  }, null, 2));

  console.log("\n📄 deployed-addresses.json updated (SC7Q)");
  console.log("📄 oracle-replicas.json written");
  console.log(`\nNext: start ${N} replicas, then run oracle/bench-oracle.js`);
}

main().catch(e => { console.error(e); process.exit(1); });
