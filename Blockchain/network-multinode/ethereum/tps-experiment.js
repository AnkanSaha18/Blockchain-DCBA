#!/usr/bin/env node
// ============================================================
//  DCBA TPS Root-Cause Experiment
// ============================================================
//  Answers three questions against a live Clique cluster:
//
//   E1  baseline    reproduce the published 0.24 tx/s figure
//   E2  pollfix     same serial loop, ethers pollingInterval 4000 -> 50
//   E3  openloop    pipelined multi-UAV submission (real saturation TPS)
//   E4  oracle      isolated cost of the SC-7 bridge path
//
//  Usage: node tps-experiment.js <experiment> [N] [options...]
// ============================================================
import { ethers } from "ethers";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..", "..");
const RESULTS_DIR = join(REPO_ROOT, "network-multinode", "results");

const EXPERIMENT = process.argv[2] || "openloop";
const N = parseInt(process.argv[3] || "5", 10);

const clusterInfo = JSON.parse(
  readFileSync(join(__dirname, `cluster-${N}`, "cluster-info.json"))
);

const loadArtifact = (name) =>
  JSON.parse(
    readFileSync(join(REPO_ROOT, "artifacts", "contracts", `${name}.sol`, `${name}.json`))
  );

const pct = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];

const stats = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  return {
    avg: Math.round(arr.reduce((a, b) => a + b, 0) / arr.length),
    p50: pct(s, 50),
    p95: pct(s, 95),
    min: s[0],
    max: s[s.length - 1],
  };
};

function save(name, obj) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const f = join(RESULTS_DIR, `${name}.json`);
  writeFileSync(f, JSON.stringify(obj, null, 2));
  console.log(`\nSaved -> ${f}`);
}

// ── shared deploy + fleet setup ─────────────────────────────

async function deployCore(deployer) {
  const sc1Art = loadArtifact("SC1_IdentityRegistry");
  const sc4Art = loadArtifact("SC4_DCSScoring");
  const sc6Art = loadArtifact("SC6_DeliveryLifecycle");

  const sc1 = await (
    await new ethers.ContractFactory(sc1Art.abi, sc1Art.bytecode, deployer).deploy()
  ).waitForDeployment();
  const sc4 = await (
    await new ethers.ContractFactory(sc4Art.abi, sc4Art.bytecode, deployer).deploy(
      await sc1.getAddress()
    )
  ).waitForDeployment();
  const sc6 = await (
    await new ethers.ContractFactory(sc6Art.abi, sc6Art.bytecode, deployer).deploy(
      await sc1.getAddress(),
      await sc4.getAddress()
    )
  ).waitForDeployment();

  return { sc1, sc4, sc6 };
}

// Send many pre-signed txs from ONE account back-to-back, then wait for all.
async function blastFrom(provider, wallet, buildTx, count, gasPrice, startNonce) {
  const chainId = (await provider.getNetwork()).chainId;
  let nonce =
    startNonce ?? (await provider.getTransactionCount(wallet.address, "pending"));
  const raws = [];
  for (let i = 0; i < count; i++) {
    const req = { ...buildTx(i), nonce: nonce++, gasPrice, chainId, type: 0 };
    raws.push(await wallet.signTransaction(req));
  }
  const hashes = [];
  for (const raw of raws) {
    hashes.push(await provider.send("eth_sendRawTransaction", [raw]));
  }
  return hashes;
}

async function waitForAll(provider, hashes, pollMs = 100) {
  const pending = new Set(hashes);
  const minedAt = new Map();
  while (pending.size > 0) {
    const batch = [...pending];
    const receipts = await Promise.all(
      batch.map((h) =>
        provider.send("eth_getTransactionReceipt", [h]).catch(() => null)
      )
    );
    const now = Date.now();
    receipts.forEach((r, i) => {
      if (r && r.blockNumber) {
        pending.delete(batch[i]);
        minedAt.set(batch[i], {
          at: now,
          block: parseInt(r.blockNumber, 16),
          status: parseInt(r.status, 16),
        });
      }
    });
    if (pending.size > 0) await new Promise((r) => setTimeout(r, pollMs));
  }
  return minedAt;
}

