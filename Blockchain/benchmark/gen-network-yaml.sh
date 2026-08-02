#!/usr/bin/env bash
# Regenerates benchmark/network.yaml against the CURRENT test-network crypto.
# Fabric regenerates the Admin keystore filename on every `network.sh up`, so a
# committed network.yaml with a hardcoded key name breaks on a fresh network.
set -euo pipefail
FS="${FABRIC_SAMPLES:-$HOME/fabric/fabric-samples}"
ORG1="$FS/test-network/organizations/peerOrganizations/org1.example.com"
KEY=$(ls "$ORG1/users/Admin@org1.example.com/msp/keystore/" | head -1)

cat > benchmark/network.yaml <<YAML
name: dcba-uoc-network
version: "2.0.0"

caliper:
  blockchain: fabric

channels:
  - channelName: dcbachannel
    contracts:
      - id: dcba-uoc
        contractID: dcba-uoc

organizations:
  - mspid: Org1MSP
    identities:
      certificates:
        - name: Admin@org1
          clientPrivateKey:
            path: $ORG1/users/Admin@org1.example.com/msp/keystore/$KEY
          clientSignedCert:
            path: $ORG1/users/Admin@org1.example.com/msp/signcerts/Admin@org1.example.com-cert.pem
    connectionProfile:
      path: $ORG1/connection-org1.yaml
      discover: true
YAML
echo "network.yaml regenerated (keystore: $KEY)"
