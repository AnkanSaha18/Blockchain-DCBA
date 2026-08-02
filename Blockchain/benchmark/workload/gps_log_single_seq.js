'use strict';

// GPS logging workload for the COMPOSITE-KEY chaincode (Experiment C, ccv 3.0).
//
// Identical to gps_log_single.js except for the LogGPS signature:
//   v2.0 (read-modify-write) : LogGPS(orderID, ipfsHash)
//   v3.0 (composite key)     : LogGPS(orderID, seq, ipfsHash)
//
// `seq` is the per-order monotonic sequence number the UAV supplies. It becomes
// the second component of the composite key GPS~<orderID>~<seq>, so every GPS
// point lands on its own key and concurrent writes to one order no longer
// collide. txCounter is unique within a worker, and each worker owns a disjoint
// order pool, so (orderID, seq) is globally unique here.

import { WorkloadModuleBase } from '@hyperledger/caliper-core';

class GPSSeqWorkload extends WorkloadModuleBase {
    constructor() {
        super();
        this.txCounter = 0;
        this.workerIndex = 0;
        this.orderPool = [];
    }

    async initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext) {
        await super.initializeWorkloadModule(workerIndex, totalWorkers, roundIndex, roundArguments, sutAdapter, sutContext);
        this.workerIndex = workerIndex;

        const poolSize = 32;
        const slaDeadline = String(Math.floor(Date.now() / 1000) + 86400);

        for (let i = 0; i < poolSize; i++) {
            const orderId = `gpsq-w${this.workerIndex}-r${roundIndex}-${i}-${Date.now()}`;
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

    async submitTransaction() {
        const seq = this.txCounter++;
        const orderId = this.orderPool[seq % this.orderPool.length];
        const ipfsHash = `QmGPS${this.workerIndex}x${seq}Dhaka238103904125`;

        return this.sutAdapter.sendRequests({
            contractId: 'dcba-uoc',
            contractFunction: 'LifecycleContract:LogGPS',
            contractArguments: [orderId, String(seq), ipfsHash],
            invokerIdentity: 'Admin@org1',
            readOnly: false
        });
    }
}

export function createWorkloadModule() {
    return new GPSSeqWorkload();
}