// Fail loudly instead of letting a reverted setup tx poison the benchmark.
async function waitAndAssert(provider, hashes, phase) {
  const mined = await waitForAll(provider, hashes);
  const failed = [...mined.entries()].filter(([, v]) => v.status !== 1);
  if (failed.length) {
    throw new Error(
      `[${phase}] ${failed.length}/${hashes.length} tx reverted. ` +
      `First: ${failed[0][0]} in block ${failed[0][1].block}`
    );
  }
  return mined;
}

// Build a fleet of W UAVs, each with its own IN_FLIGHT delivery.
async function buildFleet(provider, deployer, sc1, sc6, W, gasPrice) {
  console.log(`Building fleet of ${W} UAVs (pipelined setup)...`);
  const uavs = [];
  for (let i = 0; i < W; i++) {
    uavs.push(new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32)), provider));
  }

  let nonce = await provider.getTransactionCount(deployer.address, "pending");

  // 1. fund every UAV
  const fundHashes = await blastFrom(
    provider, deployer,
    (i) => ({ to: uavs[i].address, value: ethers.parseEther("10"), gasLimit: 21000 }),
    W, gasPrice, nonce
  );
  nonce += W;

  // 2. register DS + every UAV in SC1
  const sc1Iface = sc1.interface;
  const sc1Addr = await sc1.getAddress();
  const regHashes = await blastFrom(
    provider, deployer,
    (i) => ({
      to: sc1Addr,
      data: sc1Iface.encodeFunctionData("register", [
        uavs[i].address, "uav", `uav-pubkeyhash-${i}`,
      ]),
      gasLimit: 300000,
    }),
    W, gasPrice, nonce
  );
  nonce += W;

  const dsHash = await blastFrom(
    provider, deployer,
    () => ({
      to: sc1Addr,
      data: sc1Iface.encodeFunctionData("register", [
        deployer.address, "dronestation", "ds-pubkeyhash",
      ]),
      gasLimit: 300000,
    }),
    1, gasPrice, nonce
  );
  nonce += 1;

  await waitAndAssert(provider, fundHashes, "fund");
  await waitAndAssert(provider, regHashes, "register-uavs");
  await waitAndAssert(provider, dsHash, "register-ds");
  console.log("  funded + registered.");

  // 3. one delivery per UAV
  const sc6Iface = sc6.interface;
  const sc6Addr = await sc6.getAddress();
  const baseOrder = Date.now();
  const orderIds = uavs.map((_, i) => baseOrder + i);
  const sla = Math.floor(Date.now() / 1000) + 36000;
  const patient = ethers.Wallet.createRandom().address;

  const createHashes = await blastFrom(
    provider, deployer,
    (i) => ({
      to: sc6Addr,
      data: sc6Iface.encodeFunctionData("createDelivery", [
        orderIds[i], uavs[i].address, patient, sla,
      ]),
      gasLimit: 500000,
    }),
    W, gasPrice, nonce
  );
  await waitAndAssert(provider, createHashes, "createDelivery");
  console.log("  deliveries created.");

  // 4. each UAV sets its own delivery IN_FLIGHT (parallel across accounts)
  const inflight = await Promise.all(
    uavs.map((w, i) =>
      blastFrom(
        provider, w,
        () => ({
          to: sc6Addr,
          data: sc6Iface.encodeFunctionData("setInFlight", [orderIds[i]]),
          gasLimit: 300000,
        }),
        1, gasPrice
      )
    )
  );
  await waitAndAssert(provider, inflight.flat(), "setInFlight");
  console.log("  all deliveries IN_FLIGHT. Fleet ready.\n");

  return { uavs, orderIds };
}

// ── E1 / E2 : serial closed-loop, varying pollingInterval ───

