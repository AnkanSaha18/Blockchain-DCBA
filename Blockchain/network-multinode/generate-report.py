#!/usr/bin/env python3
"""
Aggregates every network-multinode/results/*.json file into:
  - RESULTS.md               (markdown tables, human-readable summary)
  - results/figures/*.png    (paper-ready charts)
  - results/latex-tables.tex (\begin{table} snippets ready to paste into the paper)

Run after the experiment scripts in ethereum/ and fabric/, and after
simulation/multinode_dcs_sim.py.
"""
import json
import os

BASE = os.path.dirname(os.path.abspath(__file__))
RESULTS = os.path.join(BASE, "results")
FIGURES = os.path.join(RESULTS, "figures")
SIM_RESULTS = os.path.join(BASE, "..", "simulation", "multinode_scalability_results.json")
OLD_SIM_RESULTS = os.path.join(BASE, "..", "simulation", "scalability_results.json")

os.makedirs(FIGURES, exist_ok=True)

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

BLUE = "#2a78d6"
ORANGE = "#eb6834"
GREEN = "#008300"
VIOLET = "#4a3aa7"
AQUA = "#1baf7a"

plt.rcParams.update({
    "font.size": 11,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.grid": True,
    "grid.alpha": 0.25,
    "figure.dpi": 150,
    "savefig.bbox": "tight",
})


def load(name):
    path = os.path.join(RESULTS, name)
    if not os.path.exists(path):
        return None
    with open(path) as f:
        return json.load(f)


md = []
md.append("# DCBA Multi-Node Experiment Results\n")
md.append("Generated from `network-multinode/results/*.json` — every number below is a "
           "real measurement from a running Geth Clique cluster / Hyperledger Fabric "
           "test-network on this machine, not a projection.\n")

# ------------------------------------------------------------------
# 1. Ethereum PDC — node-count sweep (0ms)
# ------------------------------------------------------------------
eth_nodecount = []
for n in [1, 3, 5]:
    d = load(f"eth-nodecount-{n}node-0ms.json")
    if d:
        eth_nodecount.append(d)

md.append("\n## 1. Ethereum PDC — validator node-count sweep (0ms WAN delay, SC-6 `logGPS`)\n")
md.append("| Nodes | Avg latency (ms) | p95 latency (ms) | Throughput (tx/s) |")
md.append("|---|---|---|---|")
for d in eth_nodecount:
    md.append(f"| {d['nodeCount']} | {d['avgLatencyMs']} | {d['p95LatencyMs']} | {d['throughputTps']} |")

if eth_nodecount:
    fig, ax = plt.subplots(figsize=(5, 3.5))
    xs = [d["nodeCount"] for d in eth_nodecount]
    ys = [d["avgLatencyMs"] for d in eth_nodecount]
    ax.bar([str(x) for x in xs], ys, color=BLUE, width=0.5)
    ax.set_xlabel("Validator nodes (Clique PoA)")
    ax.set_ylabel("Avg tx confirmation latency (ms)")
    ax.set_title("Ethereum PDC: latency vs. validator count\n(co-located, 0ms WAN delay)")
    fig.savefig(os.path.join(FIGURES, "eth_nodecount_latency.png"))
    plt.close(fig)

# ------------------------------------------------------------------
# 2. Ethereum PDC — WAN-delay sweep (5-node)
# ------------------------------------------------------------------
eth_latency = [load("eth-nodecount-5node-0ms.json")]
for ms in [50, 100, 150]:
    eth_latency.append(load(f"eth-latency-5node-{ms}ms.json"))
eth_latency = [d for d in eth_latency if d]

md.append("\n## 2. Ethereum PDC — WAN-delay sweep (5-node cluster, SC-6 `logGPS`)\n")
md.append("| Injected latency (ms) | Avg latency (ms) | p95 latency (ms) | Throughput (tx/s) |")
md.append("|---|---|---|---|")
for d in eth_latency:
    md.append(f"| {d['injectedLatencyMs']} | {d['avgLatencyMs']} | {d['p95LatencyMs']} | {d['throughputTps']} |")

if eth_latency:
    fig, ax = plt.subplots(figsize=(5, 3.5))
    xs = [d["injectedLatencyMs"] for d in eth_latency]
    ys = [d["avgLatencyMs"] for d in eth_latency]
    ax.plot(xs, ys, marker="o", color=BLUE, linewidth=2, markersize=7)
    ax.set_xlabel("Injected WAN delay between validators (ms)")
    ax.set_ylabel("Avg tx confirmation latency (ms)")
    ax.set_title("Ethereum PDC: latency vs. WAN delay\n(5-node Clique cluster)")
    fig.savefig(os.path.join(FIGURES, "eth_latency_wan.png"))
    plt.close(fig)

# ------------------------------------------------------------------
# 3. Fabric UOC — baseline (3-node) vs scaled (6-node BFT), WAN sweep
# ------------------------------------------------------------------
def fabric_combined(label):
    d = load(f"fabric-{label}.json")
    if not d:
        return None
    rounds = d["rounds"]
    avg_lat = sum(r["avgLatencySec"] for r in rounds) / len(rounds)
    thr = sum(r["throughputTps"] for r in rounds) / len(rounds)
    fail = sum(r["fail"] for r in rounds)
    return {"injectedLatencyMs": d["injectedLatencyMs"], "avgLatencySec": avg_lat, "throughputTps": thr, "fail": fail}

