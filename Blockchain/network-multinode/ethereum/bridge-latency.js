#!/usr/bin/env node
// Measures real SC3.addRecord -> RecordAdded event-catch -> SC7.checkHash
// latency (the PDC-side leg of the oracle bridge) against a running
// multi-node Clique cluster, under whatever WAN delay is currently injected.
// Usage: node bridge-latency.js <N> <rounds> <label> <latencyMsForRecord>
import { ethers } from "ethers";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..", "..");

const N = parseInt(process.argv[2] || "5", 10);
const ROUNDS = parseInt(process.argv[3] || "10", 10);
const LABEL = process.argv[4] || `bridge-n${N}`;
const RECORDED_LATENCY_MS = process.argv[5] ? parseInt(process.argv[5], 10) : 0;

const clusterInfo = JSON.parse(readFileSync(join(__dirname, `cluster-${N}`, "cluster-info.json")));

function loadArtifact(name) {
  return JSON.parse(readFileSync(join(REPO_ROOT, "artifacts", "contracts", `${name}.sol`, `${name}.json`)));
}

async function main() {
  const provider = new ethers.JsonRpcProvider(clusterInfo.rpcUrl);
  const deployer = new ethers.Wallet(clusterInfo.deployer.privateKey, provider);

  const sc1Art = loadArtifact("SC1_IdentityRegistry");
  const sc2Art = loadArtifact("SC2_PatientConsent");
  const sc3Art = loadArtifact("SC3_MedicalRecords");
  const sc7Art = loadArtifact("SC7_OracleBridge");

  const sc1 = await (await new ethers.ContractFactory(sc1Art.abi, sc1Art.bytecode, deployer).deploy()).waitForDeployment();
  const sc7 = await (await new ethers.ContractFactory(sc7Art.abi, sc7Art.bytecode, deployer).deploy()).waitForDeployment();
  const sc2 = await (await new ethers.ContractFactory(sc2Art.abi, sc2Art.bytecode, deployer).deploy(await sc1.getAddress())).waitForDeployment();
  const sc3 = await (await new ethers.ContractFactory(sc3Art.abi, sc3Art.bytecode, deployer).deploy(await sc1.getAddress(), await sc2.getAddress(), await sc7.getAddress())).waitForDeployment();
  await (await sc7.connect(deployer).setSC3Address(await sc3.getAddress())).wait();

  const hpWallet = ethers.Wallet.createRandom().connect(provider);
  const patientWallet = ethers.Wallet.createRandom().connect(provider);
  await (await deployer.sendTransaction({ to: hpWallet.address, value: ethers.parseEther("1.0") })).wait();
  await (await deployer.sendTransaction({ to: patientWallet.address, value: ethers.parseEther("1.0") })).wait();

  await (await sc1.connect(deployer).register(hpWallet.address, "hp", "hp-pubkeyhash")).wait();
  await (await sc1.connect(deployer).register(patientWallet.address, "patient", "patient-pubkeyhash")).wait();
  await (await sc2.connect(patientWallet).grantAccess(hpWallet.address, 7)).wait();

  console.log(`Deployed SC1/SC2/SC3/SC7 for bridge-latency measurement (${N} node(s), injected=${RECORDED_LATENCY_MS}ms)`);

  const latencies = [];
  for (let i = 0; i < ROUNDS; i++) {
    const rxHash = ethers.keccak256(ethers.toUtf8Bytes(`rx-${Date.now()}-${i}`));

    const caught = new Promise(resolve => {
      sc3.once("RecordAdded", (recordId, hp, patient, hash, parsScore, event) => {
        resolve(Date.now());
      });
    });

    const t0 = Date.now();
    await (await sc3.connect(hpWallet).addRecord(patientWallet.address, `Qm${i}`, 80, rxHash)).wait();
    const caughtAt = await caught;
    const status = await sc7.checkHash(rxHash);
    const t1 = Date.now();

    const latency = t1 - t0;
    latencies.push(latency);
    console.log(`  round ${i + 1}/${ROUNDS}: event-catch=${caughtAt - t0}ms, total(incl. SC7 check)=${latency}ms, SC7 status=${status}`);
  }

  const avg = Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length);
  const result = {
    label: LABEL,
    nodeCount: N,
    injectedLatencyMs: RECORDED_LATENCY_MS,
    rounds: ROUNDS,
    avgTotalLatencyMs: avg,
    minTotalLatencyMs: Math.min(...latencies),
    maxTotalLatencyMs: Math.max(...latencies),
    timestamp: new Date().toISOString(),
  };
  console.log(JSON.stringify(result, null, 2));

  const resultsDir = join(REPO_ROOT, "network-multinode", "results");
  mkdirSync(resultsDir, { recursive: true });
  writeFileSync(join(resultsDir, `bridge-${LABEL}.json`), JSON.stringify(result, null, 2));
  console.log(`Saved -> ${join(resultsDir, `bridge-${LABEL}.json`)}`);
  process.exit(0);
}

main().catch(e => { console.error(e); process.exit(1); });
