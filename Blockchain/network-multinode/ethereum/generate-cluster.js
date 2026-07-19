#!/usr/bin/env node
// Generates a reproducible N-validator Geth Clique PoA cluster: genesis.json,
// per-node keystores/nodekeys/static-nodes.json, docker-compose file, and
// cluster-info.json consumed by bench.js and hardhat.config.js.
//
// Usage: node generate-cluster.js <N> [basePort]
import { ethers } from "ethers";
import { mkdirSync, writeFileSync, existsSync } from "fs";
import { join } from "path";

const N = parseInt(process.argv[2] || "3", 10);
const BASE_HTTP_PORT = parseInt(process.argv[3] || "8545", 10);
const OUT_DIR = join(process.cwd(), `cluster-${N}`);
const SUBNET_PREFIX = "172.28.0";
const NODE_IP_BASE = 11;
const NETWORK_ID = 1337;
const CLIQUE_PERIOD = 2;
const PASSWORD = "dcba-cluster-password";
const GAS_LIMIT = 60_000_000;

function deterministicKey(seed) {
  return ethers.keccak256(ethers.toUtf8Bytes(seed));
}

function enodeIdFromPrivKey(privKeyHex) {
  const sk = new ethers.SigningKey(privKeyHex);
  // uncompressed public key is 0x04 || X(32) || Y(32); enode id = X||Y (64 bytes, no prefix)
  return sk.publicKey.slice(4); // strip "0x04"
}

