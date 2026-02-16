// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReceiverTemplate} from "./ReceiverTemplate.sol";

/**
 * @title AttestationRegistry
 * @notice Stores verifiable fact attestations produced by Sabaki via CRE
 * @dev Receives signed reports from CRE, verifies hash chain, stores facts
 * 
 * Key features:
 * - Verifies claim hash derivation (ticker, period, metric, value, unit)
 * - Verifies attestation ID derivation (full hash chain)
 * - Requires 2/3 model agreement minimum
 * - Agent-centric: multiple agents can attest the same claim
 */
contract AttestationRegistry is ReceiverTemplate {
    
    struct Claim {
        string ticker;
        string periodId;      // e.g., "CY2025Q1"
        string metricId;      // e.g., "non-gaap:EPS"
        int256 value;         // Fixed-point 6 decimals (2.40 = 2400000)
        string unit;          // e.g., "USD/share"
    }
    
    struct Attestation {
        bytes32 claimHash;
        bytes32 evidenceHash;         // keccak256(snapshot bytes)
        bytes32 normalizedHash;       // keccak256(normalized text)
        bytes32 excerptHash;          // keccak256(excerpt used for extraction)
        bytes32 promptTemplateHash;
        bytes32 responseHash;
        bytes32 attestationId;
        bytes32 agentId;              // ERC-8004 agent identity
        Claim claim;
        uint8 modelAgreement;         // e.g., 2 of 3
        uint8 modelTotal;
        string evidenceUrl;
        string evidenceSnapshotUrl;   // immutable snapshot (IPFS/S3)
        uint256 attestedAt;
    }
    
    // Storage
    mapping(bytes32 => Attestation) public attestations;
    mapping(bytes32 => mapping(bytes32 => bytes32)) public agentClaimAttestations;
    mapping(string => mapping(string => bytes32[])) public tickerPeriodAttestations;
    
    uint256 public attestationCount;
    
    // Events
    event AttestationReceived(
        bytes32 indexed attestationId,
        bytes32 indexed claimHash,
        string ticker,
        string periodId,
        string metricId,
        int256 value,
        uint8 modelAgreement
    );
    
    event AttestationFinalized(
        bytes32 indexed attestationId,
        bytes32 indexed claimHash
    );
    
    // Errors
    error ClaimHashMismatch(bytes32 expected, bytes32 computed);
    error AttestationIdMismatch(bytes32 expected, bytes32 computed);
    error InsufficientModelAgreement(uint8 agreement, uint8 required);
    error AgentAlreadyAttested(bytes32 claimHash, bytes32 agentId);
    
    constructor(address _forwarderAddress) ReceiverTemplate(_forwarderAddress) {}
    
    /**
     * @notice Process incoming CRE report
     * @dev ReceiverTemplate has already validated the forwarder
     */
    function _processReport(bytes calldata report) internal override {
        Attestation memory att = abi.decode(report, (Attestation));
        
        // 1. Verify claim hash derivation
        bytes32 computedClaimHash = keccak256(abi.encode(
            keccak256(bytes(att.claim.ticker)),
            keccak256(bytes(att.claim.periodId)),
            keccak256(bytes(att.claim.metricId)),
            att.claim.value,
            keccak256(bytes(att.claim.unit))
        ));
        if (computedClaimHash != att.claimHash) {
            revert ClaimHashMismatch(att.claimHash, computedClaimHash);
        }
        
        // 2. Verify attestation ID derivation (full hash chain)
        bytes32 computedAttestationId = keccak256(abi.encode(
            att.claimHash,
            att.evidenceHash,
            att.normalizedHash,
            att.excerptHash,
            att.promptTemplateHash,
            att.responseHash
        ));
        if (computedAttestationId != att.attestationId) {
            revert AttestationIdMismatch(att.attestationId, computedAttestationId);
        }
        
        // 3. Verify model agreement threshold
        if (att.modelAgreement < 2) {
            revert InsufficientModelAgreement(att.modelAgreement, 2);
        }
        
        // 4. Check for duplicate (same agent + same claim)
        if (agentClaimAttestations[att.claimHash][att.agentId] != bytes32(0)) {
            revert AgentAlreadyAttested(att.claimHash, att.agentId);
        }
        
        // 5. Store attestation
        att.attestedAt = block.timestamp;
        attestations[att.attestationId] = att;
        agentClaimAttestations[att.claimHash][att.agentId] = att.attestationId;
        tickerPeriodAttestations[att.claim.ticker][att.claim.periodId].push(att.attestationId);
        attestationCount++;
        
        emit AttestationReceived(
            att.attestationId,
            att.claimHash,
            att.claim.ticker,
            att.claim.periodId,
            att.claim.metricId,
            att.claim.value,
            att.modelAgreement
        );
        
        emit AttestationFinalized(att.attestationId, att.claimHash);
    }
    
    // ============ Direct Write (for testing without CRE) ============
    
    /**
     * @notice Direct write for testing (bypasses forwarder check)
     * @dev Only owner can call. For hackathon demo purposes.
     */
    function writeAttestation(Attestation calldata att) external onlyOwner {
        // Same validation as _processReport
        bytes32 computedClaimHash = keccak256(abi.encode(
            keccak256(bytes(att.claim.ticker)),
            keccak256(bytes(att.claim.periodId)),
            keccak256(bytes(att.claim.metricId)),
            att.claim.value,
            keccak256(bytes(att.claim.unit))
        ));
        if (computedClaimHash != att.claimHash) {
            revert ClaimHashMismatch(att.claimHash, computedClaimHash);
        }
        
        bytes32 computedAttestationId = keccak256(abi.encode(
            att.claimHash,
            att.evidenceHash,
            att.normalizedHash,
            att.excerptHash,
            att.promptTemplateHash,
            att.responseHash
        ));
        if (computedAttestationId != att.attestationId) {
            revert AttestationIdMismatch(att.attestationId, computedAttestationId);
        }
        
        if (att.modelAgreement < 2) {
            revert InsufficientModelAgreement(att.modelAgreement, 2);
        }
        
        if (agentClaimAttestations[att.claimHash][att.agentId] != bytes32(0)) {
            revert AgentAlreadyAttested(att.claimHash, att.agentId);
        }
        
        // Store with current timestamp
        Attestation memory stored = att;
        stored.attestedAt = block.timestamp;
        attestations[att.attestationId] = stored;
        agentClaimAttestations[att.claimHash][att.agentId] = att.attestationId;
        tickerPeriodAttestations[att.claim.ticker][att.claim.periodId].push(att.attestationId);
        attestationCount++;
        
        emit AttestationReceived(
            att.attestationId,
            att.claimHash,
            att.claim.ticker,
            att.claim.periodId,
            att.claim.metricId,
            att.claim.value,
            att.modelAgreement
        );
        
        emit AttestationFinalized(att.attestationId, att.claimHash);
    }
    
    // ============ Read Functions ============
    
    function getAttestation(bytes32 attestationId) 
        external view returns (Attestation memory) 
    {
        return attestations[attestationId];
    }
    
    function getAttestationByAgent(bytes32 claimHash, bytes32 agentId) 
        external view returns (Attestation memory) 
    {
        bytes32 attId = agentClaimAttestations[claimHash][agentId];
        return attestations[attId];
    }
    
    function getAttestationsForTicker(string calldata ticker, string calldata periodId) 
        external view returns (bytes32[] memory) 
    {
        return tickerPeriodAttestations[ticker][periodId];
    }
    
    function getLatestForTicker(string calldata ticker, string calldata periodId) 
        external view returns (Attestation memory) 
    {
        bytes32[] storage attIds = tickerPeriodAttestations[ticker][periodId];
        require(attIds.length > 0, "no attestations");
        return attestations[attIds[attIds.length - 1]];
    }
    
    function getValue(string calldata ticker, string calldata periodId) 
        external view returns (int256 value, uint256 attestedAt, bytes32 agentId) 
    {
        bytes32[] storage attIds = tickerPeriodAttestations[ticker][periodId];
        require(attIds.length > 0, "no attestations");
        Attestation storage att = attestations[attIds[attIds.length - 1]];
        return (att.claim.value, att.attestedAt, att.agentId);
    }
    
    function hasAttestation(string calldata ticker, string calldata periodId) 
        external view returns (bool) 
    {
        return tickerPeriodAttestations[ticker][periodId].length > 0;
    }
    
    function attestationCountForTicker(string calldata ticker, string calldata periodId) 
        external view returns (uint256) 
    {
        return tickerPeriodAttestations[ticker][periodId].length;
    }
}
