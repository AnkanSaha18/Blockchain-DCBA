'use strict';

// DCS workload — the CONTENDED case that Algorithm 1 actually describes.
//
// WHY THIS EXISTS
// ---------------
// dcs_submit_single.js deliberately spreads submissions across 64 distinct
// round keys per worker, "otherwise the benchmark measures conflict-retry
// behaviour rather than throughput". That is a reasonable way to measure raw
// invoke cost — but it engineers away the exact contention that the composite
// key patch exists to remove, so it cannot show whether the patch helps.
//
// The deployment scenario in Section IV (DCS) is: ~100 registered UAVs bid for
// ONE delivery order, in ONE scoring round, at the same time. Under the ccv2
// storage layout every one of those bids is a read-modify-write of
// roundKey(roundID), so they are mutually MVCC-conflicting and serialise at
// one submission per block. Under the ccv3 layout each bid writes its own
// SUB~<roundID>~<uavID> key and they commit in parallel.
//
// This workload reproduces that: all workers march through a SHARED round pool
// in lockstep, so at any moment every in-flight submission targets the same
// round. Every (round, uav) pair is still unique, so nothing is rejected as a
// duplicate — any failure observed is genuine key contention.

import { WorkloadModuleBase } from '@hyperledger/caliper-core';

const UAVS_PER_WORKER = 12;   // x8 workers = 96 UAVs ~ the n=100 the Bloom filter is sized for
const SHARED_ROUNDS   = 24;   // 24 x 96 = 2304 unique (round, uav) pairs

class DCSHotRoundWorkload extends WorkloadModuleBase {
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

        // Deterministic names: every worker derives the SAME round pool and the
        // SAME global UAV roster without needing to coordinate at runtime.
        // roundIndex keeps pools disjoint between rounds of the same run, and
        // DCBA_RUN_TAG keeps them disjoint between runs — round IDs persist in
        // the ledger, so a fixed name makes OpenRound fail with "already
        // exists" on the second run against the same network. Export
        // DCBA_RUN_TAG=$(date +%s) before launching Caliper.
        const runTag = process.env.DCBA_RUN_TAG || 'norun';
        const tag = `hr${runTag}-${roundIndex}`;
        for (let i = 0; i < SHARED_ROUNDS; i++) this.roundPool.push(`${tag}-round-${i}`);
        for (let i = 0; i < UAVS_PER_WORKER; i++) this.uavPool.push(`${tag}-uav-w${workerIndex}-${i}`);

        const allUavs = [];
        for (let w = 0; w < totalWorkers; w++) {
            for (let i = 0; i < UAVS_PER_WORKER; i++) allUavs.push(`${tag}-uav-w${w}-${i}`);
        }

        // Worker 0 alone does the shared setup. AddUAVToBloom writes the single
        // BLOOM_FILTER key once per UAV; RebuildBloomFilter installs the whole
        // roster in ONE write, which avoids 96 serialised writes to that key.
        if (workerIndex === 0) {
            await this._invokeWithRetry('DCSContract:RebuildBloomFilter', [JSON.stringify(allUavs)]);
            for (const roundId of this.roundPool) {
                await this._invokeWithRetry('DCSContract:OpenRound', [roundId, `ord-${roundId}`]);
            }
        } else {
            // Other workers wait for worker 0's setup to land before the timed
            // phase starts. Poll a round-existence proxy rather than sleeping a
            // fixed amount: OpenRound on an existing round returns an error, so
            // use the read-only GetRoundStats instead.
            const last = this.roundPool[this.roundPool.length - 1];
            for (let attempt = 0; attempt < 120; attempt++) {
                try {
                    const st = await this.sutAdapter.sendRequests({
                        contractId: 'dcba-uoc',
                        contractFunction: 'DCSContract:GetRoundStats',
                        contractArguments: [last],
                        invokerIdentity: 'Admin@org1',
                        readOnly: true
                    });
                    const ok = Array.isArray(st) ? st.every(s => s.IsCommitted()) : st.IsCommitted();
                    if (ok) return;
                } catch (_) { /* round not open yet */ }
                await new Promise(r => setTimeout(r, 500));
            }
            throw new Error('shared DCS round pool never became visible');
        }
    }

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
        // Lockstep: all workers are on the same round at the same time, so the
        // in-flight set is ~totalWorkers x UAVS_PER_WORKER bids on ONE round.
        const roundId = this.roundPool[Math.floor(i / UAVS_PER_WORKER) % SHARED_ROUNDS];
        const uavId   = this.uavPool[i % UAVS_PER_WORKER];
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
    return new DCSHotRoundWorkload();
}
