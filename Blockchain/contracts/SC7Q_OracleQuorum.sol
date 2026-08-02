// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

// ============================================================
//  SC-7Q · Distributed Oracle Quorum  (extends SC-7, does not replace it)
//  DCBA — Dual-Chain Blockchain Architecture
// ============================================================
//
//  WHY THIS EXISTS
//  ---------------
//  SC-7 already enforces the PENDING -> VALID -> USED invariant ON the PDC,
//  and SC3.addRecord calls SC7.registerHash atomically, so the PDC side needs
//  no oracle at all. The single-process oracle/bridge.js is an *observer*: it
//  catches RecordAdded and performs a read-only checkHash. It never writes.
//
//  The genuine weakness is on the OTHER side of the bridge. The Fabric
//  chaincode (chaincode/dcba-uoc/delivery_orders.go) accepts `rxHash` as a
//  plain string parameter with NO verification that the PDC ever issued it.
//  A compromised UOC client can therefore submit an order for a prescription
//  that does not exist on the PDC. Today the only thing standing between that
//  attack and a dispatched UAV is the trustworthiness of one Node.js process.
//
//  This contract turns that single process into an M-of-N attestation quorum:
//  N independent oracle replicas each observe RecordAdded on the PDC and post
//  a signed attestation here. Once M distinct replicas have attested, the hash
//  carries a quorum certificate that the UOC side can verify before dispatch.
//
//  NOTE ON THROUGHPUT: this does NOT raise UOC transaction throughput. It fires
//  once per prescription (~1 per 1200 GPS writes) and is off the operational
//  hot path entirely. It buys availability and trust decentralisation, which
//  is what the SPOF limitation in Section IV-B-3 actually asks for.

interface ISC7 {
    function checkHash(bytes32 rxHash) external view returns (uint8); // 0=PENDING 1=VALID 2=USED
}

contract SC7Q_OracleQuorum {

    address public immutable trustedAuthority;
    ISC7    public immutable sc7;

    uint8 public quorumM;                 // attestations required
    uint8 public replicaCount;            // N

    mapping(address => bool)                      public isReplica;
    mapping(bytes32 => mapping(address => bool))  public hasAttested;
    mapping(bytes32 => uint8)                     public attestationCount;
    mapping(bytes32 => uint64)                    public certifiedAt;

    event ReplicaRegistered(address indexed replica);
    event ReplicaRemoved(address indexed replica);
    event Attested(bytes32 indexed rxHash, address indexed replica, uint8 count);
    event QuorumReached(bytes32 indexed rxHash, uint8 count, uint64 timestamp);

    modifier onlyTA() {
        require(msg.sender == trustedAuthority, "Only TA");
        _;
    }

    constructor(address _sc7, uint8 _quorumM) {
        require(_quorumM > 0, "M must be > 0");
        trustedAuthority = msg.sender;
        sc7 = ISC7(_sc7);
        quorumM = _quorumM;
    }

    // ── Replica set management (TA-governed, same trust model as SC-1) ──
    function addReplica(address replica) external onlyTA {
        require(!isReplica[replica], "Already a replica");
        isReplica[replica] = true;
        replicaCount++;
        emit ReplicaRegistered(replica);
    }

    function removeReplica(address replica) external onlyTA {
        require(isReplica[replica], "Not a replica");
        isReplica[replica] = false;
        replicaCount--;
        emit ReplicaRemoved(replica);
    }

    function setQuorum(uint8 _m) external onlyTA {
        require(_m > 0 && _m <= replicaCount, "Invalid M");
        quorumM = _m;
    }

    // ============================================================
    //  attest — called independently by each oracle replica
    //
    //  Idempotent by construction: a replica that has already attested this
    //  hash reverts, so replicas may retry freely without deduplication (the
    //  property Section IV-B-3 relies on for idempotent retry queues).
    // ============================================================
    function attest(bytes32 rxHash) external {
        require(isReplica[msg.sender], "Not an authorised replica");
        require(!hasAttested[rxHash][msg.sender], "Replica already attested");

        // A replica may only attest to what the PDC actually issued.
        // This makes a lying replica's attestation impossible, not merely
        // detectable — the check is evaluated on-chain, not by the replica.
        require(sc7.checkHash(rxHash) != 0, "SC-7 has no such hash");

        hasAttested[rxHash][msg.sender] = true;
        uint8 c = ++attestationCount[rxHash];
        emit Attested(rxHash, msg.sender, c);

        if (c == quorumM) {
            certifiedAt[rxHash] = uint64(block.timestamp);
            emit QuorumReached(rxHash, c, uint64(block.timestamp));
        }
    }

    /// @notice The certificate the UOC side checks before dispatching a UAV.
    function isCertified(bytes32 rxHash) external view returns (bool) {
        return attestationCount[rxHash] >= quorumM;
    }

    /// @notice Liveness view for the Regulatory Auditor: how degraded is the
    ///         oracle set right now? Returns (attested, required, replicas).
    function quorumStatus(bytes32 rxHash)
        external view returns (uint8 attested, uint8 required, uint8 replicas)
    {
        return (attestationCount[rxHash], quorumM, replicaCount);
    }
}