async function serialExperiment(pollingInterval, label, txCount) {
  const provider = new ethers.JsonRpcProvider(clusterInfo.rpcUrl);
  provider.pollingInterval = pollingInterval;
  const deployer = new ethers.Wallet(clusterInfo.deployer.privateKey, provider);

  const { sc1, sc6 } = await deployCore(deployer);
  const gasPrice = (await provider.getFeeData()).gasPrice * 2n;

  const uav = new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32)), provider);
  await (await deployer.sendTransaction({ to: uav.address, value: ethers.parseEther("10") })).wait();
  await (await sc1.register(deployer.address, "dronestation", "ds")).wait();
  await (await sc1.register(uav.address, "uav", "uav")).wait();

  const orderId = Date.now();
  await (await sc6.createDelivery(orderId, uav.address, ethers.Wallet.createRandom().address,
    Math.floor(Date.now() / 1000) + 3600)).wait();
  await (await sc6.connect(uav).setInFlight(orderId)).wait();

  console.log(`[${label}] pollingInterval=${pollingInterval}ms, ${txCount} serial tx...`);
  const sc6Uav = sc6.connect(uav);
  const latencies = [];
  const t0 = Date.now();
  for (let i = 0; i < txCount; i++) {
    const s = Date.now();
    const tx = await sc6Uav.logGPS(orderId, `QmSerial-${orderId}-${i}`);
    await tx.wait();
    latencies.push(Date.now() - s);
    process.stdout.write(`\r  tx ${i + 1}/${txCount} last=${latencies[i]}ms`);
  }
  const wall = (Date.now() - t0) / 1000;
  console.log("");

  const st = stats(latencies);
  const result = {
    experiment: label,
    mode: "serial-closed-loop",
    nodeCount: N,
    pollingIntervalMs: pollingInterval,
    cliquePeriodSeconds: clusterInfo.cliquePeriodSeconds,
    txCount,
    avgLatencyMs: st.avg, p50LatencyMs: st.p50, p95LatencyMs: st.p95,
    minLatencyMs: st.min, maxLatencyMs: st.max,
    throughputTps: Math.round((txCount / wall) * 100) / 100,
    wallClockSeconds: Math.round(wall * 100) / 100,
    reciprocalOfLatency: Math.round((1000 / st.avg) * 100) / 100,
    timestamp: new Date().toISOString(),
  };
  console.log(JSON.stringify(result, null, 2));
  save(`tps-${label}`, result);
}

// ── E3 : open-loop pipelined saturation ─────────────────────