async function main() {
  if (existsSync(OUT_DIR)) {
    console.log(`${OUT_DIR} already exists — remove it first if you want to regenerate.`);
    process.exit(1);
  }
  mkdirSync(OUT_DIR, { recursive: true });

  const deployerKey = deterministicKey("dcba-deployer");
  const deployerWallet = new ethers.Wallet(deployerKey);

  const nodes = [];
  for (let i = 0; i < N; i++) {
    const signerKey = deterministicKey(`dcba-signer-${i}`);
    const signerWallet = new ethers.Wallet(signerKey);
    const nodeKey = deterministicKey(`dcba-nodekey-${i}`).slice(2); // no 0x for geth nodekey file
    const enodeId = enodeIdFromPrivKey(deterministicKey(`dcba-nodekey-${i}`)); // already 128 hex chars, no 0x
    const ip = `${SUBNET_PREFIX}.${NODE_IP_BASE + i}`;
    nodes.push({
      index: i,
      address: signerWallet.address,
      privateKey: signerKey,
      nodeKeyHex: nodeKey,
      enodeId,
      ip,
      httpPort: BASE_HTTP_PORT + i,
      enode: `enode://${enodeId}@${ip}:30303`,
    });
  }

  // Clique signers must appear sorted ascending by address in extraData
  const sortedAddrs = [...nodes].map(n => n.address).sort((a, b) => a.toLowerCase() < b.toLowerCase() ? -1 : 1);
  const extraData =
    "0x" + "00".repeat(32) +
    sortedAddrs.map(a => a.slice(2).toLowerCase()).join("") +
    "00".repeat(65);

  const alloc = {};
  alloc[deployerWallet.address.slice(2)] = { balance: "0x200000000000000000000000" };
  for (const n of nodes) {
    alloc[n.address.slice(2)] = { balance: "0x200000000000000000000000" };
  }

  const genesis = {
    config: {
      chainId: NETWORK_ID,
      homesteadBlock: 0,
      eip150Block: 0,
      eip155Block: 0,
      eip158Block: 0,
      byzantiumBlock: 0,
      constantinopleBlock: 0,
      petersburgBlock: 0,
      istanbulBlock: 0,
      berlinBlock: 0,
      londonBlock: 0,
      clique: { period: CLIQUE_PERIOD, epoch: 30000 },
    },
    difficulty: "0x1",
    gasLimit: "0x" + GAS_LIMIT.toString(16),
    extraData,
    alloc,
  };

  writeFileSync(join(OUT_DIR, "genesis.json"), JSON.stringify(genesis, null, 2));

  // Per-node datadir seed material: nodekey + keystore + password + static-nodes.json
  const allEnodesByNode = nodes.map(n =>
    nodes.filter(m => m.index !== n.index).map(m => m.enode)
  );

  for (const n of nodes) {
    const dir = join(OUT_DIR, `node${n.index}`);
    mkdirSync(join(dir, "keystore"), { recursive: true });
    writeFileSync(join(dir, "nodekey"), n.nodeKeyHex);
    writeFileSync(join(dir, "password.txt"), PASSWORD);

    // static-nodes.json is deprecated as of geth 1.13 — use config.toml P2P.StaticNodes instead.
    const staticNodesToml = allEnodesByNode[n.index].map(e => `"${e}"`).join(", ");
    const configToml = `[Node.P2P]\nStaticNodes = [${staticNodesToml}]\n`;
    writeFileSync(join(dir, "config.toml"), configToml);

    const wallet = new ethers.Wallet(n.privateKey);
    const keystoreJson = wallet.encryptSync(PASSWORD, { scrypt: { N: 4096 } });
    const ks = JSON.parse(keystoreJson);
    writeFileSync(
      join(dir, "keystore", `UTC--node${n.index}--${n.address.slice(2).toLowerCase()}.json`),
      JSON.stringify(ks)
    );

    const startScript = `#!/bin/sh
set -e
if [ ! -f /data/geth/chaindata/CURRENT ]; then
  geth init --datadir /data /genesis.json
fi
exec geth --datadir /data --networkid ${NETWORK_ID} --config /data/config.toml \\
  --http --http.addr 0.0.0.0 --http.port 8545 \\
  --http.api eth,net,web3,personal,clique,admin,txpool \\
  --http.corsdomain "*" --http.vhosts "*" \\
  --port 30303 --nodekey /data/nodekey --nodiscover --maxpeers ${Math.max(N * 2, 4)} \\
  --unlock ${n.address} --password /data/password.txt --allow-insecure-unlock \\
  --mine --miner.etherbase ${n.address} \\
  --syncmode full --gcmode archive --verbosity 3
`;
    writeFileSync(join(dir, "start.sh"), startScript, { mode: 0o755 });
  }

  // docker-compose.yml
  const services = nodes.map(n => `
  eth-node${n.index}:
    image: ethereum/client-go:v1.13.15
    container_name: dcba-eth-node${n.index}-${N}
    entrypoint: ["/data/start.sh"]
    cap_add:
      - NET_ADMIN
    volumes:
      - ./node${n.index}:/data
      - ./genesis.json:/genesis.json:ro
    ports:
      - "${n.httpPort}:8545"
    networks:
      dcba_eth_net:
        ipv4_address: ${n.ip}
`).join("");

  const compose = `# Auto-generated by generate-cluster.js — do not hand-edit.
name: dcba-eth-cluster-${N}
services:${services}
networks:
  dcba_eth_net:
    name: dcba_eth_net_${N}
    driver: bridge
    ipam:
      config:
        - subnet: ${SUBNET_PREFIX}.0/24
`;
  writeFileSync(join(OUT_DIR, "docker-compose.yml"), compose);

  const clusterInfo = {
    size: N,
    networkId: NETWORK_ID,
    cliquePeriodSeconds: CLIQUE_PERIOD,
    deployer: { address: deployerWallet.address, privateKey: deployerKey },
    rpcUrl: `http://127.0.0.1:${BASE_HTTP_PORT}`,
    nodes: nodes.map(n => ({ index: n.index, address: n.address, httpPort: n.httpPort, ip: n.ip })),
  };
  writeFileSync(join(OUT_DIR, "cluster-info.json"), JSON.stringify(clusterInfo, null, 2));

  console.log(`Generated ${N}-node Clique cluster in ${OUT_DIR}`);
  console.log(`Deployer address: ${deployerWallet.address} (funded in genesis)`);
  console.log(`RPC entrypoint:   http://127.0.0.1:${BASE_HTTP_PORT}`);
}

main().catch(e => { console.error(e); process.exit(1); });
