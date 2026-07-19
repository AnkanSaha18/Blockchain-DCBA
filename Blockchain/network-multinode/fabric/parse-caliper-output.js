#!/usr/bin/env node
// Parses Caliper's plain-text summary table (piped in on stdin) into JSON.
// Usage: npx caliper launch ... 2>&1 | node parse-caliper-output.js <label> <nodeCount> <latencyMs> > out.json
import { writeFileSync } from "fs";

const label = process.argv[2] || "run";
const nodeCount = parseInt(process.argv[3] || "0", 10);
const latencyMs = parseInt(process.argv[4] || "0", 10);

let input = "";
process.stdin.on("data", d => input += d);
process.stdin.on("end", () => {
  const lines = input.split("\n");
  const rows = [];
  for (const line of lines) {
    // Match a data row like: | DCS-Score-Submission | 60 | 0 | 4.7 | 2.91 | 0.51 | 1.59 | 3.9 |
    const m = line.match(/^\|\s*([A-Za-z][\w-]*)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*$/);
    if (m) {
      rows.push({
        name: m[1],
        succ: parseInt(m[2], 10),
        fail: parseInt(m[3], 10),
        sendRateTps: parseFloat(m[4]),
        maxLatencySec: parseFloat(m[5]),
        minLatencySec: parseFloat(m[6]),
        avgLatencySec: parseFloat(m[7]),
        throughputTps: parseFloat(m[8]),
      });
    }
  }
  // De-duplicate: the same summary table is printed once per-round and once in the final "All test results" block.
  const seen = new Set();
  const unique = rows.filter(r => {
    const key = r.name;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const result = {
    label,
    nodeCount,
    injectedLatencyMs: latencyMs,
    timestamp: new Date().toISOString(),
    rounds: unique,
  };
  console.log(JSON.stringify(result, null, 2));
  if (process.env.SAVE_PATH) {
    writeFileSync(process.env.SAVE_PATH, JSON.stringify(result, null, 2));
  }
});