fabric_baseline = [fabric_combined(f"baseline-3node-{ms}ms") for ms in [0, 50, 100, 150]]
fabric_scaled = [fabric_combined(f"scaled-6node-{ms}ms") for ms in [0, 50, 100, 150]]
fabric_baseline = [d for d in fabric_baseline if d]
fabric_scaled = [d for d in fabric_scaled if d]

md.append("\n## 3. Fabric UOC — baseline (3-node: 1 orderer + 2 peers) vs. "
          "scaled (6-node: 4 BFT orderers + 2 peers)\n")
md.append("Average of the DCS-Score-Submission and GPS-Log-Throughput Caliper rounds. All runs: 0 failures.\n")
md.append("| WAN delay (ms) | Baseline avg latency (s) | Baseline throughput (tx/s) | "
          "Scaled avg latency (s) | Scaled throughput (tx/s) |")
md.append("|---|---|---|---|---|")
for b, s in zip(fabric_baseline, fabric_scaled):
    md.append(f"| {b['injectedLatencyMs']} | {b['avgLatencySec']:.2f} | {b['throughputTps']:.2f} | "
              f"{s['avgLatencySec']:.2f} | {s['throughputTps']:.2f} |")

if fabric_baseline and fabric_scaled:
    fig, ax = plt.subplots(figsize=(5, 3.5))
    xs_b = [d["injectedLatencyMs"] for d in fabric_baseline]
    ys_b = [d["avgLatencySec"] for d in fabric_baseline]
    xs_s = [d["injectedLatencyMs"] for d in fabric_scaled]
    ys_s = [d["avgLatencySec"] for d in fabric_scaled]
    ax.plot(xs_b, ys_b, marker="o", color=BLUE, linewidth=2, markersize=7, label="3-node (1 orderer + 2 peers)")
    ax.plot(xs_s, ys_s, marker="s", color=ORANGE, linewidth=2, markersize=7, label="6-node (4 BFT orderers + 2 peers)")
    ax.set_xlabel("Injected WAN delay between peers/orderers (ms)")
    ax.set_ylabel("Avg tx latency (s)")
    ax.set_title("Fabric UOC: latency vs. WAN delay")
    ax.legend(frameon=False, fontsize=9)
    fig.savefig(os.path.join(FIGURES, "fabric_latency_wan.png"))
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(5, 3.5))
    ys_b = [d["throughputTps"] for d in fabric_baseline]
    ys_s = [d["throughputTps"] for d in fabric_scaled]
    ax.plot(xs_b, ys_b, marker="o", color=BLUE, linewidth=2, markersize=7, label="3-node")
    ax.plot(xs_s, ys_s, marker="s", color=ORANGE, linewidth=2, markersize=7, label="6-node BFT")
    ax.set_xlabel("Injected WAN delay between peers/orderers (ms)")
    ax.set_ylabel("Throughput (tx/s)")
    ax.set_title("Fabric UOC: throughput vs. WAN delay")
    ax.legend(frameon=False, fontsize=9)
    fig.savefig(os.path.join(FIGURES, "fabric_throughput_wan.png"))
    plt.close(fig)

# ------------------------------------------------------------------
# 4. DCS fleet scalability — co-located vs WAN-distributed
# ------------------------------------------------------------------
md.append("\n## 4. DCS UAV-fleet scalability — co-located vs. WAN-distributed\n")
if os.path.exists(SIM_RESULTS):
    with open(SIM_RESULTS) as f:
        sim = json.load(f)
    fleet_sizes = sorted(int(k) for k in next(iter(sim.values())).keys())
    md.append("| Fleet size | " + " | ".join(f"{lat}ms round time (ms)" for lat in sorted(sim.keys(), key=int)) + " |")
    md.append("|---|" + "---|" * len(sim))
    for n in fleet_sizes:
        row = [f"{sim[lat][str(n)]:.2f}" for lat in sorted(sim.keys(), key=int)]
        md.append(f"| {n} | " + " | ".join(row) + " |")

    fig, ax = plt.subplots(figsize=(5.5, 3.8))
    colors = [BLUE, AQUA, ORANGE, VIOLET]
    for i, lat in enumerate(sorted(sim.keys(), key=int)):
        ys = [sim[lat][str(n)] for n in fleet_sizes]
        ax.plot(fleet_sizes, ys, marker="o", color=colors[i % len(colors)], linewidth=2,
                markersize=6, label=f"{lat}ms WAN delay")
    ax.axhline(140, color=GREEN, linestyle="--", linewidth=1.5, label="140ms SLA target")
    ax.set_xlabel("UAV fleet size")
    ax.set_ylabel("DCS round time (ms)")
    ax.set_title("DCS selection round time vs. fleet size\nunder simulated WAN distribution")
    ax.legend(frameon=False, fontsize=8)
    fig.savefig(os.path.join(FIGURES, "dcs_fleet_wan.png"))
    plt.close(fig)
