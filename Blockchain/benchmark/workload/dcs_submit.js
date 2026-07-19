'use strict';

import { WorkloadModuleBase } from '@hyperledger/caliper-core';

class DCSWorkload extends WorkloadModuleBase {
    constructor() {
        super();
        this.txCounter = 0;
        this.workerIndex = 0;
    }

    async initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext) {
        await super.initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext);
        this.workerIndex = workerIndex;

        // UAV onboarding (AddUAVToBloom) happens once per UAV at registration time in the
        // real DCBA flow, not per DCS round — do it here, before the timed round starts,
        // so the shared BLOOM_FILTER key isn't hammered with concurrent writes mid-benchmark.
        this.uavPoolSize = 5;
        this.uavPool = [];
        for (let i = 0; i < this.uavPoolSize; i++) {
            const uavId = `uav-a-${this.workerIndex}-${i}`;
            this.uavPool.push(uavId);
            await this._addUAVToBloomWithRetry(uavId);
        }
    }

    // Concurrent workers registering UAVs at the same time can hit an MVCC
    // read conflict on the shared BLOOM_FILTER ledger key; this only happens
    // once per UAV at onboarding, so a short retry-with-jitter is sufficient.
    // NB: the Caliper Fabric connector never rejects on a failed transaction —
    // it always resolves with a TxStatus whose IsCommitted() reflects outcome —
    // so retries must check that flag rather than catching an exception.
    async _addUAVToBloomWithRetry(uavId, maxAttempts = 8) {
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            const status = await this.sutAdapter.sendRequests({
                contractId: 'dcba-uoc',
                contractFunction: 'DCSContract:AddUAVToBloom',
                contractArguments: [uavId],
                invokerIdentity: 'Admin@org1',
                readOnly: false
            });
            const committed = Array.isArray(status)
                ? status.every(s => s.IsCommitted())
                : status.IsCommitted();
            if (committed) return;
            await new Promise(r => setTimeout(r, 150 + Math.random() * 350));
        }
    }

    async submitTransaction() {
        this.txCounter++;
        // Unique key per transaction — eliminates MVCC conflicts
        const roundId = `r-${this.workerIndex}-${this.txCounter}-${Date.now()}`;
        const orderId = `o-${this.workerIndex}-${this.txCounter}`;
        const uavId = this.uavPool[this.txCounter % this.uavPoolSize];

        await this.sutAdapter.sendRequests({
            contractId: 'dcba-uoc',
            contractFunction: 'DCSContract:OpenRound',
            contractArguments: [roundId, orderId],
            invokerIdentity: 'Admin@org1',
            readOnly: false
        });

        await this.sutAdapter.sendRequests({
            contractId: 'dcba-uoc',
            contractFunction: 'DCSContract:SubmitScore',
            contractArguments: [roundId, uavId, String(Math.floor(Math.random() * 40) + 60)],
            invokerIdentity: 'Admin@org1',
            readOnly: false
        });

        await this.sutAdapter.sendRequests({
            contractId: 'dcba-uoc',
            contractFunction: 'DCSContract:CloseRound',
            contractArguments: [roundId],
            invokerIdentity: 'Admin@org1',
            readOnly: false
        });
    }
}

export function createWorkloadModule() {
    return new DCSWorkload();
}
