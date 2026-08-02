#!/usr/bin/env node
/**
 * Caliper's "Throughput (TPS)" column counts EVERY transaction it sent during
 * the round, including ones the peers rejected. Under MVCC contention that is
 * badly misleading: a round where 578 of 600 submissions were rejected still
 * reports ~24 TPS.
 *
 * This reads a Caliper run log and reports, per round, the COMMITTED rate:
 *     committed TPS = Succ / round duration
 * which is the number that belongs in the paper.
 *
 * Usage: node network-multinode/parse-committed-tps.js <caliper-run.log> [...]
 */
import { readFileSync } from 'fs';

const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');

function parse(file) {
    const text = strip(readFileSync(file, 'utf8'));

    // "Finished round 1 (gps-rate-025) in 40.573 seconds"
    const durations = new Map();
    for (const m of text.matchAll(/Finished round \d+ \(([^)]+)\) in ([\d.]+) seconds/g)) {
        durations.set(m[1], parseFloat(m[2]));
    }

    // Summary table rows: | name | succ | fail | sendRate | max | min | avg | tps |
    // Caliper reprints the results table after every round, so the same label
    // appears many times. Key by label and keep the last (complete) reading.
    const rows = new Map();
    for (const line of text.split('\n')) {
        const m = line.match(/^\|\s*([\w-]+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|$/);
        if (!m) continue;
        const [, label, succ, fail, sendRate, , , avgLat, caliperTps] = m;
        rows.set(label, {
            label,
            succ: +succ,
            fail: +fail,
            sendRate: +sendRate,
            avgLat: +avgLat,
            caliperTps: +caliperTps,
            duration: durations.get(label) ?? null,
        });
    }
    return [...rows.values()];
}

const files = process.argv.slice(2);
if (!files.length) { console.error('usage: parse-committed-tps.js <log> [...]'); process.exit(1); }

for (const f of files) {
    const rows = parse(f);
    console.log(`\n### ${f.split('/').pop()}`);
    console.log('| Round | Succ | Fail | Success % | Offered TPS | Caliper TPS | Committed TPS | Avg lat (s) |');
    console.log('|---|---|---|---|---|---|---|---|');
    for (const r of rows) {
        const total = r.succ + r.fail;
        const pct = total ? (100 * r.succ / total).toFixed(1) : '—';
        const committed = r.duration ? (r.succ / r.duration).toFixed(2) : '—';
        console.log(`| ${r.label} | ${r.succ} | ${r.fail} | ${pct}% | ${r.sendRate} | ${r.caliperTps} | **${committed}** | ${r.avgLat} |`);
    }
}