async function openLoop(W, K) {
  const provider = new ethers.JsonRpcProvider(clusterInfo.rpcUrl);
  provider.pollingInterval = 50;
  const deployer = new ethers.Wallet(clusterInfo.deployer.privateKey, provider);

  const { sc1, sc6 } = await deployCore(deployer);
  const gasPrice = (await provider.getFeeData()).gasPrice * 2n;
  const { uavs, orderIds } = await buildFleet(provider, deployer, sc1, sc6, W, gasPrice);

  const sc6Iface = sc6.interface;
  const sc6Addr = await sc6.getAddress();

  // measure real gas so we can set a tight gasLimit (better block packing)
  const gasEst = await provider.estimateGas({
    from: uavs[0].address, to: sc6Addr,
    data: sc6Iface.encodeFunctionData("logGPS", [orderIds[0], "QmProbe000000000000000"]),
  });
  const gasLimit = (gasEst * 12n) / 10n;
  console.log(`logGPS gas estimate=${gasEst}, using gasLimit=${gasLimit}`);

  const total = W * K;
  const chainId = (await provider.getNetwork()).chainId;

  // Pre-sign EVERYTHING before starting the clock.
  console.log(`Pre-signing ${total} tx (${W} UAVs x ${K})...`);
  const signed = [];
  for (let w = 0; w < W; w++) {
    let nonce = await provider.getTransactionCount(uavs[w].address, "pending");
    for (let k = 0; k < K; k++) {
      signed.push(
        await uavs[w].signTransaction({
          to: sc6Addr,
          data: sc6Iface.encodeFunctionData("logGPS", [orderIds[w], `QmOL-${w}-${k}`]),
          nonce: nonce++, gasPrice, gasLimit, chainId, type: 0,
        })
      );
    }
  }
  console.log("Signed. Firing...");

  const blockBefore = await provider.getBlockNumber();
  const t0 = Date.now();

  // Fire all, bounded concurrency so we don't melt the RPC socket pool.
  const CONC = 64;
  const hashes = [];
  for (let i = 0; i < signed.length; i += CONC) {
    const slice = signed.slice(i, i + CONC);
    const hs = await Promise.all(
      slice.map((raw) => provider.send("eth_sendRawTransaction", [raw]))
    );
    hashes.push(...hs);
  }
  const tSubmit = Date.now();
  console.log(`All ${hashes.length} tx submitted in ${tSubmit - t0}ms. Waiting for receipts...`);

  const minedAt = await waitForAll(provider, hashes, 100);
  const t1 = Date.now();

  const wall = (t1 - t0) / 1000;
  const blockAfter = await provider.getBlockNumber();

  // chain-side view: how many tx actually landed per block
  const blocks = [];
  for (let b = blockBefore + 1; b <= blockAfter; b++) {
    const blk = await provider.send("eth_getBlockByNumber", ["0x" + b.toString(16), false]);
    blocks.push({
      number: b,
      txCount: blk.transactions.length,
      gasUsed: parseInt(blk.gasUsed, 16),
      gasLimit: parseInt(blk.gasLimit, 16),
      timestamp: parseInt(blk.timestamp, 16),
    });
  }
  const nonEmpty = blocks.filter((b) => b.txCount > 0);
  const chainSpan =
    nonEmpty.length > 1
      ? nonEmpty[nonEmpty.length - 1].timestamp - nonEmpty[0].timestamp
      : clusterInfo.cliquePeriodSeconds;
  const minedTotal = nonEmpty.reduce((a, b) => a + b.txCount, 0);

  const result = {
    experiment: `openloop-w${W}-k${K}`,
    mode: "open-loop-pipelined",
    nodeCount: N,
    cliquePeriodSeconds: clusterInfo.cliquePeriodSeconds,
    uavWorkers: W,
    txPerWorker: K,
    txCount: total,
    gasPerTx: Number(gasEst),
    submitWindowMs: tSubmit - t0,
    endToEndSeconds: Math.round(wall * 100) / 100,
    throughputTps: Math.round((total / wall) * 100) / 100,
    peakBlockTxCount: Math.max(...blocks.map((b) => b.txCount)),
    avgTxPerNonEmptyBlock: Math.round((minedTotal / Math.max(nonEmpty.length, 1)) * 10) / 10,
    nonEmptyBlocks: nonEmpty.length,
    chainSideTps:
      chainSpan > 0 ? Math.round((minedTotal / chainSpan) * 100) / 100 : null,
    maxBlockGasUsed: Math.max(...blocks.map((b) => b.gasUsed)),
    blockGasLimit: blocks.length ? blocks[0].gasLimit : null,
    blocks,
    timestamp: new Date().toISOString(),
  };

  console.log(
    JSON.stringify({ ...result, blocks: `[${blocks.length} blocks]` }, null, 2)
  );
  save(`tps-openloop-w${W}-k${K}`, result);
}

// ── E4 : isolated Oracle-bridge cost ────────────────────────

