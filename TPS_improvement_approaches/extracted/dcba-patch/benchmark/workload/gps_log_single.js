'use strict';

// GPS logging workload — ONE chaincode invoke per Caliper transaction.
//
// Why this file exists:
//   The original gps_log.js awaits THREE sequential invokes
//   (CreateDelivery -> SetInFlight -> LogGPS) inside a single
//   submitTransaction(). Caliper counts that as 1 transaction, so reported TPS
//   understates actual chaincode throughput by 3x, AND the sequential awaits
//   stall the worker so the harness cannot reach its own configured send rate.
//
//   In the real system LogGPS is the hot path: 1 write/second/UAV, while
//   CreateDelivery/SetInFlight happen once per delivery (~1 per 1200 GPS logs).
//   Benchmarking them 1:1:1 is not representative of production load.
//
//   Here the delivery records are created ONCE during init (untimed), and the
//   timed round issues only LogGPS — matching the deployment profile.

import { WorkloadModuleBase } from '@hyperledger/caliper-core';

class GPSSingleWorkload extends WorkloadModuleBase {
    constructor() {
        super();
        this.txCounter = 0;
        this.workerIndex = 0;
        this.orderPool = [];
    }

    async initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext) {
        await super.initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext);
        this.workerIndex = workerIndex;

        // Pre-create the deliveries this worker will log GPS against.
        // Untimed setup, exactly as UAV onboarding is in dcs_submit.js.
        const poolSize = 32;
        const slaDeadline = String(Math.floor(Date.now() / 1000) + 86400);

        for (let i = 0; i < poolSize; i++) {
            const orderId = `gps-w${this.workerIndex}-r${roundIndex}-${i}-${Date.now()}`;
            await this._invokeWithRetry('LifecycleContract:CreateDelivery',
                [orderId, `uav-${this.workerIndex}-${i}`, `patient-${i}`, slaDeadline]);
            await this._invokeWithRetry('LifecycleContract:SetInFlight', [orderId]);
            this.orderPool.push(orderId);
        }
    }

    async _invokeWithRetry(fn, args, maxAttempts = 6) {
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
            await new Promise(r => setTimeout(r, 120 + Math.random() * 300));
        }
        throw new Error(`setup invoke failed after ${maxAttempts} attempts: ${fn}`);
    }

    // Exactly one invoke. Caliper TPS == chaincode TPS.
    async submitTransaction() {
        this.txCounter++;
        const orderId = this.orderPool[this.txCounter % this.orderPool.length];
        const ipfsHash = `QmGPS${this.workerIndex}x${this.txCounter}Dhaka238103904125`;

        return this.sutAdapter.sendRequests({
            contractId: 'dcba-uoc',
            contractFunction: 'LifecycleContract:LogGPS',
            contractArguments: [orderId, ipfsHash],
            invokerIdentity: 'Admin@org1',
            readOnly: false
        });
    }
}

export function createWorkloadModule() {
    return new GPSSingleWorkload();
}
