#!/usr/bin/env python3
"""
Idempotently adds `cap_add: [NET_ADMIN]` to every peer/orderer service in the
fabric-samples test-network docker-compose files, so tc-netem (used by
apply-latency.sh to emulate WAN delay between nodes) can run inside those
containers. Fabric's own compose files don't grant this by default.
"""
import re
import sys
from pathlib import Path

FABRIC_TEST_NETWORK = Path.home() / "fabric" / "fabric-samples" / "test-network"

TARGET_FILES = [
    FABRIC_TEST_NETWORK / "compose" / "compose-test-net.yaml",
    FABRIC_TEST_NETWORK / "compose" / "docker" / "docker-compose-test-net.yaml",
    FABRIC_TEST_NETWORK / "compose" / "compose-bft-test-net.yaml",
    FABRIC_TEST_NETWORK / "compose" / "docker" / "docker-compose-bft-test-net.yaml",
    FABRIC_TEST_NETWORK / "addOrg3" / "compose" / "compose-org3.yaml",
    FABRIC_TEST_NETWORK / "addOrg3" / "compose" / "docker" / "docker-compose-org3.yaml",
]

CONTAINER_NAME_RE = re.compile(r'^(\s*)container_name:\s*(peer\d*\.org\d+\.example\.com|orderer\d*\.example\.com)\s*$')


def patch_file(path: Path) -> int:
    if not path.exists():
        print(f"skip (not found): {path}")
        return 0
    lines = path.read_text().splitlines(keepends=True)
    out = []
    patched = 0
    i = 0
    while i < len(lines):
        line = lines[i]
        out.append(line)
        m = CONTAINER_NAME_RE.match(line)
        if m:
            indent = m.group(1)
            # Already patched? look ahead a few lines for cap_add at same indent
            already = any("cap_add" in lines[j] for j in range(i + 1, min(i + 6, len(lines))))
            if not already:
                out.append(f"{indent}cap_add:\n")
                out.append(f"{indent}  - NET_ADMIN\n")
                patched += 1
        i += 1
    if patched:
        path.write_text("".join(out))
    print(f"{path}: patched {patched} service(s)")
    return patched


def main():
    total = 0
    for f in TARGET_FILES:
        total += patch_file(f)
    print(f"Done. Total services patched: {total}")


if __name__ == "__main__":
    main()