async function oracleCost(rounds) {
  const provider = new ethers.JsonRpcProvider(clusterInfo.rpcUrl);
  provider.pollingInterval = 50;
  const deployer = new ethers.Wallet(clusterInfo.deployer.privateKey, provider);

  const sc1Art = loadArtifact("SC1_IdentityRegistry");
  const sc2Art = loadArtifact("SC2_PatientConsent");
  const sc3Art = loadArtifact("SC3_MedicalRecords");
  const sc7Art = loadArtifact("SC7_OracleBridge");

  const sc1 = await (await new ethers.ContractFactory(sc1Art.abi, sc1Art.bytecode, deployer).deploy()).waitForDeployment();
  const sc7 = await (await new ethers.ContractFactory(sc7Art.abi, sc7Art.bytecode, deployer).deploy()).waitForDeployment();
  const sc2 = await (await new ethers.ContractFactory(sc2Art.abi, sc2Art.bytecode, deployer).deploy(await sc1.getAddress())).waitForDeployment();
  const sc3 = await (await new ethers.ContractFactory(sc3Art.abi, sc3Art.bytecode, deployer).deploy(
    await sc1.getAddress(), await sc2.getAddress(), await sc7.getAddress()
  )).waitForDeployment();
  await (await sc7.setSC3Address(await sc3.getAddress())).wait();

  const hp = new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32)), provider);
  const patient = new ethers.Wallet(ethers.hexlify(ethers.randomBytes(32)), provider);
  await (await deployer.sendTransaction({ to: hp.address, value: ethers.parseEther("10") })).wait();
  await (await deployer.sendTransaction({ to: patient.address, value: ethers.parseEther("10") })).wait();
  await (await sc1.register(hp.address, "hp", "hp-pk")).wait();
  await (await sc1.register(patient.address, "patient", "p-pk")).wait();
  await (await sc2.connect(patient).grantAccess(hp.address, 7)).wait();

  console.log(`Measuring isolated Oracle-bridge legs over ${rounds} rounds...\n`);

  const txLat = [];       // addRecord submit -> receipt (consensus-bound)
  const eventLat = [];    // receipt -> bridge catches RecordAdded
  const viewLat = [];     // SC7.checkHash view call (the actual "oracle work")

  for (let i = 0; i < rounds; i++) {
    const rxHash = ethers.keccak256(ethers.toUtf8Bytes(`rx-${Date.now()}-${i}`));

    const caught = new Promise((resolve) => {
      sc3.once("RecordAdded", () => resolve(Date.now()));
    });

    const t0 = Date.now();
    const rc = await (await sc3.connect(hp).addRecord(patient.address, `Qm${i}`, 80, rxHash)).wait();
    const tReceipt = Date.now();
    const tCaught = await caught;

    const tv0 = Date.now();
    const status = await sc7.checkHash(rxHash);
    const tv1 = Date.now();

    txLat.push(tReceipt - t0);
    eventLat.push(tCaught - tReceipt);
    viewLat.push(tv1 - tv0);

    console.log(
      `  round ${i + 1}/${rounds}: addRecord(tx)=${tReceipt - t0}ms  ` +
      `event=${tCaught - tReceipt}ms  checkHash(view)=${tv1 - tv0}ms  status=${status}  ` +
      `gasUsed=${rc.gasUsed}`
    );
  }

  // How fast can the oracle's own work go, standalone?
  const probe = ethers.keccak256(ethers.toUtf8Bytes("probe"));
  const vt0 = Date.now();
  const VIEW_N = 500;
  for (let i = 0; i < VIEW_N; i++) await sc7.checkHash(probe);
  const viewThroughput = VIEW_N / ((Date.now() - vt0) / 1000);

  const result = {
    experiment: "oracle-cost-isolation",
    nodeCount: N,
    rounds,
    addRecordTxLatencyMs: stats(txLat),
    eventPropagationMs: stats(eventLat),
    checkHashViewMs: stats(viewLat),
    checkHashSequentialThroughputPerSec: Math.round(viewThroughput),
    note:
      "registerHash is an internal call inside addRecord's own tx; checkHash is a view. " +
      "The bridge issues ZERO transactions of its own.",
    timestamp: new Date().toISOString(),
  };
  console.log("\n" + JSON.stringify(result, null, 2));
  save("tps-oracle-cost", result);
}

// ── dispatch ────────────────────────────────────────────────

async function main() {
  console.log(`Cluster: ${N} node(s) | RPC: ${clusterInfo.rpcUrl} | clique period=${clusterInfo.cliquePeriodSeconds}s`);
  switch (EXPERIMENT) {
    case "baseline":
      await serialExperiment(4000, "e1-baseline-poll4000", parseInt(process.argv[4] || "15", 10));
      break;
    case "pollfix":
      await serialExperiment(50, "e2-pollfix-poll50", parseInt(process.argv[4] || "15", 10));
      break;
    case "openloop":
      await openLoop(parseInt(process.argv[4] || "20", 10), parseInt(process.argv[5] || "25", 10));
      break;
    case "oracle":
      await oracleCost(parseInt(process.argv[4] || "10", 10));
      break;
    default:
      console.error(`Unknown experiment: ${EXPERIMENT}`);
      process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
