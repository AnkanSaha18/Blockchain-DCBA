# DCBA — Dual-Chain Blockchain Architecture

### Secure, Priority-Aware, UAV-Enabled Pharmaceutical Delivery

> **M.Sc. Research Project** — Department of Computer Science and Engineering
> Bangladesh University of Engineering and Technology (BUET), 2025–2026

A dual-chain blockchain system combining **Ethereum smart contracts** (Patient Data Chain) and **Hyperledger Fabric chaincode** (UAV Operational Chain) to enable secure, privacy-preserving, and auditable drone delivery of pharmaceutical supplies.

---

## Table of Contents

1. [Project Overview](#1-project-overview)
2. [Why Two Blockchains?](#2-why-two-blockchains)
3. [System Architecture](#3-system-architecture)
4. [Principal Actors](#4-principal-actors)
5. [PDC — Patient Data Chain (SC-1, SC-2, SC-3)](#5-pdc--patient-data-chain)
6. [UOC — UAV Operational Chain (SC-4, SC-5, SC-6)](#6-uoc--uav-operational-chain)
7. [SC-7 — Cross-Chain Oracle Bridge](#7-sc-7--cross-chain-oracle-bridge)
8. [Core Algorithms](#8-core-algorithms)
9. [Hyperledger Fabric Chaincode (Go)](#9-hyperledger-fabric-chaincode-go)
10. [End-to-End System Flow](#10-end-to-end-system-flow)
11. [UAV Fleet Simulation](#11-uav-fleet-simulation)
12. [Directory Structure](#12-directory-structure)
13. [Prerequisites](#13-prerequisites)
14. [Quick Start — Automated](#14-quick-start--automated)
15. [Manual Setup — Ethereum PDC](#15-manual-setup--ethereum-pdc)
16. [Manual Setup — Hyperledger Fabric UOC](#16-manual-setup--hyperledger-fabric-uoc)
17. [Oracle Bridge](#17-oracle-bridge)
18. [Benchmarks — Hyperledger Caliper](#18-benchmarks--hyperledger-caliper)
19. [Smart Contract Reference](#19-smart-contract-reference)
20. [Chaincode Reference (Fabric CLI)](#20-chaincode-reference-fabric-cli)
21. [Security Design](#21-security-design)
22. [Gas Costs](#22-gas-costs)
23. [Performance Results](#23-performance-results)
24. [Known Issues and Bug Fixes](#24-known-issues-and-bug-fixes)
25. [Multi-Node / Distributed Deployment](#25-multi-node--distributed-deployment)
26. [TPS Root-Cause Analysis and Optimisation](#26-tps-root-cause-analysis-and-optimisation)
27. [Saturation Sweep, Composite-Key Fix, and Oracle Quorum](#27-saturation-sweep-composite-key-fix-and-oracle-quorum)

---

## 1. Project Overview

DCBA solves two simultaneous real-world problems in pharmaceutical delivery:

- **Counterfeit drugs** — WHO reports ~10% of medicines in low-income countries are falsified, causing ~1 million deaths per year.
- **Last-mile delivery failure** — In Bangladesh, traffic congestion in Dhaka (44,000 persons/km²) makes ground delivery of life-critical medications (insulin, epinephrine, cardiac drugs) dangerously slow.

**The solution:** A blockchain-governed UAV delivery system with six original contributions absent from prior literature:

| #  | Contribution                  | Description                                                                                 |
| -- | ----------------------------- | ------------------------------------------------------------------------------------------- |
| C1 | Dual-chain architecture       | PDC for patient privacy + UOC for UAV operations, connected by SC-7 oracle                  |
| C2 | Hardware-bound UAV identity   | `h = H(mac ‖ τs ‖ seed)` ties DID to physical MAC address — clone-resistant           |
| C3 | Two-phase DCS algorithm       | Bloom filter pre-screening + SC-1 identity check; selects from 100 UAVs in**8.37 ms** |
| C4 | Sanitizable signature records | TA root signature preserved during HP amendments to medical records                         |
| C5 | PARS with on-chain SLA        | Four clinical urgency tiers with blockchain-enforced delivery deadlines                     |
| C6 | Patient-sovereign encryption  | Records encrypted with patient's public key — physician cannot read stored data            |

---

## 2. Why Two Blockchains?

| Concern                      | Ethereum PDC                      | Hyperledger Fabric UOC                          |
| ---------------------------- | --------------------------------- | ----------------------------------------------- |
| **Privacy**            | Patient consent gates all access  | Permissioned — only registered orgs            |
| **Data type**          | Business logic, identity, consent | High-frequency operational data (GPS ~1 tx/sec) |
| **Transaction volume** | Low (records, orders)             | High (GPS logs, status updates, scoring)        |
| **Finality**           | PoA (fast, known validators)      | Immediate (Raft/BFT consensus)                  |
| **Throughput**         | 100–300 TPS                      | 3,000–10,000 TPS                               |
| **Gas cost**           | Nominal in PoA                    | None (permissioned)                             |

Ethereum handles **trustless, privacy-sensitive business logic**. Hyperledger Fabric handles **high-throughput operational tracking** — GPS logging at 118,582 gas/call on Ethereum makes the split essential.

---

## 3. System Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                          DCBA Dual-Chain Architecture                       │
│                                                                             │
│  ┌────────────────────────────┐   SC-7 Oracle   ┌───────────────────────┐   │
│  │  PDC — Patient Data Chain  │◄───────────────►│  UOC — UAV Ops Chain  │   │
│  │  (Ethereum / Hardhat PoA)  │  rxHash relay   │  (Hyperledger Fabric) │   │
│  │                            │                 │                       │   │
│  │  SC-1  Identity Registry   │                 │  DCSContract   (Go)   │   │
│  │  SC-2  Patient Consent     │                 │  LifecycleContract(Go)│   │
│  │  SC-3  Medical Records     │                 │  OrdersContract  (Go) │   │
│  │  SC-7  Oracle Bridge ──────┼──── relay ─────►│  channel: dcbachannel │   │
│  │        PENDING→VALID→USED  │                 │  chaincode: dcba-uoc  │   │
│  └────────────────────────────┘                 └───────────────────────┘   │
│                                                                             │
│  Off-chain storage : IPFS (encrypted medical data + GPS coordinates)        │
│  Off-chain relay   : oracle/bridge.js — 16 ms local / ~5.4 s cross-host     │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Contract-to-Chain Assignment

| Contract                   | Chain                             | Purpose                                              |
| -------------------------- | --------------------------------- | ---------------------------------------------------- |
| SC-1 — Identity Registry  | **Both** (PDC + UOC)        | Root-of-trust; every contract calls `isActive()`   |
| SC-2 — Patient Consent    | **PDC**                     | Patient data sovereignty                             |
| SC-3 — Medical Records    | **PDC**                     | Sensitive health data governed by patient consent    |
| SC-4 — DCS Scoring        | **UOC**                     | High-frequency UAV competition rounds + Bloom filter |
| SC-5 — Delivery Orders    | **UOC**                     | PARS priority queue + SLA enforcement                |
| SC-6 — Delivery Lifecycle | **UOC**                     | Real-time GPS logging + delivery state machine       |
| SC-7 — Oracle Bridge      | **Shared** (PDC→UOC relay) | Cross-chain prescription verification                |

> **Development note:** All 7 Solidity contracts are deployed on a single Hardhat network for local development. In production, SC-4/SC-5/SC-6 run on Hyperledger Fabric. The Go chaincode (`DCSContract`, `LifecycleContract`, `OrdersContract`) is the production UOC implementation.

---

## 4. Principal Actors

Eight actors govern the system. Seven are application-layer participants registered in SC-1; one operates at the consensus layer.

| # | Actor                    | Role                                                | SC-1 Role String           |
| - | ------------------------ | --------------------------------------------------- | -------------------------- |
| 1 | Trusted Authority (TA)   | Deploys all contracts; registers/revokes all actors | *(deployer — implicit)* |
| 2 | Healthcare Provider (HP) | Writes medical records; submits delivery orders     | `"hp"`                   |
| 3 | Patient                  | Grants/revokes HP consent; confirms delivery        | `"patient"`              |
| 4 | Drug Warehouse (DW)      | Confirms drug stock; hands package to UAV           | `"warehouse"`            |
| 5 | Drone Station (DS)       | Runs DCS rounds; assigns UAVs; monitors GPS         | `"dronestation"`         |
| 6 | UAV                      | Competes via DCS scoring; delivers; logs GPS        | `"uav"`                  |
| 7 | Regulatory Auditor (RA)  | Read-only audit trail; DGDA compliance reports      | `"auditor"`              |
| 8 | Miner/Validator          | PoA consensus (PDC); Raft endorsement (UOC)         | *(infrastructure only)*  |

---

## 5. PDC — Patient Data Chain

Three contracts on **Ethereum PoA** handle identity, consent, and medical records.

### SC-1 — Identity Registry (`SC1_IdentityRegistry.sol`)

Root-of-trust for the entire system. Every other contract calls `isActive()` before any state change.

- TA calls `register(address, role, publicKeyHash)` to onboard actors
- `isActive(address)` and `getRole(address)` called by SC-2 through SC-6
- `revoke(address, reason)` immediately blocks a compromised actor across **all** contracts
- `transferTA(newTA)` for TA key rotation

> SC-1 is deployed identically on both chains — UOC contracts also need identity verification.

### SC-2 — Patient Consent (`SC2_PatientConsent.sol`)

Patient-controlled, time-limited access tokens for medical data. Implements GDPR-style "right to access" at the smart-contract level.

- Patient calls `grantAccess(hpAddress, durationDays)` — `durationDays = 0` means indefinite
- SC-3 calls `hasAccess(hp, patient)` atomically before every record write
- Patient can `revokeAccess(hpAddress)` at any time — instant effect

### SC-3 — Medical Records (`SC3_MedicalRecords.sol`)

Stores medical record metadata on-chain. Actual data lives on IPFS encrypted with the patient's public key.

**Triple validation gate in `addRecord()`:**

1. HP is registered and active in SC-1
2. HP has patient's valid, non-expired consent in SC-2
3. PARS score is 0–100 and `rxHash` is non-empty

After storing, SC-3 **automatically** calls `SC7.registerHash(rxHash)` in the same transaction — the prescription hash becomes VALID in the oracle atomically.

---

## 6. UOC — UAV Operational Chain

Three contracts handle UAV selection, order management, and live delivery tracking. In development they run as Solidity on Hardhat; in production they run as Go chaincode on Hyperledger Fabric.

### SC-4 — DCS Scoring (`SC4_DCSScoring.sol`) — with Bloom Filter

Implements the complete **two-phase Drone Capability Score** selection protocol.

#### DCS Formula

```
score = (speed×30 + payload×25 + battery×20 + cpu×15 + ram×10) / 100
```

All inputs 0–100. Weights sum to 100. Output normalised in [0, 100].

#### Phase 1 — Bloom Filter (O(1) pre-screen)

On-chain Bloom filter for fast pre-screening before the more expensive identity check.

**Parameters (Section 6.4 of research proposal):**

| Parameter                | Value                       |
| ------------------------ | --------------------------- |
| Fleet size (n)           | 100 UAVs                    |
| False positive rate (ε) | 0.01 (1%)                   |
| Hash functions (k)       | 7 (`k = ⌈−log₂(ε)⌉`) |
| Bit array size (m)       | 1,024 bits (128 bytes)      |

```
Phase 1 — Bloom Filter (O(1)):
  UAV address NOT in filter → definitely unregistered → reject immediately
  UAV address IN filter     → probably registered    → proceed to Phase 2

Phase 2 — SC-1 Identity Check (definitive):
  Catches the ~1% Bloom false positive
  sc1.isActive(msg.sender) must return true
```

**Bloom filter management:**

- `addUAVToBloom(uavAddress)` — call after registering a new UAV in SC-1
- `rebuildBloomFilter(activeUAVs[])` — full rebuild required after any revocation (Bloom filters do not support deletion)
- `bloomCheck(uavAddress)` — read-only query

#### Reputation System

| Event                                                    | Delta |
| -------------------------------------------------------- | ----- |
| On-time delivery (called by SC-6 on `confirmDelivery`) | +5    |
| Late delivery (called by SC-6 on `confirmDelivery`)    | −5   |
| Route deviation (called by SC-6 on `flagDeviation`)    | −10  |

### SC-5 — Delivery Orders (`SC5_DeliveryOrders.sol`) — with PARS Priority Queue

Order management contract implementing the full **Priority-Aware Routing System**.

#### PARS Tiers

| Tier     | PARS Score | SLA    | UAV Requirement    | Clinical Examples                       |
| -------- | ---------- | ------ | ------------------ | --------------------------------------- |
| CRITICAL | 90–100    | 3 min  | Premium mandatory  | Insulin, epinephrine, cardiac meds      |
| HIGH     | 70–89     | 10 min | Premium preferred  | Antibiotics for sepsis, anti-coagulants |
| MODERATE | 40–69     | 30 min | Normal sufficient  | Routine medications, maintenance drugs  |
| LOW      | 0–39      | 2 hr   | Normal best-effort | OTC, elective, non-urgent refills       |

#### Priority Queue

Orders are dispatched in order of clinical urgency — not first-come-first-served.

```
getHighestPriorityOrder()   → most urgent PENDING order
                               tie-breaking: earlier submission wins (FIFO within tier)

getPendingOrdersSorted()    → all PENDING orders sorted by parsScore DESC

getPendingCountByTier()     → {critical, high, moderate, low} counts
                               used by RA for PARS inflation detection

getOverduePendingOrders()   → orders that have already exceeded their SLA deadline
```

`submitOrder()` calls `SC7.verifyHash(rxHash)` in the same transaction — prescription is marked USED atomically, preventing replay attacks.

### SC-6 — Delivery Lifecycle (`SC6_DeliveryLifecycle.sol`)

Real-time delivery tracking from warehouse pickup to patient doorstep.

**State machine:** `DISPATCHED → IN_FLIGHT → DELIVERED` (or `DEVIATED` on anomaly)

| Function                      | Caller  | Effect                                                      |
| ----------------------------- | ------- | ----------------------------------------------------------- |
| `createDelivery()`          | DS      | Initialises delivery record                                 |
| `setInFlight()`             | UAV     | `DISPATCHED → IN_FLIGHT`                                 |
| `logGPS(orderId, ipfsHash)` | UAV     | Appends GPS log entry (~1 per second)                       |
| `flagDeviation()`           | DS      | `→ DEVIATED`; UAV reputation −10                        |
| `confirmDelivery()`         | Patient | `→ DELIVERED`; UAV reputation +5 (on-time) or −5 (late) |
| `getGPSLog()`               | Anyone  | Returns full GPS trail for audit                            |

> **Solidity SC-6 and the Fabric `LifecycleContract` have diverged.** The
> composite-key fix of §27 was applied to the Fabric UOC only — that is the side
> carrying 1 Hz GPS telemetry and the side that is benchmarked. Solidity SC-6
> keeps `logGPS(orderId, ipfsHash)` and its in-record array, so `test/SC6.test.js`
> is unchanged. Mirroring the change into SC-6 is optional future work; it would
> also reduce the ~85 k gas per `logGPS` noted in §22.

---

## 7. SC-7 — Cross-Chain Oracle Bridge

The only communication point between PDC and UOC. Enforces the strict **one-prescription → one-delivery** mapping to prevent prescription fraud.

**Hash lifecycle:**

```
PENDING  →  VALID  →  USED
(initial)   (SC-3 addRecord)   (SC-5 submitOrder)
```

| Function                     | Caller             | Description                                   |
| ---------------------------- | ------------------ | --------------------------------------------- |
| `setSC3Address(sc3)`       | TA only            | Authorise SC-3 as the only hash registrar     |
| `registerHash(rxHash, hp)` | SC-3 only          | Marks hash VALID                              |
| `verifyHash(rxHash)`       | SC-5               | Marks hash USED — one-time, cannot be reused |
| `checkHash(rxHash)`        | Anyone (read-only) | Returns 0=PENDING, 1=VALID, 2=USED            |

> `setSC3Address()` **must** be called by TA immediately after SC-3 deployment, or all `addRecord()` calls will fail. This is handled automatically by `deploy.js`.

---

## 8. Core Algorithms

### Two-Phase DCS Protocol

```
UAV off-chain:
  cs = computeScore(speed, payload, battery, cpu, ram)
  ε  = Enc(cs, keypub_DS)         ← asymmetric encryption
  σ  = Sign(ε, keypri_UAV)        ← digital signature
  SC4.submitScore(roundId, cs)    ← on-chain submission

On-chain SC-4:
  Phase 1: bloomCheck(msg.sender) → false? → reject O(1)
  Phase 2: sc1.isActive(msg.sender) → false? → reject
  Accept  → record score
  closeRound() → argmax → winner (υ_premium)
```

### Hardware-Bound UAV Identity

```
h° = H(mac ‖ τs ‖ seed)
```

- `mac` — hardware MAC address (NIC, non-changeable)
- `τs` — manufacture timestamp (factory-recorded)
- `seed` — TA-issued secret (never stored in UAV firmware)

Extracting the private key and installing it on a different device fails because the MAC address differs → `h°` differs → DID does not match SC-1 registration.

---

## 9. Hyperledger Fabric Chaincode (Go)

Go chaincode deployed to `dcbachannel` as `dcba-uoc v2.0`. Three contracts are registered in `main.go`.

### DCSContract (`dcs_scoring.go`)

Mirrors SC-4. Manages DCS scoring rounds, Bloom filter, and UAV reputation on Fabric.

| Function                               | Type  | Description                                         |
| -------------------------------------- | ----- | --------------------------------------------------- |
| `OpenRound(roundID, orderID)`        | Write | Creates scoring round on ledger                     |
| `SubmitScore(roundID, uavID, score)` | Write | Phase 1 Bloom + Phase 2 active check; records score |
| `CloseRound(roundID)`                | Write | Selects highest-scoring UAV as winner               |
| `GetWinner(roundID)`                 | Read  | Returns winner address and score                    |
| `AddUAVToBloom(uavID)`               | Write | Adds UAV to on-chain Bloom filter                   |
| `RebuildBloomFilter(activeUAVsJSON)` | Write | Full rebuild after any revocation                   |
| `BloomCheck(uavID)`                  | Read  | Returns true/false                                  |
| `UpdateReputation(uavID, delta)`     | Write | Adds/subtracts from UAV reputation score            |
| `GetReputation(uavID)`               | Read  | Returns current reputation                          |
| `GetSubmissions(roundID)`            | Read  | All submissions for a round — **new in v3.0**       |
| `GetRoundStats(roundID)`             | Read  | Returns accepted/rejectedBloom/rejectedSig counts   |

**Ledger keys:** `ROUND_{roundID}`, `REP_{uavID}`, `BLOOM_FILTER`, and one
`SUB~{roundID}~{uavID}` per submission.

> **v2.1 → v3.0 change.** `SubmitScore`'s signature is unchanged, but it now
> writes each submission to its own composite key instead of appending to
> `round.Submissions` under `ROUND_{roundID}`. The old layout serialised every
> UAV competing in a round at one submission per block — the exact case DCS
> exists for. `CloseRound` takes the arg max over a range query; Algorithm 1 is
> unaffected. See [Bug 8](#bug-8--critical-loggps-and-submitscore-were-mvcc-hotspots).

### LifecycleContract (`delivery_lifecycle.go`)

Mirrors SC-6. Tracks real-time delivery status and GPS logs on Fabric.

| Function                                                 | Type  | Description                                          |
| -------------------------------------------------------- | ----- | ---------------------------------------------------- |
| `CreateDelivery(orderID, uavID, patient, slaDeadline)` | Write | Initialises delivery record                          |
| `SetInFlight(orderID)`                                 | Write | `DISPATCHED → IN_FLIGHT`                          |
| `LogGPS(orderID, seq, ipfsHash)`                       | Write | Writes one GPS point to its own composite key — **v3.0, signature changed** |
| `GetGPSLog(orderID)`                                   | Read  | Rebuilds the GPS trail by range query — **new in v3.0** |
| `GetGPSCount(orderID)`                                 | Read  | GPS point count, derived on read — **new in v3.0**   |
| `FlagDeviation(orderID, reason)`                       | Write | Marks `DEVIATED`                                   |
| `ConfirmDelivery(orderID)`                             | Write | Marks `DELIVERED`; evaluates SLA compliance        |
| `GetDelivery(orderID)`                                 | Read  | Returns the delivery record (GPS trail now via `GetGPSLog`) |

**Ledger keys:** `DEL_{orderID}`, and one `GPS~{orderID}~{seq}` per GPS point.

> **v2.1 → v3.0 change.** `LogGPS` previously took `(orderID, ipfsHash)` and
> appended to a `GPSLogs[]` array inside `DEL_{orderID}`, making every GPS point
> for an order a write to the same key — an MVCC hotspot capped at ~1 write per
> block. Each point now gets its own composite key. `GPSUpdateCount` is no
> longer maintained as stored state; use `GetGPSCount`. See
> [Bug 8](#bug-8--critical-loggps-and-submitscore-were-mvcc-hotspots).

**Delivery state flow:**

```
DISPATCHED → IN_FLIGHT → DELIVERED
                       ↘ DEVIATED
```

### OrdersContract (`delivery_orders.go`)

Mirrors SC-5. Implements PARS priority queue on Fabric.

| Function                                                                          | Type  | Description                                     |
| --------------------------------------------------------------------------------- | ----- | ----------------------------------------------- |
| `SubmitOrder(orderID, hp, patient, rxHash, parsScore, drugList, warehouse, ds)` | Write | Creates delivery order                          |
| `GetHighestPriorityOrder(orderIDsJSON)`                                         | Read  | Returns most urgent PENDING order               |
| `GetPendingOrdersSorted(orderIDsJSON)`                                          | Read  | Returns PENDING orders sorted by parsScore DESC |
| `GetPendingCountByTier(orderIDsJSON)`                                           | Read  | Returns counts per PARS tier                    |
| `UpdateOrderStatus(orderID, newStatus)`                                         | Write | DS/UAV advances order state                     |
| `GetOrder(orderID)`                                                             | Read  | Returns full order details                      |

**Ledger keys:** `FABRIC_ORDER_{orderID}`

---

## 10. End-to-End System Flow

```
STEP 1 — Registration (one-time)
  TA → SC1.register(patient,      "patient")
  TA → SC1.register(hp,           "hp")
  TA → SC1.register(warehouse,    "warehouse")
  TA → SC1.register(droneStation, "dronestation")
  TA → SC1.register(uav1,         "uav")
  TA → SC4.addUAVToBloom(uav1)           ← add to Bloom filter

STEP 2 — Patient Consent
  patient → SC2.grantAccess(hp, 7)       ← 7-day consent token

STEP 3 — Medical Record
  hp → SC3.addRecord(patient, ipfsHash, parsScore=95, rxHash)
            └→ SC7.registerHash(rxHash)  ← PENDING → VALID (same tx)

STEP 4 — Oracle Relay (16 ms local)
  bridge.js catches RecordAdded event → verifies SC7 hash status

STEP 5 — Delivery Order (CRITICAL tier — SLA = 3 min)
  hp → SC5.submitOrder(patient, rxHash, 95, "Insulin", warehouse, ds)
            └→ SC7.verifyHash(rxHash)    ← VALID → USED (replay prevention)

STEP 6 — Stock Confirmation
  warehouse → SC5.confirmStock(orderId)  ← PENDING → CONFIRMED

STEP 7 — DCS Round (Priority Queue dispatches CRITICAL first)
  ds  → SC4.openRound(orderId)             / DCSContract.OpenRound()
  uav1 → SC4.submitScore(roundId, 82)     ← Phase 1: Bloom ✓, Phase 2: SC1 ✓
  ds  → SC4.closeRound(roundId)           ← winner = uav1 (score 82)

STEP 8 — Assignment and Dispatch
  ds  → SC5.assignUAV(orderId, uav1)     ← CONFIRMED → DISPATCHED
  ds  → SC6.createDelivery(orderId, uav1, patient, slaDeadline)
                                          / LifecycleContract.CreateDelivery()

STEP 9 — Flight
  uav1 → SC6.setInFlight(orderId)        ← DISPATCHED → IN_FLIGHT
  uav1 → SC6.logGPS(orderId, "QmGPS1")  ← every ~1 second
  uav1 → SC6.logGPS(orderId, "QmGPS2")
  ...

STEP 10 — Delivery Confirmation
  patient → SC6.confirmDelivery(orderId)
                  └→ withinSLA = (now ≤ slaDeadline) → true
                  └→ SC4.updateReputation(uav1, +5)   ← on-time bonus

DEVIATION PATH (instead of Step 10):
  ds → SC6.flagDeviation(orderId, "off-route")
             └→ SC4.updateReputation(uav1, -10)       ← deviation penalty
             └→ status = DEVIATED → new DCS round triggered
```

---

## 11. UAV Fleet Simulation

### `simulation/fleet_sim.py` — DCS Scalability Benchmark

Simulates concurrent DCS score computation using Python threads, mirroring the `SC4.computeScore()` weighted formula across 10–100 UAV fleet sizes.

```bash
cd ~/dcba/Blockchain
python3 simulation/fleet_sim.py
```

**Measured results:**

| Fleet Size | Round Time        | ≤ 140 ms target?         |
| ---------- | ----------------- | ------------------------- |
| 10 UAVs    | 0.89 ms           | ✓                        |
| 25 UAVs    | 3.71 ms           | ✓                        |
| 50 UAVs    | 4.32 ms           | ✓                        |
| 75 UAVs    | 7.88 ms           | ✓                        |
| 100 UAVs   | **8.37 ms** | ✓ — 16.7× below target |

Results are saved to `simulation/scalability_results.json`.

### `simulation/uav_agent.py` — Individual UAV Agent

Simulates one UAV computing its DCS score and generating GPS coordinate hashes, with optional Web3 connection to submit on-chain.

```bash
python3 simulation/uav_agent.py --uav-id uav-001 --round-id round-sim-001
```

---

## 12. Directory Structure

```
~/dcba/
│
├── README.md                           ← This file
├── README_(old).md                     ← Previous version (archived)
├── report.html                         ← Caliper benchmark HTML report
│
├── Blockchain/                         ← Primary working directory
│   │
│   ├── contracts/                      ← Ethereum Solidity smart contracts (PDC)
│   │   ├── SC1_IdentityRegistry.sol    ← DID registry — deployed on both chains
│   │   ├── SC2_PatientConsent.sol      ← Patient consent tokens
│   │   ├── SC3_MedicalRecords.sol      ← MBLOCK store + auto SC-7 registration
│   │   ├── SC4_DCSScoring.sol          ← DCS scoring + Bloom filter (v2)
│   │   ├── SC5_DeliveryOrders.sol      ← PARS priority queue (v2)
│   │   ├── SC6_DeliveryLifecycle.sol   ← GPS trail + delivery state machine
│   │   ├── SC7_OracleBridge.sol        ← rxHash PENDING→VALID→USED
│   │   └── SC7Q_OracleQuorum.sol       ← §27 — M-of-N oracle attestation quorum
│   │
│   ├── chaincode/
│   │   └── dcba-uoc/                   ← Hyperledger Fabric Go chaincode (UOC)
│   │       ├── main.go                 ← Registers all three chaincode contracts
│   │       ├── dcs_scoring.go          ← DCS rounds + Bloom filter (mirrors SC-4)
│   │       ├── delivery_lifecycle.go   ← GPS tracking + state machine (mirrors SC-6)
│   │       ├── delivery_orders.go      ← PARS priority queue (mirrors SC-5) — v2
│   │       ├── go.mod                  ← go 1.21 (major.minor only — Fabric requirement)
│   │       └── vendor/                 ← Vendored Go dependencies
│   │
│   ├── scripts/
│   │   ├── deploy.js                   ← Deploys all 7 contracts in correct order
│   │   ├── setup-oracle-quorum.js      ← §27 — deploys SC7Q, funds/registers N replicas,
│   │   │                                  registers bench HP+patient, grants SC-2 consent
│   │   └── test_flow.js                ← Full end-to-end workflow test
│   │
│   ├── test/                           ← Hardhat test suite (112 tests, 9 files)
│   │   ├── SC1.test.js                 ← Identity registry (7 tests)
│   │   ├── SC2.test.js                 ← Patient consent (12 tests)
│   │   ├── SC3.test.js                 ← Medical records (8 tests)
│   │   ├── SC4.test.js                 ← DCS scoring + Bloom filter (23 tests)
│   │   ├── SC5.test.js                 ← Delivery orders + PARS queue (22 tests)
│   │   ├── SC6.test.js                 ← Delivery lifecycle (10 tests)
│   │   ├── SC7.test.js                 ← Oracle bridge (8 tests)
│   │   ├── Gas.test.js                 ← Gas cost measurements (12 tests)
│   │   └── Security.test.js            ← Attack scenario tests (10 tests)
│   │
│   ├── oracle/
│   │   ├── bridge.js                   ← Off-chain oracle relay (event listener) — SPOF
│   │   ├── bridge-distributed.js       ← §27 — replica process (as delivered; see §27.6)
│   │   ├── bridge-distributed-fixed.js ← §27 — replica with nonce + gasLimit fixes (USE THIS)
│   │   ├── bench-oracle.js             ← §27 — Q1/Q2/Q3 feasibility harness
│   │   ├── run-experiment-b.sh         ← §27 — end-to-end oracle run incl. both failover steps
│   │   ├── run-experiment-b-fixed.sh   ← §27 — same, against the corrected replica
│   │   └── metrics/                    ← per-replica attestation JSONL (generated)
│   │
│   ├── simulation/
│   │   ├── fleet_sim.py                ← DCS scalability: 10–100 UAV fleet
│   │   ├── uav_agent.py                ← Individual UAV agent
│   │   └── scalability_results.json    ← Measured results (all < 9 ms)
│   │
│   ├── benchmark/                      ← Hyperledger Caliper benchmark
│   │   ├── network.yaml                ← Fabric network config — GENERATED, do not edit
│   │   ├── gen-network-yaml.sh         ← §27 — regenerates network.yaml against current crypto
│   │   ├── benchmark.yaml              ← original 3-round config (rate-limited — historical only)
│   │   ├── benchmark-scale.yaml        ← §27 — saturation sweep, chaincode ccv ≤ 2.1
│   │   ├── benchmark-scale-v3.yaml     ← §27 — saturation sweep, chaincode ccv 3.0
│   │   ├── benchmark-dcs.yaml          ← §27 — DCS spread across many round keys
│   │   ├── benchmark-dcs-hotround.yaml ← §27 — CONTENDED DCS: 96 UAVs, one round
│   │   ├── benchmark-wan.yaml          ← §27 — 100 TPS under injected WAN delay
│   │   ├── run-wan-sweep.sh            ← §27 — drives the 0/50/100/150 ms sweep
│   │   └── workload/
│   │       ├── dcs_submit.js           ← DCS scoring workload (3 invokes per tx)
│   │       ├── gps_log.js              ← GPS logging workload (3 invokes per tx)
│   │       ├── dcs_submit_single.js    ← §27 — 1 SubmitScore per Caliper tx
│   │       ├── dcs_submit_hotround.js  ← §27 — contended-round DCS workload
│   │       ├── gps_log_single.js       ← §27 — 1 LogGPS per tx, ccv ≤ 2.1 (2-arg)
│   │       └── gps_log_single_seq.js   ← §27 — 1 LogGPS per tx, ccv 3.0 (3-arg, seq)
│   │
│   ├── network-multinode/              ← §25 — real multi-node / WAN experiments
│   │   ├── ethereum/
│   │   │   ├── generate-cluster.js     ← builds an N-validator Geth Clique PoA cluster
│   │   │   ├── start-cluster.sh        ← <N> [basePort]
│   │   │   ├── stop-cluster.sh         ← <N> [--clean]
│   │   │   ├── apply-latency.sh        ← <N> <delay_ms> — tc-netem WAN emulation
│   │   │   ├── bench.js                ← <N> <txCount> <label> <latencyMs> — SC6.logGPS bench
│   │   │   └── bridge-latency.js       ← <N> <rounds> <label> <latencyMs> — SC3→SC7 relay
│   │   ├── fabric/
│   │   │   ├── patch-net-admin.py      ← one-time: grants NET_ADMIN for tc-netem in containers
│   │   │   ├── apply-latency.sh        ← <delay_ms>
│   │   │   ├── run-caliper.sh          ← <label> <nodeCount> <latencyMs>
│   │   │   ├── parse-caliper-output.js
│   │   │   └── README.md               ← exact commands for 3-node and 6-node BFT topologies
│   │   ├── results/                    ← every run's parsed JSON + raw log + PNG figures
│   │   ├── generate-report.py          ← aggregates results/*.json → RESULTS.md + figures + latex-tables.tex
│   │   ├── parse-committed-tps.js      ← §27 — committed (not sent) TPS from a Caliper log
│   │   ├── TPS_ROOT_CAUSE.md           ← §26 write-up
│   │   └── RESULTS.md                  ← generated multi-node experiment results (§25)
│   │
│   ├── Reports/                        ← Research documents
│   │   └── dcba_paper/                 ← M.Sc. thesis paper (main.tex/main.pdf, incl. §25 results)
│   ├── artifacts/                      ← Hardhat compilation artifacts (generated)
│   ├── hardhat.config.js               ← Solidity 0.8.20 + ESM config
│   ├── package.json                    ← "type": "module" required
│   ├── deployed-addresses.json         ← Contract addresses (written by deploy.js)
│   └── gas-report.txt                  ← Gas cost report (generated by tests)
│
├── Paper/                               ← Conference paper drafts (BCCA 2026 submission), v4–v7
│
├── New_Approach/                        ← §27 — saturation / composite-key / oracle-quorum study
│   ├── EXPERIMENT_REPORT.md             ← full report: method, measurements, caveats, paper edits
│   ├── README.md                        ← file inventory + reproduction commands
│   ├── results/                         ← 18 raw Caliper + oracle logs backing every §27 number
│   ├── instructions.txt, dcbapatchv2.zip← the inputs, as supplied
│   └── extracted/dcba-patch/            ← unpacked patch (STEP-BY-STEP.md + sources)
│
└── network/                            ← Project automation scripts
    ├── start_project.sh                ← Full project startup (11 automated steps)
    ├── stop_project.sh                 ← Graceful shutdown (+  --clean option)
    ├── status.sh                       ← Live status check for all services
    ├── run_test.sh                     ← Fabric chaincode integration test only
    └── logs/                           ← Runtime logs (created automatically)
        ├── fabric_network.log
        ├── chaincode_deploy.log
        ├── hardhat_node.log
        ├── hardhat_tests.log
        ├── oracle_bridge.log
        └── integration_test.log
```

---

## 13. Prerequisites

### Ethereum PDC

- **Node.js ≥ 20 LTS** — `node --version`
- **npm ≥ 10** — `npm --version`
- **Hardhat** — installed via `npm install` inside `Blockchain/`

### Hyperledger Fabric UOC

- **Go 1.21** — `go version`
  > `go.mod` must declare `go 1.21` (major.minor only). Fabric's Docker builder rejects patch versions like `go 1.21.13`. The `start_project.sh` script auto-corrects this.
  >
- **Docker ≥ 25 + Docker Compose v2** — `docker --version`
- **Hyperledger Fabric 2.5 binaries** — installed at `~/fabric/fabric-samples/`
- **`jq`** and **`curl`**

> **Docker 25+ fix required.** Docker 23+ enables the containerd snapshotter by default, which breaks Fabric v2.5's legacy chaincode builder (`write unix @->/run/docker.sock: write: broken pipe`). Fix:
>
> ```bash
> sudo tee /etc/docker/daemon.json <<'EOF'
> { "features": { "containerd-snapshotter": false } }
> EOF
> sudo systemctl restart docker
> ```

> **Fabric image fix.** After Docker restart, pull the builder images used by the peer:
>
> ```bash
> docker pull hyperledger/fabric-ccenv:3.1
> docker pull hyperledger/fabric-baseos:3.1
> ```

### Oracle Bridge and Simulation

- **Node.js ≥ 20** (for `oracle/bridge.js`)
- **Python 3.12** (for `simulation/`)
- **web3 Python package** (optional, for `uav_agent.py`):
  ```bash
  pip install web3 --break-system-packages
  ```

### Benchmarking

- **Hyperledger Caliper 0.6.0** — installed via `npm install`
- Fabric network running with `dcbachannel` active

---

## 14. Quick Start — Automated

The `network/` directory contains four automation scripts that manage the entire project lifecycle. **All scripts can be run from any directory** — they resolve all paths internally using `$(dirname "$0")`.

```bash
# Make scripts executable once
chmod +x ~/dcba/network/*.sh
```

### `start_project.sh` — Full Startup (11 steps)

```bash
bash ~/dcba/network/start_project.sh
```

What it does in order:

| Step | Action                                                                |
| ---- | --------------------------------------------------------------------- |
| 0    | Pre-flight checks (Node, Go, Docker, peer binary, paths)              |
| 1    | Build Go chaincode — auto-fix `go.mod` patch version if needed     |
| 2    | Start Hyperledger Fabric test-network + create `dcbachannel`        |
| 3    | Deploy `dcba-uoc` v2.0 Go chaincode to Fabric                       |
| 4    | Start Hardhat local Ethereum node (background, port 8545)             |
| 5    | Deploy all 7 Solidity contracts — writes `deployed-addresses.json` |
| 6    | Start Oracle Bridge (background)                                      |
| 7    | Run full Hardhat test suite (112 tests)                               |
| 8    | Run end-to-end integration test (`test_flow.js`)                    |
| 9    | Run Fabric chaincode live tests (Bloom filter + PARS priority queue)  |
| 10   | Run DCS fleet simulation (Python)                                     |
| 11   | Run Hyperledger Caliper benchmark                                     |

**Options:**

```bash
bash start_project.sh --skip-deploy    # Skip chaincode/contract deploy (use existing)
bash start_project.sh --tests-only     # Only run tests, skip all network startup
bash start_project.sh --skip-caliper   # Skip Caliper benchmark (faster run)
bash start_project.sh --help           # Show usage
```

### `status.sh` — Live Status Check

```bash
bash ~/dcba/network/status.sh
```

Shows the current state of every component: Hardhat node, deployed contract addresses, Oracle Bridge process, Fabric peer/orderer containers, chaincode container, and all log files.

### `stop_project.sh` — Shutdown

```bash
bash ~/dcba/network/stop_project.sh           # Stop all processes, keep data
bash ~/dcba/network/stop_project.sh --clean   # Stop + full wipe (fresh restart)
```

`--clean` removes Docker volumes, Fabric crypto material, Hardhat cache/artifacts, and `deployed-addresses.json`.

### `run_test.sh` — Fabric Chaincode Test Only

```bash
bash ~/dcba/network/run_test.sh
```

Deploys the chaincode (if not already deployed) and runs a live test: Bloom filter add/check, DCS round open/score/close/winner query.

---

## 15. Manual Setup — Ethereum PDC

```bash
cd ~/dcba/Blockchain

# Install Node.js dependencies
npm install

# Terminal 1: Start local Hardhat node (keeps running)
npx hardhat node

# Terminal 2: Deploy all 7 contracts in correct order
npx hardhat run scripts/deploy.js --network localhost

# Run full test suite (112 tests across 10 files)
npx hardhat test

# Run end-to-end flow test
npx hardhat run scripts/test_flow.js --network localhost

# View gas report
cat gas-report.txt
```

Deployed contract addresses are written to `deployed-addresses.json`.

### Critical Deployment Steps

Two linking calls **must** be made after deployment or the system will fail:

```javascript
// Step 5 — Authorise SC-3 to register prescription hashes in SC-7
await SC7.setSC3Address(SC3.address);

// Step 9 — Authorise SC-6 to call updateReputation in SC-4
await SC4.linkSC6(SC6.address);
```

Both are handled automatically by `deploy.js`.

### Full Deployment Order

| Step        | Action                                                   |
| ----------- | -------------------------------------------------------- |
| 1           | Deploy SC-1 (no args)                                    |
| 2           | Deploy SC-7 (no args)                                    |
| 3           | Deploy SC-2 (SC-1 address)                               |
| 4           | Deploy SC-3 (SC-1, SC-2, SC-7 addresses)                 |
| **5** | **`SC7.setSC3Address(SC3_address)` ← CRITICAL** |
| 6           | Deploy SC-4 (SC-1 address)                               |
| 7           | Deploy SC-5 (SC-1, SC-7 addresses)                       |
| 8           | Deploy SC-6 (SC-1, SC-4 addresses)                       |
| **9** | **`SC4.linkSC6(SC6_address)` ← CRITICAL**       |

---

## 16. Manual Setup — Hyperledger Fabric UOC

```bash
# Step 1: Build and verify chaincode compiles
cd ~/dcba/Blockchain/chaincode/dcba-uoc
go mod tidy
go build ./...

# Step 2: Start Fabric test-network and create channel
cd ~/fabric/fabric-samples/test-network
./network.sh up createChannel -c dcbachannel

# Step 3: Deploy dcba-uoc chaincode
#   v3.0 = Bloom filter + OrdersContract + composite-key LogGPS/SubmitScore (§27).
#   Pass BOTH -ccv and -ccs: bumping only the version silently reuses the old
#   sequence and the new code never takes effect.
./network.sh deployCC \
  -ccn dcba-uoc \
  -ccp ~/dcba/Blockchain/chaincode/dcba-uoc \
  -ccl go \
  -c dcbachannel \
  -ccv 3.0 -ccs 3
```

> **For throughput work, tune the orderer before bringing the network up** — the
> defaults (`BatchTimeout 2s`, `MaxMessageCount 10`) collapse at 100 TPS. See
> [§18](#18-benchmarks--hyperledger-caliper). The batch policy is written into
> the channel genesis block, so it must be set before `network.sh up`.

**Expected output on success:**

```
Chaincode is installed on peer0.org1  ✓
Chaincode is installed on peer0.org2  ✓
Chaincode definition committed on channel 'dcbachannel'  ✓
Approvals: [Org1MSP: true, Org2MSP: true]  ✓
```

### Set Peer CLI Environment

```bash
export PATH=~/fabric/fabric-samples/bin:$PATH
export FABRIC_CFG_PATH=~/fabric/fabric-samples/config/
export CORE_PEER_TLS_ENABLED=true
export CORE_PEER_LOCALMSPID="Org1MSP"
export CORE_PEER_TLS_ROOTCERT_FILE=\
  ~/fabric/fabric-samples/test-network/organizations/peerOrganizations/\
  org1.example.com/peers/peer0.org1.example.com/tls/ca.crt
export CORE_PEER_MSPCONFIGPATH=\
  ~/fabric/fabric-samples/test-network/organizations/peerOrganizations/\
  org1.example.com/users/Admin@org1.example.com/msp
export CORE_PEER_ADDRESS=localhost:7051
```

### Tear Down

```bash
cd ~/fabric/fabric-samples/test-network
./network.sh down
```

---

## 17. Oracle Bridge

The bridge is a Node.js process that listens for `RecordAdded` events from SC-3 and verifies the prescription hash status in SC-7. It measures end-to-end cross-chain relay latency.

**Prerequisites:** Hardhat node running and contracts deployed.

```bash
cd ~/dcba/Blockchain
node oracle/bridge.js
```

**Sample output:**

```
DCBA Oracle Bridge started
   SC3: 0x68B1D87F95878fE05B998F19b66F4baba5De1aed
   SC7: 0x959922bE3CAee4b8Cd9a407cc3ac1C251C2007B1
────────────────────────────────────────────────────
Listening for SC3 RecordAdded events...

[2026-03-28T10:00:01Z] RecordAdded event caught!
   recordId : 1
   rxHash   : 0xc56d4e8b...
   parsScore: 95
   SC7 status: VALID
   Latency: 16ms
   Total relayed: 1 | Avg: 16ms
```

> **Latency:** 16 ms on local Hardhat. Expected ~5.4 seconds in a cross-host production deployment (PDC Ethereum node → relay server → UOC Fabric peer).

### Replicated bridge — M-of-N quorum (§27)

`oracle/bridge.js` is a **single point of failure**: it halts on any failure
(`N − M = 0`). `SC7Q_OracleQuorum.sol` plus N replica processes replace it with
an M-of-N attestation quorum that tolerates `N − M` simultaneous replica losses,
and adds the first on-chain check that an `rxHash` reaching the UOC was actually
issued by the PDC.

```bash
cd Blockchain

# Everything in one command: node, deploy, quorum setup, 3 replicas,
# the harness, and both failover steps.
./oracle/run-experiment-b-fixed.sh

# …or manually:
DCBA_INTERVAL_MINING=1 npx hardhat node          # terminal 1 — see §27.6
npx hardhat run scripts/deploy.js --network localhost
node scripts/setup-oracle-quorum.js --replicas 3 --quorum 2
node oracle/bridge-distributed-fixed.js --id 0   # one terminal each
node oracle/bridge-distributed-fixed.js --id 1
node oracle/bridge-distributed-fixed.js --id 2
node oracle/bench-oracle.js --prescriptions 200
```

Measured: **200/200 prescriptions certified with 3 of 3 replicas, 200/200 after
killing one, 0/40 after killing a second** — fault-tolerance boundary
`N − M = 1`. Details and the three tooling defects that had to be fixed first
are in [§27.5–27.6](#275-experiment-b--distributed-oracle-quorum).

> ⚠️ Use `bridge-distributed-fixed.js`, not `bridge-distributed.js`. The latter
> has no nonce management and certifies only ~5 of 200 prescriptions under
> burst load. See §27.6.

---

## 18. Benchmarks — Hyperledger Caliper

```bash
cd ~/dcba/Blockchain

# First time only
npm install
npx caliper bind --caliper-bind-sut fabric:2.5

# Run benchmark
npx caliper launch manager \
  --caliper-workspace . \
  --caliper-networkconfig benchmark/network.yaml \
  --caliper-benchconfig benchmark/benchmark.yaml \
  --caliper-flow-only-test \
  --caliper-fabric-gateway-enabled
```

> `benchmark/network.yaml` must use `version: "1.0"` (not `"2.0"`) — Caliper 0.6 rejects version 2.0.

**Benchmark rounds:**

| Round                | Operations                                              | Send Rate | Transactions |
| -------------------- | ------------------------------------------------------- | --------- | ------------ |
| open-and-score-round | OpenRound + SubmitScore×3 + CloseRound                 | 5 TPS     | 50           |
| delivery-lifecycle   | CreateDelivery + SetInFlight + LogGPS + ConfirmDelivery | 5 TPS     | 50           |
| query-winner         | GetDelivery (read-only)                                 | 20 TPS    | 100          |

**Typical results:**

```
+----------------------+------+------+-----------------+-----------------+------------------+
| Name                 | Succ | Fail | Send Rate (TPS) | Avg Latency (s) | Throughput (TPS) |
|----------------------|------|------|-----------------|-----------------|------------------|
| open-and-score-round | 80   | 0    | 7.3             | 1.18            | 5.9              |
| delivery-lifecycle   | 64   | 0    | 5.4             | 1.31            | 4.4              |
| query-winner         | 100  | 0    | 20.4            | 0.00            | 20.4             |
+----------------------+------+------+-----------------+-----------------+------------------+
```

HTML report saved to `report.html` after each run.

> ⚠️ **`benchmark.yaml` measures the rate limiter, not the system.** It pins
> `fixed-rate tps: 5` with 2 workers, and each workload iteration awaits three
> chained chaincode calls — so the numbers above are bounded at 5 TPS by
> construction and understate chaincode throughput 3×. Keep it only as the
> historical baseline. Use the saturation configurations below for capacity.

### Saturation and comparison benchmarks (added §27)

| Config | Purpose |
| ------ | ------- |
| `benchmark/benchmark-scale.yaml` | 25→400 TPS rate ladder + `fixed-load` knee finder, single-invoke workloads. For chaincode **ccv ≤ 2.1**. |
| `benchmark/benchmark-scale-v3.yaml` | Same sweep for **ccv 3.0** (patched `LogGPS` takes a `seq` argument). |
| `benchmark/benchmark-dcs.yaml` | DCS submissions spread over many round keys — raw invoke cost, no contention. |
| `benchmark/benchmark-dcs-hotround.yaml` | **Contended** DCS: ~96 UAVs bidding in one round, the scenario Algorithm 1 describes. |
| `benchmark/benchmark-wan.yaml` + `run-wan-sweep.sh` | 0/50/100/150 ms WAN-delay sweep at 100 TPS offered load. |

```bash
# network.yaml hardcodes an absolute path AND a keystore filename that Fabric
# regenerates on every `network.sh up`. Regenerate it instead of editing it:
./benchmark/gen-network-yaml.sh

# The contended-DCS workload names its scoring rounds deterministically so all
# workers agree; DCBA_RUN_TAG keeps them unique across runs on one ledger.
DCBA_RUN_TAG=$(date +%s) npx caliper launch manager \
  --caliper-workspace . \
  --caliper-networkconfig benchmark/network.yaml \
  --caliper-benchconfig benchmark/benchmark-scale-v3.yaml \
  --caliper-flow-only-test --caliper-fabric-gateway-enabled \
  2>&1 | tee network-multinode/results/my-run.log

node network-multinode/parse-committed-tps.js network-multinode/results/my-run.log
```

**Orderer tuning is required to reach these numbers.** In
`$FABRIC_SAMPLES/test-network/configtx/configtx.yaml`, under `Orderer:`:

```yaml
BatchTimeout: 500ms        # was 2s
BatchSize:
  MaxMessageCount: 500     # was 10
  PreferredMaxBytes: 2 MB  # was 512 KB
```

Then `./network.sh down && ./network.sh up createChannel -c dcbachannel` — the
batch policy is baked into the channel genesis block, so an existing network
will not pick it up.

---

## 19. Smart Contract Reference

### Dependency Graph

```
SC1_IdentityRegistry  ← no deps — deploy first
       ▲
       │ isActive(), getRole()
  ┌────┼────────────────────────────────┐
  │    │                                │
 SC2  SC3 ──► SC7.registerHash()       SC4   SC7 ← no deps — deploy second
                                              ▲
SC5 ──► SC7.verifyHash()                     │ linkSC6()
SC6 ──► SC4.updateReputation() ──────────────┘
```

### SC-1 Functions

```solidity
register(address who, string role, string publicKeyHash)  // TA only
revoke(address who, string reason)                        // TA only
isActive(address who) → bool
getRole(address who) → string
transferTA(address newTA)                                 // TA only
```

### SC-2 Functions

```solidity
grantAccess(address hp, uint256 durationDays)             // Patient; 0 = indefinite
revokeAccess(address hp)                                  // Patient only
hasAccess(address hp, address patient) → bool
getConsentInfo(address patient, address hp)
  → (bool active, uint256 grantedAt, uint256 expiresAt)
```

### SC-3 Functions

```solidity
addRecord(address patient, string encryptedDataHash, uint8 parsScore, bytes32 rxHash)
getRecord(uint256 recordId)
  → (address hp, address patient, string hash, uint8 parsScore, bytes32 rxHash, uint256 timestamp)
getPatientRecordIds(address patient) → uint256[]
getParsLabel(uint8 parsScore) → string   // "CRITICAL" | "HIGH" | "MODERATE" | "LOW"
```

### SC-4 Functions (v2 — with Bloom Filter)

```solidity
// DCS Scoring
computeScore(uint256 speed, uint256 payload, uint256 battery, uint256 cpu, uint256 ram) → uint256
openRound(uint256 orderId) → uint256 roundId
submitScore(uint256 roundId, uint256 score)  // Phase 1: Bloom, Phase 2: SC-1
closeRound(uint256 roundId)
getWinner(uint256 roundId) → (address winner, uint256 score)
getRoundStats(uint256 roundId) → (uint256 accepted, uint256 rejectedBloom, uint256 rejectedSig)

// Bloom Filter
addUAVToBloom(address uav)                   // Call after SC1.register() for new UAV
rebuildBloomFilter(address[] activeUAVs)     // Rebuild after any revocation
bloomCheck(address uav) → bool

// Reputation
updateReputation(address uav, int256 delta)  // SC6 (via linkSC6) or registered actor
linkSC6(address sc6)                         // TA calls once after SC6 deployment
```

### SC-5 Functions (v2 — with PARS Priority Queue)

```solidity
// Orders
submitOrder(address patient, bytes32 rxHash, uint8 parsScore, string drugList,
            address warehouse, address droneStation) → uint256 orderId
confirmStock(uint256 orderId)                // Assigned warehouse only
assignUAV(uint256 orderId, address uav)      // Drone Station only
updateStatus(uint256 orderId, OrderStatus newStatus)
getOrder(uint256 orderId)
  → (address hp, address patient, uint8 parsScore, string drugList,
     address assignedUAV, OrderStatus status, uint256 slaDeadline)

// PARS Priority Queue
getHighestPriorityOrder() → (uint256 orderId, uint8 parsScore, string tier, uint256 slaDeadline)
getPendingOrdersSorted() → (uint256[] sortedIds, uint8[] scores, string[] tiers)
getPendingCountByTier() → (uint256 critical, uint256 high, uint256 moderate, uint256 low)
getOverduePendingOrders() → uint256[] overdueIds

// Helpers
getSLASeconds(uint8 parsScore) → uint256
getParsLabel(uint8 parsScore) → string  // "CRITICAL - 3min SLA" | "HIGH - 10min SLA" | ...
```

### SC-6 Functions

```solidity
createDelivery(uint256 orderId, address uav, address patient, uint256 slaDeadline)
setInFlight(uint256 orderId)
logGPS(uint256 orderId, string ipfsHash)
flagDeviation(uint256 orderId, string reason)    // DS only → UAV reputation −10
confirmDelivery(uint256 orderId)                 // Patient only → UAV reputation +5 or −5
getDeliveryStatus(uint256 orderId)
  → (DeliveryStatus status, address uav, uint256 gpsUpdateCount, bool withinSLA, bool deviated)
getGPSLog(uint256 orderId) → (string[] hashes, uint256[] timestamps)
```

### SC-7 Functions

```solidity
setSC3Address(address sc3)                       // TA only — call after SC3 deployment
registerHash(bytes32 rxHash, address hp)         // SC3 only; PENDING → VALID
verifyHash(bytes32 rxHash) → bool                // SC5; VALID → USED (one-time)
checkHash(bytes32 rxHash) → uint8                // Read-only: 0=PENDING 1=VALID 2=USED
```

---

## 20. Chaincode Reference (Fabric CLI)

```bash
# ── DCS Scoring ──────────────────────────────────────────────────────────────

# Add UAV to Bloom filter (call after SC1.register)
peer chaincode invoke ... -c '{"function":"DCSContract:AddUAVToBloom","Args":["uav-001"]}'

# Check Bloom filter
peer chaincode query -C dcbachannel -n dcba-uoc \
  -c '{"function":"DCSContract:BloomCheck","Args":["uav-001"]}'

# Open DCS scoring round
peer chaincode invoke ... -c '{"function":"DCSContract:OpenRound","Args":["round-001","order-001"]}'

# Submit score (Phase 1: Bloom, Phase 2: active check)
peer chaincode invoke ... -c '{"function":"DCSContract:SubmitScore","Args":["round-001","uav-001","82"]}'

# Close round and select winner
peer chaincode invoke ... -c '{"function":"DCSContract:CloseRound","Args":["round-001"]}'

# Query winner
peer chaincode query -C dcbachannel -n dcba-uoc \
  -c '{"function":"DCSContract:GetWinner","Args":["round-001"]}'

# Get round stats (accepted / rejectedBloom / rejectedSig)
peer chaincode query -C dcbachannel -n dcba-uoc \
  -c '{"function":"DCSContract:GetRoundStats","Args":["round-001"]}'

# ── Delivery Lifecycle ────────────────────────────────────────────────────────

# Create delivery
peer chaincode invoke ... \
  -c '{"function":"LifecycleContract:CreateDelivery","Args":["order-001","uav-001","patient-001","9999999999"]}'

# Set in-flight
peer chaincode invoke ... -c '{"function":"LifecycleContract:SetInFlight","Args":["order-001"]}'

# Log GPS coordinate — v3.0 takes a per-order sequence number as arg 2.
# (v2.1 and earlier: Args ["order-001","QmGPSHashXyz"])
peer chaincode invoke ... -c '{"function":"LifecycleContract:LogGPS","Args":["order-001","0","QmGPSHashXyz"]}'

# Confirm delivery
peer chaincode invoke ... -c '{"function":"LifecycleContract:ConfirmDelivery","Args":["order-001"]}'

# Get full delivery record (GPS trail is no longer embedded — see GetGPSLog)
peer chaincode query -C dcbachannel -n dcba-uoc \
  -c '{"function":"LifecycleContract:GetDelivery","Args":["order-001"]}'

# Get the GPS trail, rebuilt from the GPS~order~seq composite keys (v3.0)
peer chaincode query -C dcbachannel -n dcba-uoc \
  -c '{"function":"LifecycleContract:GetGPSLog","Args":["order-001"]}'

# Count GPS points without materialising the trail (v3.0)
peer chaincode query -C dcbachannel -n dcba-uoc \
  -c '{"function":"LifecycleContract:GetGPSCount","Args":["order-001"]}'

# ── PARS Priority Queue ───────────────────────────────────────────────────────

# Submit order (parsScore=95 → CRITICAL tier)
peer chaincode invoke ... \
  -c '{"function":"OrdersContract:SubmitOrder","Args":["order-001","hp-001","patient-001","rx-001","95","Insulin","warehouse-001","ds-001"]}'

# Submit low-priority order (parsScore=20 → LOW tier)
peer chaincode invoke ... \
  -c '{"function":"OrdersContract:SubmitOrder","Args":["order-002","hp-001","patient-001","rx-002","20","Vitamins","warehouse-001","ds-001"]}'

# Get highest priority order from list
peer chaincode query -C dcbachannel -n dcba-uoc \
  -c '{"function":"OrdersContract:GetHighestPriorityOrder","Args":["order-001","order-002"]}'

# Get all pending orders sorted by PARS tier
peer chaincode query -C dcbachannel -n dcba-uoc \
  -c '{"function":"OrdersContract:GetPendingOrdersSorted","Args":["order-001","order-002"]}'
```

---

## 21. Security Design

### Threat Model and Mitigations

| Threat                                            | Mitigation                                                                  | Enforcement       |
| ------------------------------------------------- | --------------------------------------------------------------------------- | ----------------- |
| Prescription replay (same rxHash → 2 deliveries) | SC-7 marks hash USED after first verification                               | SC-7              |
| Unregistered actor writes medical record          | `isActive()` check in SC-3                                                | SC-1, SC-3        |
| Revoked HP writes after revocation                | `isActive()` returns false immediately                                    | SC-1              |
| Fake UAV submits DCS score                        | Phase 1: Bloom O(1); Phase 2: SC-1 identity check                           | SC-4              |
| UAV hardware cloning                              | `h = H(mac ‖ τs ‖ seed)` — different MAC → different DID             | Hardware + SC-1   |
| HP writes without patient consent                 | `SC2.hasAccess()` called atomically in `SC3.addRecord()`                | SC-2, SC-3        |
| TA authority hijack                               | `onlyTA` modifier on `transferTA()`                                     | SC-1              |
| Direct oracle manipulation                        | `registerHash()` restricted to SC-3 via `setSC3Address()`               | SC-7              |
| Wrong DS closes scoring round                     | DS address stored at `openRound()`                                        | SC-4              |
| Rogue warehouse confirms stock                    | Warehouse address stored per order                                          | SC-5              |
| GPS spoofing                                      | IPFS content addressing — modifying GPS data changes the CID               | IPFS + SC-6       |
| PARS score inflation                              | RA monitors SC-3/SC-5 for statistical anomalies                             | RA monitoring     |
| MVCC conflicts (Fabric)                           | Unique ledger key per transaction (`workerIndex + txCounter + timestamp`) | Caliper workloads |

### Security Test Coverage (`Security.test.js` — 10 tests, all passing)

| Test      | Scenario                                       | Expected Revert                                                    |
| --------- | ---------------------------------------------- | ------------------------------------------------------------------ |
| TC-SEC-01 | Same rxHash used for two delivery orders       | `"Prescription not verified by SC-7 oracle"`                     |
| TC-SEC-02 | Unregistered actor writes medical record       | `"HP not registered in SC-1"`                                    |
| TC-SEC-03 | Revoked HP writes medical record               | `"HP not registered in SC-1"`                                    |
| TC-SEC-04 | Unregistered UAV submits DCS score             | `"Phase 1 failed: UAV not in Bloom filter"`                      |
| TC-SEC-05 | Attacker confirms another patient's delivery   | `"Only the patient can confirm delivery"`                        |
| TC-SEC-06 | HP writes record without patient consent       | `"No patient consent - patient must call SC2.grantAccess first"` |
| TC-SEC-07 | Non-TA attempts to transfer TA authority       | `"Only TA can do this"`                                          |
| TC-SEC-08 | Attacker directly injects hash into SC-7       | `"Only SC-3 can register"`                                       |
| TC-SEC-09 | Different DS closes another DS's round         | `"Only the DS that opened this round"`                           |
| TC-SEC-10 | Rogue warehouse confirms another order's stock | `"Only the assigned warehouse"`                                  |

---

## 22. Gas Costs

All measured on Hardhat local network (Solidity 0.8.20, optimizer 200 runs, block limit 60,000,000).

### Deployment Costs

| Contract                              | Gas Used            | % of Block Limit |
| ------------------------------------- | ------------------- | ---------------- |
| SC-1 IdentityRegistry                 | 660,784             | 1.1%             |
| SC-2 PatientConsent                   | 429,015             | 0.7%             |
| SC-3 MedicalRecords                   | 873,476             | 1.5%             |
| SC-4 DCSScoring (v2 + Bloom)          | 997,739             | 1.7%             |
| SC-5 DeliveryOrders (v2 + PARS queue) | 1,375,158           | 2.3%             |
| SC-6 DeliveryLifecycle                | 1,328,993           | 2.2%             |
| SC-7 OracleBridge                     | 383,565             | 0.6%             |
| **Total**                       | **6,048,730** | **~10.1%** |

### Function Costs (from `gas-report.txt`)

| Contract | Function             | Min Gas | Max Gas | Avg Gas |
| -------- | -------------------- | ------- | ------- | ------- |
| SC-1     | `register`         | 118,544 | 118,736 | 118,617 |
| SC-1     | `revoke`           | 27,503  | 27,635  | 27,561  |
| SC-2     | `grantAccess`      | 67,055  | 101,267 | 100,367 |
| SC-2     | `revokeAccess`     | —      | —      | 23,924  |
| SC-3     | `addRecord`        | 289,998 | 324,306 | 321,488 |
| SC-4     | `openRound`        | —      | —      | 104,650 |
| SC-4     | `submitScore`      | 154,711 | 188,911 | 185,111 |
| SC-4     | `closeRound`       | 88,674  | 99,869  | 91,473  |
| SC-4     | `updateReputation` | 53,773  | 54,145  | 53,959  |
| SC-5     | `submitOrder`      | 369,551 | 369,628 | 369,576 |
| SC-5     | `confirmStock`     | —      | —      | 49,039  |
| SC-5     | `assignUAV`        | —      | —      | 40,012  |
| SC-6     | `createDelivery`   | 176,949 | 176,961 | 176,952 |
| SC-6     | `setInFlight`      | —      | —      | 30,505  |
| SC-6     | `logGPS`           | 84,154  | 118,582 | 107,054 |
| SC-6     | `flagDeviation`    | —      | —      | 95,657  |
| SC-6     | `confirmDelivery`  | —      | —      | 120,122 |
| SC-7     | `setSC3Address`    | 46,031  | 46,043  | 46,042  |
| SC-7     | `verifyHash`       | 50,723  | 50,735  | 50,729  |

> `SC-5.submitOrder` is the most expensive function (369,576 gas) because it atomically calls `SC7.verifyHash()` and stores the full order in one transaction. `SC-6.logGPS` reaching 118,582 gas at maximum is the primary motivation for the PDC/UOC split.

---

## 23. Performance Results

### DCS Selection Latency

| Fleet Size | Round Time        | ≤ 140 ms?                |
| ---------- | ----------------- | ------------------------- |
| 10 UAVs    | 0.89 ms           | ✓                        |
| 25 UAVs    | 3.71 ms           | ✓                        |
| 50 UAVs    | 4.32 ms           | ✓                        |
| 75 UAVs    | 7.88 ms           | ✓                        |
| 100 UAVs   | **8.37 ms** | ✓ — 16.7× below target |

### Oracle Bridge Latency

| Deployment                                 | Latency |
| ------------------------------------------ | ------- |
| Local (Hardhat → Hardhat)                 | ~16 ms  |
| Cross-host (PDC node → relay → UOC peer) | ~5.4 s  |

> ⚠️ **These end-to-end figures are dominated by things that are not the
> bridge.** Measured breakdown (§26): the `addRecord` consensus wait is
> **3210 ms (99.2%)**, event propagation **13 ms**, and the actual
> `SC7.checkHash` call **12 ms**. The bridge's own work is ~25 ms — 0.77% of
> the total. Do not read these numbers as a cost of cross-chain relaying.

### Caliper Throughput (Fabric UOC)

| Workload                       | Throughput | Avg Latency |
| ------------------------------ | ---------- | ----------- |
| DCS scoring round              | 5.9 TPS    | 1.18 s      |
| Delivery lifecycle             | 4.4 TPS    | 1.31 s      |
| Read queries (`GetDelivery`) | 20.4 TPS   | < 10 ms     |

> ⚠️ **Superseded — these are rate-limiter readings, not system capacity.**
> `benchmark/benchmark.yaml` pins `rateControl: fixed-rate, tps: 5`, so no
> round here could exceed 5 TPS by construction. Re-measured with a
> backlog-driven driver, the UOC ceiling is **8.5 workload TPS ≈ 25 ledger
> tx/s** (each workload iteration is three chained chaincode calls). See §26.

### Corrected headline throughput (2026-08-02)

| Chain | Published | Corrected | Why the difference |
| ----- | --------- | --------- | ------------------ |
| Ethereum PDC | 0.24 tx/s | **148 tx/s** | Old harness was serial closed-loop, so throughput was arithmetically 1÷latency |
| Fabric UOC | ~4 TPS | **8.5 TPS (~25 ledger tx/s)** | Old driver was capped at `fixed-rate tps: 5` |

Full root-cause analysis, method, and reproduction steps in
[§26](#26-tps-root-cause-analysis-and-optimisation).

### CURRENT headline throughput (2026-08-02, later run — §27)

The §26 figures were themselves still limited: the corrected Fabric driver kept
the three-chained-call workload unit, and the orderer was left at its demo
defaults. A saturation sweep plus a chaincode storage-layout fix ([§27](#27-saturation-sweep-composite-key-fix-and-oracle-quorum))
supersede them.

| Metric | Original (Table VII) | §26 | **§27 — current** |
| ------ | -------------------- | --- | ----------------- |
| GPS logging, sustained committed throughput | 3.4 TPS | 8.5 TPS | **169.6 TPS @ 100% success** |
| Avg latency at that load | 1.55 s | — | 3.21 s |
| Contended DCS round (96 UAVs, one round) | not measured | not measured | **89.7 TPS @ 100%** (was 1.23 TPS @ 1.4%) |
| Throughput under 50 ms WAN delay | 4.10 TPS *(rose with delay — artifact)* | — | **78.1 TPS, falls monotonically** |
| Oracle fault tolerance | `N−M = 0` (single process) | — | **`N−M = 1` measured** (2-of-3 quorum) |

**Overall GPS improvement: 3.4 → 170 TPS (~50×)** — about 28× from correcting
the harness and orderer configuration, the remainder from removing an MVCC
hotspot in the chaincode.

> ⚠️ **Read "committed", not "sent".** Caliper's `Throughput (TPS)` column
> counts transactions it *sent*, including ones the peers rejected. Under key
> contention the two diverge by up to 20×. Compute the committed rate with
> `node network-multinode/parse-committed-tps.js <caliper-run.log>`.

---

## 24. Known Issues and Bug Fixes

### Bug 1 — CRITICAL: `SC4.updateReputation` fails when called from SC6

**Problem:** SC6 calls `SC4.updateReputation()` on delivery confirmation and deviation flagging. Inside SC4, `msg.sender` is the SC6 contract address. SC4 checks `SC1.isActive(msg.sender)` — but SC6 is a contract, not a registered actor → reverts every time. `confirmDelivery()` and `flagDeviation()` in SC6 **always failed** without this fix.

**Fix applied:** Added `sc6Address` storage and `linkSC6(address)` to SC4. Reputation update now accepts calls from a registered actor **or** the linked SC6 address:

```solidity
require(sc1.isActive(msg.sender) || msg.sender == sc6Address, "Caller not authorized");
```

**Action required at deployment:** Call `SC4.linkSC6(SC6_address)` after both contracts are deployed. Handled automatically in `deploy.js` step 9.

---

### Bug 2 — CRITICAL: `SC7.registerHash` always reverts (missing `setSC3Address`)

**Problem:** SC7 initialises `sc3Address = address(0)`. `registerHash()` checks `msg.sender == sc3Address`, which is always false until `setSC3Address()` is called. Every `SC3.addRecord()` silently failed.

**Fix applied:** Not a code bug — a deployment procedure gap. `setSC3Address(address)` already existed in SC7 but was not being called.

**Action required at deployment:** Call `SC7.setSC3Address(SC3_address)` immediately after SC3 is deployed. Handled automatically in `deploy.js` step 5.

---

### Bug 3 — MINOR: Unused `ISC5` interface in SC6

**Problem:** `interface ISC5` was declared in SC6 but never instantiated or used — dead code that increased deployment gas.

**Fix applied:** Removed the unused `ISC5` interface block from SC6.

---

### Bug 4 — Docker 25+ breaks Fabric chaincode installation

**Problem:** Docker 23+ enables BuildKit and containerd snapshotter by default. Hyperledger Fabric v2.5's peer uses the legacy Docker build API which fails with `write unix @->/run/docker.sock: write: broken pipe`.

**Fix applied:**

```bash
sudo tee /etc/docker/daemon.json <<'EOF'
{ "features": { "containerd-snapshotter": false } }
EOF
sudo systemctl restart docker
```

---

### Bug 5 — Fabric peer image version mismatch after Docker restart

**Problem:** After Docker restart, `fabric-peer:latest` may resolve to v3.x, but local Fabric binaries are v2.5. The peer container looks for `hyperledger/fabric-ccenv:3.1` which doesn't exist locally → chaincode build fails.

**Fix applied:**

```bash
docker pull hyperledger/fabric-ccenv:3.1
docker pull hyperledger/fabric-baseos:3.1
```

---

### Bug 6 — MVCC conflicts in Caliper workloads

**Problem:** Original workload scripts created one shared round/delivery per worker and submitted many transactions to it concurrently. Fabric's MVCC rejected concurrent writes to the same ledger key (status code 11 = `MVCC_READ_CONFLICT`).

**Fix applied:** Each `submitTransaction()` call now creates a unique key using `workerIndex + txCounter + timestamp`:

```javascript
const roundId = `r-${workerIndex}-${txCounter}-${Date.now()}`;
```

---

### Bug 7 — `go.mod` patch version rejected by Fabric Docker builder

**Problem:** Fabric's chaincode Docker builder rejects `go.mod` files with patch versions like `go 1.21.13`. Only `go 1.21` (major.minor) is accepted.

**Fix applied:** `start_project.sh` auto-detects and corrects this at startup:

```bash
sed -i 's/^go \([0-9]*\.[0-9]*\)\.[0-9]*/go \1/' go.mod
```

---

### Bug 8 — CRITICAL: `LogGPS` and `SubmitScore` were MVCC hotspots

**Problem:** Both did a read-modify-write of a single shared key on the
operational hot path — `DEL_<orderID>` for every GPS point of an order, and
`ROUND_<id>` for every bid in a scoring round. Two writes to one key inside one
block are an MVCC read-write conflict and one is rejected at validation, so
throughput was capped at roughly **one write per key per block regardless of
cluster size**. Adding orderers or peers could not help. `LogGPS` was also
O(n²) per delivery, re-marshalling a growing `GPSLogs` array on every write.

Measured impact: the contended DCS round (96 UAVs, one round) committed
**1.23 TPS with a 1.4% success rate**; 95% of all failures at the throughput
knee were `MVCC_READ_CONFLICT`.

**Fix applied:** one composite key per record —`GPS~<orderID>~<seq>` and
`SUB~<roundID>~<uavID>` — so writes touch disjoint keys. Reads of
`DEL_<orderID>` / `ROUND_<id>` remain, but without a write-back they only enter
the read set and no longer conflict. `CloseRound` takes the arg max over a range
query; Algorithm 1 is unchanged. Result: **89.7 TPS at 100% success, zero MVCC
conflicts**. Full detail in [§27.3](#273-experiment-c--the-composite-key-fix).

> **Breaking:** `LogGPS(orderID, seq, ipfsHash)` — `seq` is now the second
> argument. Redeploy with `-ccv 3.0 -ccs 3` (**both** flags; bumping only the
> version silently reuses the old sequence).

---

### Bug 9 — `SC7Q.attest` has state-dependent gas cost

**Problem:** The M-th attester of a hash additionally writes
`certifiedAt[rxHash]` and emits `QuorumReached` — an extra cold SSTORE (~20k
gas) that earlier attesters never pay. When replicas submit concurrently, they
all estimate gas against a pending state in which nothing is yet attested, so
whichever replica turns out to be M-th at execution time is under-funded and
reverts. Measured: **400 out-of-gas reverts = exactly the two non-first replicas
× 200 prescriptions**. Replica 0, always first, saw none — which made the
failure look replica-specific until the chain was inspected directly.

This affects **any** client relying on optimistic gas estimation, not just the
bundled bridge.

**Fix applied:** pass an explicit `gasLimit` (300000) on `attest`, in
`oracle/bridge-distributed-fixed.js`.

---

### Bug 10 — `bridge-distributed.js` has no nonce management

**Problem:** Every `RecordAdded` event is handled in its own async callback and
calls `attest()` immediately. Under burst load ethers assigns the same pending
nonce to many concurrent attestations from one replica wallet: **445
`replacement fee too low` + 116 `nonce has already been used`**, exhausting the
retry budget on 183–189 of each replica's 200 events. Only **5 of 200**
prescriptions certified even with all replicas healthy.

**Fix applied:** monotonic per-replica nonce allocation in
`oracle/bridge-distributed-fixed.js`; a nonce is returned to the pool only when
the node never accepted the send, so a mined-but-reverted transaction cannot
poison the sequence.

---

### Bug 11 — `bench-oracle.js` cannot run against a default Hardhat node

**Problem:** It submits K prescriptions concurrently with explicit
pre-incremented nonces, which Hardhat's default automining rejects outright:
`Nonce too high. Expected nonce to be 0 but got 199. Note that transactions
can't be queued when automining.`

**Fix applied:** opt-in interval mining in `hardhat.config.js`, gated on an
environment variable so `npx hardhat test` (which needs automine) is unaffected:

```js
hardhat: process.env.DCBA_INTERVAL_MINING === "1"
  ? { mining: { auto: false, interval: 1000 } } : {},
```

Start the node with `DCBA_INTERVAL_MINING=1 npx hardhat node`. The ~1 s block
period also makes the reported quorum-latency figures meaningful.

---

### Bug 12 — `benchmark/network.yaml` cannot survive a fresh network

**Problem:** It hardcodes an absolute `/home/...` path **and** the Admin
keystore filename. Fabric regenerates that keystore on every `network.sh up`, so
the path breaks after any `network.sh down` — on the original machine as well as
anyone else's.

**Fix applied:** `benchmark/gen-network-yaml.sh` generates it against the current
crypto material. Run it after every `network.sh up`; treat `network.yaml` as a
generated file.

---

### Open — `AddUAVToBloom` remains a shared-key hotspot

`DCSContract.AddUAVToBloom` read-modify-writes the single `BLOOM_FILTER` key.
It is off the operational hot path (once per UAV at onboarding, not per round),
but it serialises fleet registration and it exhausted the benchmark's retry
budget in three separate runs. It is now the **last** shared-key write in the
system. Workaround for bulk onboarding: `RebuildBloomFilter` installs an entire
roster in one write. See [§27.7](#277-a-third-shared-key-hotspot-still-open).

---

## 25. Multi-Node / Distributed Deployment

> **Historical record.** This section documents the multi-node experiment as it
> was run, against chaincode **ccv 2.0** and a demo-default orderer. Its Fabric
> throughput figures (3.25–4.45 TPS) are now known to be harness-bound — see
> [§26](#26-tps-root-cause-analysis-and-optimisation) for the root cause and
> [§27](#27-saturation-sweep-composite-key-fix-and-oracle-quorum) for the
> corrected measurements. The `-ccv 2.0` commands below are left unchanged so
> the original run stays reproducible.

Every result in sections 22–23 was measured on a **co-located** deployment —
a single-process Hardhat Ethereum node, and a Fabric test-network whose
orderer/peers/CLI all run as containers on one machine with sub-millisecond
inter-process latency. This section adds a genuinely **multi-node**
evaluation: real, independent consensus-participating processes connected
over an emulated WAN, scaling both node count and injected network latency.
It was built to answer a reviewer question about DCBA's behaviour on a
distributed (as opposed to single-host) deployment.

All code lives under `Blockchain/network-multinode/`:

```
network-multinode/
├── ethereum/
│   ├── generate-cluster.js   ← builds an N-validator Geth Clique PoA cluster
│   │                            (genesis, keystores, nodekeys, static peering,
│   │                            docker-compose) — fully reproducible, no manual steps
│   ├── start-cluster.sh <N> [basePort]
│   ├── stop-cluster.sh  <N> [--clean]
│   ├── apply-latency.sh <N> <delay_ms>   ← tc-netem WAN emulation between validators
│   ├── bench.js  <N> <txCount> <label> <latencyMs>
│   │       deploys SC1/SC4/SC6 and benchmarks SC6.logGPS() latency/throughput
│   └── bridge-latency.js <N> <rounds> <label> <latencyMs>
│           real SC3.addRecord → RecordAdded → SC7.checkHash relay latency
│
├── fabric/
│   ├── patch-net-admin.py    ← one-time: grants NET_ADMIN to fabric-samples
│   │                            containers so tc-netem can run inside them
│   ├── apply-latency.sh <delay_ms>
│   ├── run-caliper.sh <label> <nodeCount> <latencyMs>
│   ├── parse-caliper-output.js
│   └── README.md              ← exact commands for both topologies below
│
├── results/                  ← every run's parsed JSON + raw log + PNG figures
└── generate-report.py        ← aggregates results/*.json into RESULTS.md,
                                  results/figures/*.png, results/latex-tables.tex
```

### What "multi-node" means for each chain

| Chain | Baseline (already used everywhere else in this paper) | Multi-node topologies evaluated |
| ----- | ------------------------------------------------------ | -------------------------------- |
| **Ethereum PDC** | Single Hardhat dev node — no P2P layer, instant mining | 1 / 3 / 5-validator Geth **Clique PoA** cluster, each validator its own container with its own keys, connected over a real Docker network with static peering |
| **Fabric UOC** | 1 orderer + peer0.org1 + peer0.org2 (3 containers) — this is unchanged | 6-node: 4-orderer **SmartBFT** cluster (`network.sh -bft`) + the same 2 peers |

`tc netem` injects symmetric latency (0/50/100/150 ms) on every node's network
interface in both cases, independent of node count, to emulate geographic
distribution.

> Gas costs (section 22) are unaffected by any of this — gas is an EVM
> execution cost, not a consensus-latency effect. Only latency/throughput
> numbers are new.

### Running the Ethereum PDC experiments

```bash
cd Blockchain
npm install && npx hardhat compile      # only needed once

cd network-multinode/ethereum

# Node-count sweep (0ms WAN delay)
for N in 1 3 5; do
  ./start-cluster.sh $N 8545
  node bench.js $N 15 "nodecount-${N}node-0ms" 0
  ./stop-cluster.sh $N --clean
done

# WAN-delay sweep (fixed at 5 nodes)
./start-cluster.sh 5 8545
for ms in 0 50 100 150; do
  ./apply-latency.sh 5 $ms
  node bench.js 5 15 "latency-5node-${ms}ms" $ms
done

# Oracle bridge relay latency, real multi-node measurement
node bridge-latency.js 5 8 "5node-0ms" 0     # after ./apply-latency.sh 5 0
node bridge-latency.js 5 8 "5node-150ms" 150 # after ./apply-latency.sh 5 150

./stop-cluster.sh 5 --clean
```

### Running the Fabric UOC experiments

Requires Fabric **v3.1+** binaries for the BFT topology (SmartBFT support
was added in Fabric 3.0). If `~/fabric/fabric-samples/bin/configtxgen
--version` reports v2.5, upgrade first:

```bash
cd ~/fabric && curl -sSL https://raw.githubusercontent.com/hyperledger/fabric/main/scripts/install-fabric.sh -o install-fabric.sh
chmod +x install-fabric.sh && ./install-fabric.sh --fabric-version 3.1.4 b
```

```bash
cd Blockchain/network-multinode/fabric
python3 patch-net-admin.py    # one-time — see fabric/README.md

# Baseline (3-node)
cd ~/fabric/fabric-samples/test-network
./network.sh up createChannel -c dcbachannel
./network.sh deployCC -ccn dcba-uoc -ccp <repo>/Blockchain/chaincode/dcba-uoc -ccl go -c dcbachannel -ccv 2.0

cd <repo>/Blockchain/network-multinode/fabric
for ms in 0 50 100 150; do
  ./apply-latency.sh $ms
  ./run-caliper.sh "baseline-3node-${ms}ms" 3 $ms
done
./apply-latency.sh 0

# Scaled (6-node BFT)
cd ~/fabric/fabric-samples/test-network
./network.sh down
./network.sh up createChannel -bft -c dcbachannel
./network.sh deployCC -ccn dcba-uoc -ccp <repo>/Blockchain/chaincode/dcba-uoc -ccl go -c dcbachannel -ccv 2.0

cd <repo>/Blockchain/network-multinode/fabric
for ms in 0 50 100 150; do
  ./apply-latency.sh $ms
  ./run-caliper.sh "scaled-6node-${ms}ms" 6 $ms
done
./apply-latency.sh 0
```

### DCS scalability under simulated WAN distribution

```bash
cd Blockchain
python3 simulation/multinode_dcs_sim.py
```

Sweeps fleet size (10–100) × injected UAV-to-drone-station latency
(0/50/100/150 ms) and saves `simulation/multinode_scalability_results.json`.

### Generating the paper-ready report

```bash
cd Blockchain/network-multinode
python3 generate-report.py
```

Produces `RESULTS.md`, `results/figures/*.png`, and `results/latex-tables.tex`.
The measured results (0 failures in every run) are already written into
`Reports/dcba_paper/main.tex` §"Multi-Node / Distributed Deployment Evaluation".

### Headline findings

> ⚠️ **Read §26 before citing the throughput columns in this section.** The
> Ethereum throughput figures here (0.24 / 0.24 / 0.2 tx/s) were produced by a
> serial closed-loop harness in which throughput is arithmetically forced to
> equal 1÷latency, and the Fabric throughput column was capped by a
> `fixed-rate tps: 5` driver. The **latency** columns and the **0-failure
> correctness** result stand; the throughput columns do not measure throughput.

| Question | Answer |
| --------- | ------ |
| Does adding validator/orderer nodes (co-located) hurt latency? | Barely, at these cluster sizes — consensus overhead is dominated by the protocol's fixed round structure (Clique block period, BFT message rounds), not node count. **Caveat:** the apparent 5-node slowdown (p95 8138 ms) is not consensus — it is one missed tick of the ethers 4-second polling interval. See §26. |
| Does WAN distance hurt latency? | Yes, roughly linearly with one-way delay, for both chains. |
| Does the 140ms DCS SLA survive real distribution? | Only up to ~100ms one-way UAV↔drone-station latency — it is violated at every fleet size once that link reaches 150ms. This is a real deployment constraint: drone stations need to be regionally local to their UAV fleets. |
| Does distribution break correctness? | No — every multi-node run in this section completed with **0 failures**; distribution affects latency/throughput, not correctness, at the scales tested. |
| What was the old "~5.4s cross-host" oracle bridge figure? | An unmeasured estimate. The real measurement on a 5-node PoA cluster is ~5.6s (0ms WAN) to ~6.7s (150ms WAN) — same order of magnitude, but now a real number instead of a projection, and clearly dominated by PoA block-interval confirmation rather than relay logic. **§26 decomposes this further:** ~99% is the `addRecord` consensus wait plus client polling; the bridge's own work is ~25 ms. |
| Is the Oracle Bridge the throughput bottleneck? | **No.** It issues zero transactions and accounts for 0.77% of end-to-end time. A distributed oracle would raise TPS by under 1%. See §26. |
| What actually limited TPS? | The benchmark harness, not the architecture. Fixing it took the PDC from 0.23 to 148 tx/s on the same cluster. See §26. |

---

## 26. TPS Root-Cause Analysis and Optimisation

Experiment date **2026-08-02**. Every number here was measured on the same
5-node Geth Clique cluster and the same Fabric test-network used in §25.
Raw JSON: `Blockchain/network-multinode/results/tps-*.json`.
Harness: `Blockchain/network-multinode/ethereum/tps-experiment.js`.
Full write-up: `Blockchain/network-multinode/TPS_ROOT_CAUSE.md`.

### 26.1 The question

After the multi-node experiment (§25), throughput would not increase no matter
how many validator or orderer nodes were added. The working hypothesis was
that **SC-7, the Oracle Bridge, was the bottleneck**, and that replacing it
with a *distributed oracle* would raise TPS.

That hypothesis was tested and is **false**. The section below documents both
why the oracle is not the bottleneck, and what actually was.

### 26.2 Why the Oracle Bridge is NOT the bottleneck

**Reason 1 — it issues zero transactions.**

- `SC7.registerHash` is not called by the bridge at all. It is an *internal
  call inside `SC3.addRecord`'s own transaction* (`SC3_MedicalRecords.sol`
  calls it during `addRecord`). It therefore consumes **no additional block
  space and no additional consensus round** — its cost is already inside the
  `addRecord` gas figure.
- `SC7.checkHash` is declared `view`. It is a local state read served by the
  node's own database. It never enters the mempool, never reaches consensus,
  and costs zero gas.
- `oracle/bridge.js` only subscribes to `RecordAdded` events and makes that
  `view` call.

A component that submits no transactions cannot consume block capacity, and
therefore cannot be a throughput bottleneck. Distributing it adds replicas to a
stage that is neither saturated nor serialised.

**Reason 2 — measured, it is 0.77% of end-to-end time.**

`node tps-experiment.js oracle 5 10` — 10 rounds, 5-node cluster:

| Leg | Avg | p95 | Share of end-to-end |
| --- | --- | --- | ------------------- |
| `addRecord` transaction (consensus wait) | 3210 ms | 3954 ms | **99.2%** |
| Event propagation → bridge catches `RecordAdded` | 13 ms | 14 ms | 0.4% |
| `SC7.checkHash` (view call — the actual oracle work) | 12 ms | 13 ms | 0.37% |

**Feasibility verdict for a distributed oracle.** By Amdahl's law, the maximum
speedup obtainable by making the oracle *infinitely fast* (25 ms → 0 ms) is:

```
speedup_max = 1 / (1 - 0.0077) = 1.008×   →   under 1%
```

A distributed oracle would add consensus/quorum overhead among the oracle
replicas, extra network hops, and signature aggregation — all to optimise a
stage worth 0.77%. **It would very likely make latency worse, and would not
increase TPS.** It is the right design if the goal is to remove the bridge as a
*trust* single-point-of-failure, but it is the wrong tool for throughput.

### 26.3 What the bottleneck actually was

**Cause 1 — the published throughput number was 1 ÷ latency, by construction.**

`network-multinode/ethereum/bench.js` (lines 79-87):

```js
for (let i = 0; i < TX_COUNT; i++) {
  const tx = await sc6Uav.logGPS(orderId, ipfsHash);
  await tx.wait();          // ← blocks until mined before the next submit
}
```

With exactly one transaction in flight at any moment, wall time is
`TX_COUNT × avgLatency`, so `throughput = TX_COUNT / wallTime ≡ 1 / avgLatency`.
This is an identity, not a measurement. **No amount of node scaling, consensus
tuning, or oracle redesign can change it.**

Reproduced today: `throughputTps: 0.23` alongside `1000 / avgLatencyMs = 0.23`.
Identical, exactly as the structure guarantees.

**Cause 2 — most of that "latency" was a client-side timer, not consensus.**

The original 1-node and 3-node runs report min **4117 ms**, max **4161 ms**
across 15 transactions — a **44 ms spread on a 2-second block period**. Real
consensus-bound latency is roughly uniformly distributed across the block
interval (you submit at a random point within it), so it cannot cluster that
tightly. The tell is that 4117 ms ≈ 4000 ms + one block's worth of work.

The cause is ethers **6.16.0**'s default `pollingInterval: 4000` ms
(`node_modules/ethers/lib.esm/providers/abstract-provider.js:156`). `tx.wait()`
polls for the receipt. The block sealed in ~2 s, but the client did not *look*
until its next 4-second tick.

Setting `provider.pollingInterval = 50`, changing nothing else:

| Metric | Original (poll 4000 ms) | Poll 50 ms |
| ------ | ----------------------- | ---------- |
| avg latency | 4384 ms | **3319 ms** |
| min – max | 4114 – 8131 ms | 2628 – 3959 ms |
| throughput | 0.23 tx/s | 0.30 tx/s |

The spread widens into genuine consensus variance. **This also invalidates the
"5 nodes are slower than 3" reading** in §25 — the 8138 ms p95 is one *missed
poll tick* (2 × 4000 ms), not consensus cost.

### 26.4 The fix — open-loop submission

The serial loop was replaced with pre-signed, explicit-nonce, concurrent
submission across a fleet of UAVs, each with its own `IN_FLIGHT` delivery.
This is also the realistic DCBA workload: many UAVs logging GPS in parallel,
not one UAV waiting for each log to confirm before sending the next.

Same cluster, same contracts, same consensus, **oracle untouched**:

| Run | Mode | Throughput | Notes |
| --- | ---- | ---------- | ----- |
| E1 baseline (published method) | serial closed-loop | 0.23 tx/s | reproduces the paper |
| E2 polling fix only | serial closed-loop | 0.30 tx/s | still 1÷latency |
| E3 — 20 UAVs × 25 tx | open-loop | **136.39 tx/s** | 500 tx in one block |
| E3 — 40 UAVs × 50 tx | open-loop | **148.02 tx/s** | 2000 tx, gas-saturated |

**0.23 → 148 tx/s is a 643× improvement with no architectural change.**

The 2000-tx run is genuinely at the ceiling: peak **549 transactions in a
single block**, **46.68 M gas used against a 46.81 M block gas limit**.
Chain-side rate (transactions ÷ block timestamps) was 200 tx/s.

### 26.5 Where the ceiling sits now, and what to do next

The binding constraint has moved to:

```
max TPS ≈ block_gas_limit / gas_per_tx / block_period
```

`logGPS` costs ~85 k gas amortised (119 696 measured cold) because it pushes a
**`string`** IPFS hash into a storage array. Remaining levers, highest payoff
first:

1. **Store the IPFS hash as `bytes32`, not `string`.** A CIDv1 multihash digest
   fits in 32 bytes. Dynamic `string` storage costs a length slot plus padded
   32-byte words and cannot be packed; this is the single biggest lever.
2. **Batch GPS points** — `logGPSBatch(uint256 orderId, bytes32[] hashes)`
   amortises the 21 000 gas transaction base cost and signature recovery across
   many points. A UAV logging every second can post every 10 s.
3. **Emit-only for the hot path.** The GPS trail is already reconstructible
   from the `GPSUpdated` event; the `gpsLogs[orderId].push(...)` storage write
   is what costs the gas. Events are roughly 8× cheaper than storage.
4. **Clique `period` 2 s → 1 s** doubles block rate. §25's WAN sweep already
   showed propagation is not the limit at these cluster sizes, so this is
   affordable — at the cost of more forks and bandwidth.

### 26.6 Fabric UOC — the same class of measurement error

`benchmark/benchmark.yaml` pinned:

```yaml
rateControl:
  type: fixed-rate
  opts:
    tps: 5          # ← the measurement was capped here, not the network
```

The published 3.25–4.45 TPS **was the rate limiter**. Re-running that exact
config reproduced it (3.6 and 3.5 TPS) — and Caliper reported
`Send Rate 4.3` against `Throughput 3.6`, i.e. throughput merely tracked
offered load. *A system at its ceiling shows throughput well below send rate;
these runs never approached saturation.*

Re-run with a backlog-driven driver (`fixed-load`) and 8 workers
(`benchmark/benchmark-gps-saturate.yaml`):

| Round | Send rate | Throughput | Avg latency | Failures |
| ----- | --------- | ---------- | ----------- | -------- |
| Original `fixed-rate tps:5` | 4.2 | 3.5 | 2.05 s | 0 |
| `fixed-load` backlog 50 | 5.7 | 5.6 | 8.49 s | 0 |
| `fixed-load` backlog 100 | 8.7 | **8.5** | 10.23 s | 0 |
| `linear-rate` 5→40 | 9.2 | 9.2 | 23.97 s | 782 (past the knee) |

The knee is at ~8.5–9.2 TPS, where latency climbs sharply and the 60 s gateway
commit deadline begins firing.

**Correction to the reported unit.** Each Caliper "transaction" in
`benchmark/workload/gps_log.js` and `dcs_submit.js` is actually **three chained,
sequentially awaited chaincode calls** (`CreateDelivery` → `SetInFlight` →
`LogGPS`). Real ledger throughput is therefore **3× the printed TPS**, making
the measured UOC ceiling **~25 ledger tx/s** against a published ~4. The
chaining also embeds the same closed-loop dependency as the Ethereum harness.

### 26.7 A real bottleneck that did surface — the Bloom filter hot key

Unlike the oracle, this one is genuine. `DCSContract:AddUAVToBloom`
read-modify-writes a **single global ledger key**:

```go
// chaincode/dcba-uoc/dcs_scoring.go:92
func bloomKey() string { return "BLOOM_FILTER" }
```

Every call does `GetState("BLOOM_FILTER")` → mutate bits →
`PutState("BLOOM_FILTER")`. Under Fabric's MVCC read-set validation, concurrent
writers to one key mean **at most one commits per block**; the rest fail with
`MVCC_READ_CONFLICT`.

Observed: at 2 workers this was survivable (the retry-with-jitter in
`dcs_submit.js` absorbed it). At **8 workers the round never completed** —
every attempt conflicted, and Caliper aborted with repeated 60 s
`DEADLINE_EXCEEDED`.

**Impact:** UAV onboarding is capped at **1 transaction per block regardless of
node count** — a true architectural serialisation point. It affects onboarding
only (`SubmitScore` merely *reads* the filter), so it does not cap steady-state
GPS/scoring throughput, but it does mean fleet registration cannot be
parallelised.

**Fix:** shard the filter, e.g. `BLOOM_FILTER_<shard>` with
`shard = hash(uavID) % N`. Writers then contend only within a shard, and
`bloomCheck` reads the one shard the UAV maps to.

**Also note:** the orderer runs test-network defaults —
`BatchTimeout: 2s`, `MaxMessageCount: 10`. Ten transactions per block is a
development setting; production Fabric commonly uses ~500.

### 26.8 Reproducing

```bash
cd Blockchain/network-multinode/ethereum
./start-cluster.sh 5

node tps-experiment.js baseline 5 15     # E1 — reproduces 0.23 tx/s
node tps-experiment.js pollfix  5 15     # E2 — isolates the polling artifact
node tps-experiment.js openloop 5 40 50  # E3 — 148 tx/s
node tps-experiment.js oracle   5 10     # E4 — oracle cost breakdown

./stop-cluster.sh 5
```

```bash
# Fabric: bring up the network and deploy the chaincode first (§16), then
cd Blockchain
npx caliper launch manager --caliper-workspace . \
  --caliper-networkconfig benchmark/network.yaml \
  --caliper-benchconfig benchmark/benchmark-gps-saturate.yaml \
  --caliper-flow-only-test --caliper-fabric-gateway-enabled
```

### 26.9 Summary

| Claim | Verdict |
| ----- | ------- |
| The Oracle Bridge is the TPS bottleneck | ❌ **False** — issues zero transactions, 0.77% of end-to-end time |
| A distributed oracle would increase TPS | ❌ **No** — Amdahl ceiling is 1.008× (<1%), and quorum overhead would likely make it worse |
| Adding nodes should have increased TPS | ❌ Not with that harness — throughput was pinned to 1÷latency |
| The real Ethereum limiter | ✅ Serial closed-loop benchmark + 4 s ethers polling interval |
| The real Fabric limiter | ✅ `fixed-rate tps: 5` driver cap + 3-chained-call workload unit |
| A genuine architectural bottleneck | ✅ The `"BLOOM_FILTER"` single-key hotspot (onboarding only) |
| Achieved improvement | ✅ PDC **0.23 → 148 tx/s (643×)**; UOC **3.5 → 8.5 TPS (~25 ledger tx/s)** |

> **Superseded in part by [§27](#27-saturation-sweep-composite-key-fix-and-oracle-quorum).**
> §26's conclusions about the oracle were confirmed by direct measurement. But
> its UOC ceiling of 8.5 TPS was still a harness reading, and it identified
> `BLOOM_FILTER` as the only architectural hotspot. §27 found **two more, both
> on the operational hot path** (`LogGPS` and `SubmitScore`), fixed them, and
> measured the UOC at **170 TPS**.

---

## 27. Saturation Sweep, Composite-Key Fix, and Oracle Quorum

Experiment date **2026-08-02** (later session). Full report, method, threats to
validity, and every raw log: **[`New_Approach/EXPERIMENT_REPORT.md`](New_Approach/EXPERIMENT_REPORT.md)**
and `New_Approach/results/`.

Environment: Fabric v3.1.4 `test-network` (1 orderer + 2 peers, channel
`dcbachannel`), Go 1.21.13, Node v20.20.2, Docker, single host.

### 27.1 What was tested

Three experiments, run in the order of expected payoff:

| | Experiment | Question | Moves TPS? |
| --- | ---------- | -------- | ---------- |
| **A** | Saturation sweep | What is the actual ceiling, as opposed to the harness cap? | **Yes, large** |
| **C** | Composite-key chaincode fix | Is the remaining ceiling architectural? | **Yes** |
| **B** | Distributed oracle quorum | Does replicating SC-7 help, and what does it buy? | **No — availability and security only** |

### 27.2 Experiment A — the real Fabric ceiling

The baseline was first reproduced exactly, to anchor everything that follows:
running the untouched `benchmark/benchmark.yaml` gave **3.2 / 3.4 TPS at
1.49–1.59 s**, matching the published Table VII (3.25 TPS, 1.55 s).

Then the harness cap and the orderer configuration were varied **separately**,
so their contributions could be told apart:

| Offered load | Default orderer (2 s / 10 msgs) | **Tuned orderer (500 ms / 500 msgs)** |
| ------------ | ------------------------------- | ------------------------------------- |
| 25 TPS | 17.5 TPS, 10.24 s | **24.45 TPS, 1.25 s** |
| 50 TPS | 17.6 TPS, 516 failures | **48.13 TPS, 0 failures** |
| 100 TPS | orderer `UNAVAILABLE`, 1555 failures | **94.00 TPS, 0 failures, 1.76 s** |
| 200 TPS | round failed | 27.74 TPS @ 38.5% success |
| 400 TPS | round failed | 71.71 TPS @ 36.5% success |

- Fixing only the harness lifts throughput from 3.4 to ~17.5 TPS.
- A demo-tuned orderer then becomes the wall — at 100 TPS it returns
  `SubmitError: 14 UNAVAILABLE / DeadlineExceeded` and the resulting backlog
  starved the setup phase of four later rounds.
- With the orderer tuned, throughput tracks offered load **1:1 with zero
  failures up to 100 TPS**. The knee is between 100 and 200 TPS.

**What fails at the knee** — error classification across the whole tuned run:

| Failure | Count | Meaning |
| ------- | ----- | ------- |
| `status code: 11` | 2,747 | **MVCC_READ_CONFLICT** — two writes to one key in one block |
| `EndorseError: 10 ABORTED` | 1,486 | endorsement aborted, same key contention |
| `SubmitError: 14 UNAVAILABLE` | 148 | orderer saturation |

**95% of failures are key contention, not consensus.** Adding orderers or peers
cannot fix that — which is what Experiment C addresses.

### 27.3 Experiment C — the composite-key fix

Two functions did a read-modify-write of a single shared key on the operational
hot path. Every write to the same key inside one block is an MVCC conflict, so
throughput was capped at roughly **one write per key per block regardless of
cluster size**, and the growing in-record array made work O(n²) per delivery.

| Function | Before (ccv 2.1) | After (ccv 3.0) |
| -------- | ---------------- | --------------- |
| `LogGPS` | read-modify-write `DEL_<orderID>`, append to `GPSLogs[]` | `PutState(GPS~<orderID>~<seq>)` — one key per point |
| `SubmitScore` | read-modify-write `ROUND_<id>`, append to `Submissions[]` | `PutState(SUB~<roundID>~<uavID>)` |
| duplicate check | linear scan of `round.Submissions` | O(1) point read of the submission's own key |
| `CloseRound` | arg max over `round.Submissions` | arg max over range query — **semantics unchanged** |
| audit trail | read `d.GPSLogs` | new `GetGPSLog` / `GetGPSCount` via range query |

Algorithm 1 is untouched: `SUBMITSCORE` still writes only its own submission and
`CLOSEROUND` still takes the arg max over the round's submissions. Only the
storage layout changed. Verified functionally before benchmarking —
`GetGPSLog` returns all points in sequence order and `GetGPSCount` agrees.

**GPS hot path, same sweep, both chaincode versions:**

| Offered | ccv 2.1 committed / success | **ccv 3.0 committed / success** | Latency 2.1 → 3.0 |
| ------- | --------------------------- | ------------------------------- | ------------------ |
| 25 TPS | 24.45 / 100% | 23.37 / 100% | 1.25 → 1.69 s |
| 100 TPS | 94.00 / 100% | 93.51 / 100% | 1.76 → 1.55 s |
| 200 TPS | 27.74 / **38.5%** | **169.57 / 100%** | 15.57 → 3.21 s |
| 400 TPS | 71.71 / **36.5%** | **153.53 / 100%** | 5.26 → 8.73 s |

**Every timed round on ccv 3.0 committed 100% of its transactions — zero
failures at any offered load.** Below 100 TPS the two are equivalent (the fix
costs nothing when there is no contention); at 200 TPS it is the difference
between a working system and a failing one.

**Contended DCS round — the strongest result.** The shipped DCS workload spreads
submissions across 64 round keys, which removes the very contention the fix
targets, so a new workload (`benchmark/workload/dcs_submit_hotround.js`)
reproduces the real scenario: ~96 registered UAVs bidding for one order in one
scoring round, every `(round, uav)` pair unique.

| Offered | ccv 2.1 | **ccv 3.0** | Gain |
| ------- | ------- | ----------- | ---- |
| 25 TPS | 0.87 TPS @ **3.7%** success | **23.62 TPS @ 100%** | 27× |
| 50 TPS | 0.96 TPS @ **2.1%** success | **45.50 TPS @ 100%** | 47× |
| 100 TPS | 1.23 TPS @ **1.4%** success | **89.71 TPS @ 100%** | **73×** |

Under ccv 2.1 the contended round commits ~1 submission per second *regardless
of offered load* — exactly the predicted one-write-per-key-per-block limit, with
96–99% of bids rejected as MVCC conflicts. Under composite keys, **not one MVCC
conflict occurred anywhere in the patched run**.

Deploy with **both** flags — bumping only the version silently reuses the old
sequence:

```bash
./network.sh deployCC -ccn dcba-uoc -ccp <repo>/Blockchain/chaincode/dcba-uoc \
  -ccl go -c dcbachannel -ccv 3.0 -ccs 3
```

> **Breaking change:** `LogGPS(orderID, seq, ipfsHash)` — `seq` is the **second**
> argument. Any existing client must be updated. `benchmark/workload/gps_log.js`
> and `gps_log_single.js` are 2-argument and work only against ccv ≤ 2.1;
> `gps_log_single_seq.js` is the ccv 3.0 version. The Solidity `SC6` was not
> mirrored, so `test/SC6.test.js` is unchanged and the suite stays at 112 passing.

### 27.4 WAN-delay sweep — Table VII rebuilt

Table VII's structure preserved (0/50/100/150 ms injected via
`network-multinode/fabric/apply-latency.sh`) but taken at **100 TPS offered
load** instead of `fixed-rate tps: 5`, so each row measures the network rather
than the rate limiter. Chaincode ccv 3.0.

| Delay | GPS committed TPS | GPS success | GPS avg latency | Contended DCS committed TPS | DCS success |
| ----- | ----------------- | ----------- | --------------- | --------------------------- | ----------- |
| 0 ms | **86.78** | 100% | 2.52 s | **83.06** | 100% |
| 50 ms | **78.13** | 100% | 4.04 s | **80.49** | 100% |
| 100 ms | **59.01** | 93.5% | 7.98 s | **53.36** | 99.4% |
| 150 ms | **22.55** | 43.9% | 12.57 s | **30.59** | 67.3% |

The original Table VII showed throughput *rising* slightly with added delay —
the signature of measuring a rate limiter rather than a network. These curves
degrade monotonically, as a real system should.

- **0 → 50 ms is nearly free** (−10% GPS): a metropolitan deployment across
  Dhaka sits comfortably inside the envelope.
- **150 ms is past the cliff.** Every failure at 100 ms and 150 ms is
  `UNAVAILABLE / DeadlineExceeded` (140 and 1,646 respectively) — **zero MVCC
  conflicts at any delay**. The composite-key fix holds under WAN conditions;
  what binds is consensus round-trip exceeding the client's submission deadline,
  a tunable rather than an architectural cap.

### 27.5 Experiment B — distributed oracle quorum

`SC7Q_OracleQuorum.sol` turns the single-process bridge into an M-of-N
attestation quorum: N replicas independently observe `RecordAdded`, re-verify
against SC-7, and post attestations. N = 3, M = 2, K = 200 prescriptions.

| Scenario | Replicas alive | Quorum satisfiable | Certified | p50 quorum latency |
| -------- | -------------- | ------------------ | --------- | ------------------ |
| Healthy | 3 of 3 | yes | **200 / 200** | 6,845 ms |
| One replica killed | 2 of 3 | yes | **200 / 200** | 6,284 ms |
| Two replicas killed | 1 of 3 | **no** | **0 / 40** | — |

**Certification survived the loss of one of three replicas with zero missed
attestations, and stalled completely on the loss of a second.** The measured
fault-tolerance boundary is exactly `N − M = 1`, against `N − M = 0` for
`oracle/bridge.js`, which halts on any failure.

| Measure | Value |
| ------- | ----- |
| UOC transactions per delivery (1 Hz GPS × 20 min + lifecycle) | 1,204 |
| Oracle relays per delivery | 1 |
| **Oracle share of system transaction volume** | **0.083%** |
| Oracle transactions on the Fabric UOC write path | **0** |
| Attestation writes per relay | N = 3 |
| Simultaneous replica failures survived | N − M = 1 |

This confirms §26's conclusion by direct measurement: the oracle cannot be the
UOC bottleneck. What replication buys is **availability and trust
decentralisation** — removal of the single point of failure, plus (via
`SC7Q.attest`'s on-chain `sc7.checkHash(rxHash) != 0` guard) the first actual
verification that an `rxHash` reaching the UOC was ever issued by the PDC.
`chaincode/dcba-uoc/delivery_orders.go` accepts `rxHash` as an unverified string
today. **Frame it as a security and availability contribution, not a performance
one.**

Note the 2-of-3 run was marginally *faster* than the healthy 3-of-3 run
(21.35 vs 19.38 certifications/s): with one replica down there are two
attestation transactions per relay instead of three. Replication costs
throughput; it does not add it.

### 27.6 Three defects found in the oracle tooling

None of the oracle numbers above were obtainable as originally delivered.

1. **`bench-oracle.js` cannot run against a default Hardhat node.** It submits
   K prescriptions concurrently with explicit nonces; automining rejects this
   outright (`Nonce too high … transactions can't be queued when automining`).
   Fixed with opt-in interval mining, gated so the test suite is unaffected:

   ```js
   // hardhat.config.js
   hardhat: process.env.DCBA_INTERVAL_MINING === "1"
     ? { mining: { auto: false, interval: 1000 } } : {},
   ```

   `DCBA_INTERVAL_MINING=1 npx hardhat node` also gives ~1 s blocks, which makes
   the latency figures meaningful. `npx hardhat test` still reports 112 passing.

2. **`bridge-distributed.js` has no nonce management.** With 200 events arriving
   at once, ethers assigns the same pending nonce to many concurrent
   attestations from one replica wallet: **445 `replacement fee too low` + 116
   `nonce has already been used`**, exhausting the retry budget on 183–189 of
   each replica's 200 events. Only **5 of 200** prescriptions certified.

3. **`SC7Q.attest` has state-dependent gas cost.** The M-th attester of a hash
   additionally writes `certifiedAt[rxHash]` and emits `QuorumReached` — an
   extra cold SSTORE (~20k gas) that earlier attesters never pay. Every replica
   estimates gas concurrently against a pending state in which nothing is yet
   attested, so whichever replica turns out to be M-th at execution time is
   under-funded and reverts. Measured: **400 out-of-gas reverts = exactly the
   two non-first replicas × 200 prescriptions**; replica 0, always first, saw
   none.

   This is a contract-level hazard, not merely a client bug: **any** client
   relying on optimistic gas estimation will fail intermittently against SC7Q
   under concurrency. Mitigated in `oracle/bridge-distributed-fixed.js` by
   passing an explicit `gasLimit`, alongside monotonic per-replica nonce
   allocation.

### 27.7 A third shared-key hotspot, still open

`DCSContract.AddUAVToBloom` read-modify-writes the single `BLOOM_FILTER` key.
It is genuinely off the operational hot path (once per UAV, at onboarding, not
per round), but it serialises fleet registration and it broke the
`dcs-fixed-load` round in three separate runs before the retry budget was
raised. It is now the **last** shared-key write in the system and is the
obvious next target.

### 27.8 Reproducing

```bash
cd Blockchain
npm install
npx hardhat compile && npx hardhat test          # 8 contracts, 112 passing

# --- Experiments A / C (Fabric) ---
# tune configtx.yaml per §18, then:
cd $FABRIC_SAMPLES/test-network
./network.sh down && ./network.sh up createChannel -c dcbachannel
./network.sh deployCC -ccn dcba-uoc -ccp <repo>/Blockchain/chaincode/dcba-uoc \
    -ccl go -c dcbachannel -ccv 3.0 -ccs 3

cd <repo>/Blockchain
./benchmark/gen-network-yaml.sh
DCBA_RUN_TAG=$(date +%s) npx caliper launch manager --caliper-workspace . \
  --caliper-networkconfig benchmark/network.yaml \
  --caliper-benchconfig benchmark/benchmark-scale-v3.yaml \
  --caliper-flow-only-test --caliper-fabric-gateway-enabled

# contended DCS comparison, and the WAN sweep
#   --caliper-benchconfig benchmark/benchmark-dcs-hotround.yaml
./benchmark/run-wan-sweep.sh

# --- Experiment B (Ethereum PDC) — one command, includes both failover steps ---
./oracle/run-experiment-b-fixed.sh
```

### 27.9 Summary

| Claim | Verdict |
| ----- | ------- |
| The 3.4 TPS in Table VII is the system's capacity | ❌ **False** — it is the `fixed-rate tps: 5` cap plus a 3-invoke workload unit |
| A demo-default orderer is adequate for capacity testing | ❌ **No** — collapses at 100 TPS; `BatchTimeout 2s`/`MaxMessageCount 10` means a block can never fill before it times out |
| The remaining ceiling above ~100 TPS is environmental | ❌ **False** — 95% of failures are `MVCC_READ_CONFLICT` on `LogGPS` / `SubmitScore` |
| Composite keys remove that ceiling | ✅ **Yes** — 170 TPS at 100% success, zero MVCC conflicts, Algorithm 1 unchanged |
| DCS handles ~100 UAVs bidding in one round | ❌ Not before the fix — **1.4% success**; ✅ after — **100% at 89.7 TPS** |
| A distributed oracle raises UOC TPS | ❌ **No** — 0.083% of tx volume, **zero** transactions on the Fabric write path |
| A distributed oracle is still worth having | ✅ **Yes** — measured `N−M = 1` fault tolerance, plus the first on-chain `rxHash` provenance check |
| Achieved improvement | ✅ GPS **3.4 → 170 TPS (~50×)**; contended DCS **1.2 → 89.7 TPS (73×)** |

---

*BUET M.Sc. Research Project — 2025–2026*
