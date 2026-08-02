'use strict';

// DCS workload — ONE chaincode invoke (SubmitScore) per Caliper transaction.
//
// Correctness constraints taken from chaincode/dcba-uoc/dcs_scoring.go:
//   - SubmitScore(roundID, uavID, score) requires the round to EXIST and be OPEN
//   - a UAV may submit at most ONCE per round (duplicate check)
//   - SubmitScore does read-modify-write on roundKey(roundID)
//
// The last point is the important one: two concurrent SubmitScore calls against
// the SAME roundID are an MVCC read-write conflict and one of them will fail
// validation. So the timed phase must spread writes across many distinct round
// keys, otherwise the benchmark measures conflict-retry behaviour rather than
// throughput. Here we pre-open R rounds and register U UAVs, giving R*U unique
// (round, uav) pairs to cycle through without ever repeating.

import { WorkloadModuleBase } from '@hyperledger/caliper-core';

const ROUNDS_PER_WORKER = 64;
const UAVS_PER_WORKER   = 32;   // -> 2048 unique (round, uav) pairs per worker

class DCSSingleWorkload extends WorkloadModuleBase {
    constructor() {
        super();
        this.txCounter = 0;
        this.workerIndex = 0;
        this.roundPool = [];
        this.uavPool = [];
    }

    async initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext) {
        await super.initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext);
        this.workerIndex = workerIndex;
        const stamp = Date.now();

        // UAV onboarding writes the shared BLOOM_FILTER key -> serialise with retry.
        for (let i = 0; i < UAVS_PER_WORKER; i++) {
            const uavId = `uav-s${workerIndex}-${roundIndex}-${i}`;
            this.uavPool.push(uavId);
            await this._invokeWithRetry('DCSContract:AddUAVToBloom', [uavId]);
        }

        // Pre-open the round pool (untimed setup).
        for (let i = 0; i < ROUNDS_PER_WORKER; i++) {
            const roundId = `rs-w${workerIndex}-r${roundIndex}-${i}-${stamp}`;
            await this._invokeWithRetry('DCSContract:OpenRound',
                [roundId, `ord-w${workerIndex}-${i}-${stamp}`]);
            this.roundPool.push(roundId);
        }
    }

    // AddUAVToBloom writes the single shared BLOOM_FILTER key, so with 16
    // workers onboarding concurrently only one succeeds per block and the rest
    // are MVCC-rejected. 8 attempts was not enough to drain 512 onboardings;
    // raised here so the untimed setup completes. (The Bloom write is a real
    // hotspot but it is off the hot path — once per UAV, not once per round.)
    async _invokeWithRetry(fn, args, maxAttempts = 40) {
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            const status = await this.sutAdapter.sendRequests({
                contractId: 'dcba-uoc',
                contractFunction: fn,
                contractArguments: args,
                invokerIdentity: 'Admin@org1',
                readOnly: false
            });
            const committed = Array.isArray(status)
                ? status.every(s => s.IsCommitted())
                : status.IsCommitted();
            if (committed) return;
            await new Promise(r => setTimeout(r, 150 + Math.random() * 1200));
        }
        throw new Error(`setup invoke failed after ${maxAttempts} attempts: ${fn}`);
    }

    async submitTransaction() {
        const i = this.txCounter++;
        // Unique (round, uav) pair per transaction: no duplicate-submission
        // rejection, and writes are spread across ROUNDS_PER_WORKER keys.
        const roundId = this.roundPool[i % ROUNDS_PER_WORKER];
        const uavId   = this.uavPool[Math.floor(i / ROUNDS_PER_WORKER) % UAVS_PER_WORKER];
        const score   = String(Math.floor(Math.random() * 40) + 60);

        return this.sutAdapter.sendRequests({
            contractId: 'dcba-uoc',
            contractFunction: 'DCSContract:SubmitScore',
            contractArguments: [roundId, uavId, score],
            invokerIdentity: 'Admin@org1',
            readOnly: false
        });
    }
}

export function createWorkloadModule() {
    return new DCSSingleWorkload();
}