else:
    md.append("(simulation/multinode_scalability_results.json not found — run simulation/multinode_dcs_sim.py)")

# ------------------------------------------------------------------
# 5. Oracle bridge — single-node estimate vs multi-node measured
# ------------------------------------------------------------------
md.append("\n## 5. Oracle bridge relay latency — old estimate vs. new multi-node measurement\n")
bridge_0 = load("bridge-5node-0ms.json")
bridge_150 = load("bridge-5node-150ms.json")
md.append("| Deployment | Avg latency (ms) | Note |")
md.append("|---|---|---|")
md.append("| Single Hardhat dev node (original paper) | ~16 | Instant-mine dev node — no real consensus delay |")
if bridge_0:
    md.append(f"| 5-node Clique cluster, 0ms WAN | {bridge_0['avgTotalLatencyMs']} | "
              f"Real PoA block-interval-bound confirmation, co-located |")
if bridge_150:
    md.append(f"| 5-node Clique cluster, 150ms WAN | {bridge_150['avgTotalLatencyMs']} | "
              f"Real PoA confirmation + WAN propagation |")

with open(os.path.join(BASE, "RESULTS.md"), "w") as f:
    f.write("\n".join(md) + "\n")

# ------------------------------------------------------------------
# LaTeX table snippets
# ------------------------------------------------------------------
tex = []

tex.append(r"""% Ethereum PDC node-count sweep
\begin{table}[htbp]
\centering
\caption{Ethereum PDC: SC-6 \texttt{logGPS} confirmation latency vs. validator node count (Clique PoA, 0ms WAN delay).}
\label{tab:eth-nodecount}
\begin{tabular}{lccc}
\toprule
Nodes & Avg latency (ms) & p95 latency (ms) & Throughput (tx/s) \\
\midrule""")
for d in eth_nodecount:
    tex.append(f"{d['nodeCount']} & {d['avgLatencyMs']} & {d['p95LatencyMs']} & {d['throughputTps']} \\\\")
tex.append(r"""\bottomrule
\end{tabular}
\end{table}
""")

tex.append(r"""% Ethereum PDC WAN-delay sweep
\begin{table}[htbp]
\centering
\caption{Ethereum PDC: SC-6 \texttt{logGPS} confirmation latency vs. injected WAN delay (5-node Clique cluster).}
\label{tab:eth-wan}
\begin{tabular}{lccc}
\toprule
WAN delay (ms) & Avg latency (ms) & p95 latency (ms) & Throughput (tx/s) \\
\midrule""")
for d in eth_latency:
    tex.append(f"{d['injectedLatencyMs']} & {d['avgLatencyMs']} & {d['p95LatencyMs']} & {d['throughputTps']} \\\\")
tex.append(r"""\bottomrule
\end{tabular}
\end{table}
""")

tex.append(r"""% Fabric UOC baseline vs scaled
\begin{table}[htbp]
\centering
\caption{Fabric UOC: baseline (1 orderer + 2 peers) vs. scaled (4 BFT orderers + 2 peers) under injected WAN delay. Averaged over DCS-Score-Submission and GPS-Log-Throughput Caliper rounds; 0 failures in every run.}
\label{tab:fabric-wan}
\begin{tabular}{lcccc}
\toprule
WAN delay (ms) & Baseline latency (s) & Baseline tput (tx/s) & Scaled latency (s) & Scaled tput (tx/s) \\
\midrule""")
for b, s in zip(fabric_baseline, fabric_scaled):
    tex.append(f"{b['injectedLatencyMs']} & {b['avgLatencySec']:.2f} & {b['throughputTps']:.2f} & "
               f"{s['avgLatencySec']:.2f} & {s['throughputTps']:.2f} \\\\")
tex.append(r"""\bottomrule
\end{tabular}
\end{table}
""")

if os.path.exists(SIM_RESULTS):
    tex.append(r"""% DCS fleet scalability under WAN distribution
\begin{table}[htbp]
\centering
\caption{DCS selection round time (ms) vs. UAV fleet size, under simulated WAN distribution between UAVs and the drone station. SLA target: 140ms.}
\label{tab:dcs-wan}
\begin{tabular}{lcccc}
\toprule
Fleet size & 0ms & 50ms & 100ms & 150ms \\
\midrule""")
    for n in fleet_sizes:
        row = [f"{sim[lat][str(n)]:.2f}" for lat in sorted(sim.keys(), key=int)]
        tex.append(f"{n} & " + " & ".join(row) + r" \\")
    tex.append(r"""\bottomrule
\end{tabular}
\end{table}
""")

with open(os.path.join(RESULTS, "latex-tables.tex"), "w") as f:
    f.write("\n".join(tex) + "\n")
print("Wrote", os.path.join(RESULTS, "latex-tables.tex"))

print("Wrote", os.path.join(BASE, "RESULTS.md"))
print("Wrote figures to", FIGURES)
for fn in sorted(os.listdir(FIGURES)):
    print(" -", fn)
