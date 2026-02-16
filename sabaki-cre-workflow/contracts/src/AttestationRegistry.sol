// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReceiverTemplate} from "./ReceiverTemplate.sol";

/**
 * @title IERC8004AgentRegistry
 * @notice Minimal interface for ERC-8004 agent identity verification
 */
interface IERC8004AgentRegistry {
    function ownerOf(uint256 tokenId) external view returns (address);
}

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
 * - REQUIRES ERC-8004 agent registration to write attestations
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
    
    // ERC-8004 Agent Identity Registry
    IERC8004AgentRegistry public immutable agentRegistry;
    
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
    error AgentNotRegistered(bytes32 agentId);
    error NotAgentOwner(bytes32 agentId, address caller, address owner);
    
    constructor(
        address _forwarderAddress, 
        address _agentRegistryAddress
    ) ReceiverTemplate(_forwarderAddress) {
        agentRegistry = IERC8004AgentRegistry(_agentRegistryAddress);
    }
    
    /**
     * @notice Check if an agent is registered in ERC-8004 registry
     * @param agentId The agent's identity (bytes32 cast from uint256 tokenId)
     * @return True if agent exists in registry
     */
    function isAgentRegistered(bytes32 agentId) public view returns (bool) {
        uint256 tokenId = uint256(agentId);
        try agentRegistry.ownerOf(tokenId) returns (address owner) {
            return owner != address(0);
        } catch {
            return false;
        }
    }
    
    /**
     * @notice Get the owner of an agent from ERC-8004 registry
     * @param agentId The agent's identity (bytes32 cast from uint256 tokenId)
     * @return owner The agent's owner address, or address(0) if not registered
     */
    function getAgentOwner(bytes32 agentId) public view returns (address owner) {
        uint256 tokenId = uint256(agentId);
        try agentRegistry.ownerOf(tokenId) returns (address _owner) {
            return _owner;
        } catch {
            return address(0);
        }
    }
    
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
        
        // 4. Verify agent is registered in ERC-8004 registry
        if (!isAgentRegistered(att.agentId)) {
            revert AgentNotRegistered(att.agentId);
        }
        
        // 5. Check for duplicate (same agent + same claim)
        if (agentClaimAttestations[att.claimHash][att.agentId] != bytes32(0)) {
            revert AgentAlreadyAttested(att.claimHash, att.agentId);
        }
        
        // 6. Store attestation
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
    
    // ============ Direct Write (Agent Owner Only) ============
    
    /**
     * @notice Direct write for registered agents
     * @dev Only the ERC-8004 agent owner can submit attestations for their agent.
     *      This enforces identity-to-authority binding at the contract level.
     */
    function writeAttestation(Attestation calldata att) external {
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
        
        // 2. Verify attestation ID derivation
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
        
        // 4. Verify agent is registered AND caller is the agent's owner
        //    This is the critical identity-to-authority binding
        address agentOwner = getAgentOwner(att.agentId);
        if (agentOwner == address(0)) {
            revert AgentNotRegistered(att.agentId);
        }
        if (msg.sender != agentOwner) {
            revert NotAgentOwner(att.agentId, msg.sender, agentOwner);
        }
        
        // 5. Check for duplicate (same agent + same claim)
        if (agentClaimAttestations[att.claimHash][att.agentId] != bytes32(0)) {
            revert AgentAlreadyAttested(att.claimHash, att.agentId);
        }
        
        // 6. Store with current timestamp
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
