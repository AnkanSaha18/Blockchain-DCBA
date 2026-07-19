#!/usr/bin/env python3
"""
DCBA Fleet Simulator — distributed / WAN variant of fleet_sim.py.

fleet_sim.py measures pure DCS computation time assuming every UAV and the
drone station are co-located (same host, ~0 network latency). This variant
adds a per-UAV network-transmission delay before the score is reported,
emulating a UAV fleet and drone station distributed across a WAN (matching
the tc-netem WAN delays used in the Ethereum/Fabric multi-node benchmarks —
0/50/100/150ms). Because all UAVs transmit concurrently, the added wall-clock
cost per round is ~one network hop (not n_uavs hops), same as a real
broadcast/gather over independent links.
"""
import threading
import time
import json
import random
import hashlib

def compute_dcs_score(uav_id_str):
    h = int(hashlib.md5(uav_id_str.encode()).hexdigest(), 16)
    random.seed(h)
    speed   = random.randint(60, 100)
    payload = random.randint(50, 100)
    battery = random.randint(40, 100)
    cpu     = random.randint(50, 95)
    ram     = random.randint(50, 95)
    return (speed*30 + payload*25 + battery*20 + cpu*15 + ram*10) // 100

def run_fleet(n_uavs, latency_ms):
    scores = {}
    lock = threading.Lock()

    def uav_task(uav_id):
        # Simulated one-way network transmission delay to the drone station,
        # with +/-10% jitter (real WAN links are not perfectly deterministic).
        if latency_ms > 0:
            jitter = latency_ms * random.uniform(-0.1, 0.1)
            time.sleep(max(0, (latency_ms + jitter)) / 1000.0)
        score = compute_dcs_score(uav_id)
        with lock:
            scores[uav_id] = score

    t_start = time.time()

    threads = [threading.Thread(target=uav_task, args=(f"uav-{i:03d}",)) for i in range(1, n_uavs + 1)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    elapsed_ms = (time.time() - t_start) * 1000
    winner = max(scores, key=scores.get)
    return elapsed_ms, winner, scores[winner]

if __name__ == "__main__":
    fleet_sizes = [10, 25, 50, 75, 100]
    latencies_ms = [0, 50, 100, 150]
    results = {}

    print("="*60)
    print("DCBA Multi-Node DCS Scalability — WAN latency sweep")
    print("="*60)

    for latency in latencies_ms:
        results[str(latency)] = {}
        for n in fleet_sizes:
            ms, winner, score = run_fleet(n, latency)
            results[str(latency)][str(n)] = round(ms, 2)
            print(f"  latency={latency:3d}ms  fleet={n:3d}  round_time={ms:8.2f}ms  winner={winner} score={score}")
            time.sleep(0.2)

    with open("simulation/multinode_scalability_results.json", "w") as f:
        json.dump(results, f, indent=2)
    print("\nSaved -> simulation/multinode_scalability_results.json")
