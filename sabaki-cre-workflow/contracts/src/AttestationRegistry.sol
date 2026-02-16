// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReceiverTemplate} from "./ReceiverTemplate.sol";

/**
 * @title IERC8004AgentRegistry
 * @notice Minimal interface for ERC-8004 agent identity verification
 */
interface IERC8004AgentRegistry {
    function ownerOf(uint256 tokenId) external view returns (address);
    function isActive(uint256 agentId) external view returns (bool);
}

/**
 * @title AttestationRegistry
 * @notice Stores verifiable fact attestations produced by Sabaki via CRE
 * 
 * Design principles:
 * - Hash-only on-chain (CRE 5KB report limit compliant)
 * - bytes32 keys everywhere (gas efficient, indexer friendly)
 * - Strings stored off-chain (API, indexer, logs)
 * - ERC-8004 identity enforcement (accountability, reputation-ready)
 * 
 * On-chain: hashes, agentId, agreement counts, timestamp
 * Off-chain: ticker, period, metric, unit, URLs, human-readable values
 */
contract AttestationRegistry is ReceiverTemplate {
    
    // ============ Compact Structs (CRE 5KB compliant) ============
    
    /**
     * @notice Minimal on-chain attestation record
     * @dev All strings are hashed; originals stored off-chain
     */
    struct Attestation {
        // Hash chain (derivation proof)
        bytes32 claimHash;           // keccak256(tickerHash, periodHash, metricHash, scaledValue, unitHash)
        bytes32 evidenceHash;        // keccak256(raw document bytes)
        bytes32 normalizedHash;      // keccak256(normalized text)
        bytes32 excerptHash;         // keccak256(excerpt used for extraction)
        bytes32 promptTemplateHash;  // keccak256(prompt template JSON)
        bytes32 responseHash;        // keccak256(concatenated LLM responses)
        bytes32 attestationId;       // keccak256(claimHash, evidenceHash, normalizedHash, excerptHash, promptTemplateHash, responseHash)
        
        // Identity
        bytes32 agentId;             // ERC-8004 tokenId as bytes32
        
        // Claim identifiers (hashed, not strings)
        bytes32 tickerHash;          // keccak256(bytes(ticker))
        bytes32 periodHash;          // keccak256(bytes(periodId))
        bytes32 metricHash;          // keccak256(bytes(metricId))
        bytes32 unitHash;            // keccak256(bytes(unit))
        
        // Value (scaled integer, not string)
        int256 value;                // Fixed-point 6 decimals (2.40 = 2400000)
        
        // Agreement
        uint8 modelAgreement;        // How many models agreed (e.g., 2)
        uint8 modelTotal;            // Total models queried (e.g., 3)
        
        // Timestamp (set on-chain)
        uint256 attestedAt;
    }
    
    // ============ State ============
    
    IERC8004AgentRegistry public immutable agentRegistry;
    
    // Primary storage: attestationId => Attestation
    mapping(bytes32 => Attestation) internal _attestations;
    
    // Indexes (all bytes32 keys)
    mapping(bytes32 => mapping(bytes32 => bytes32)) public agentClaimAttestations; // claimHash => agentId => attestationId
    mapping(bytes32 => mapping(bytes32 => bytes32[])) public tickerPeriodAttestations; // tickerHash => periodHash => attestationIds
    
    uint256 public attestationCount;
    
    // ============ Events ============
    
    event AttestationStored(
        bytes32 indexed attestationId,
        bytes32 indexed claimHash,
        bytes32 indexed agentId,
        bytes32 tickerHash,
        bytes32 periodHash,
        bytes32 metricHash,
        int256 value,
        uint8 modelAgreement,
        uint8 modelTotal
    );
    
    // ============ Errors ============
    
    error ClaimHashMismatch(bytes32 expected, bytes32 computed);
    error AttestationIdMismatch(bytes32 expected, bytes32 computed);
    error InsufficientModelAgreement(uint8 agreement, uint8 required);
    error InvalidModelCount(uint8 agreement, uint8 total);
    error AttestationExists(bytes32 attestationId);
    error AgentAlreadyAttested(bytes32 claimHash, bytes32 agentId);
    error AgentNotRegistered(bytes32 agentId);
    error AgentNotActive(bytes32 agentId);
    error NotAgentOwner(bytes32 agentId, address caller, address owner);
    error ZeroAgentId();
    
    // ============ Constructor ============
    
    constructor(
        address _forwarderAddress, 
        address _agentRegistryAddress
    ) ReceiverTemplate(_forwarderAddress) {
        agentRegistry = IERC8004AgentRegistry(_agentRegistryAddress);
    }
    
    // ============ Internal Pure Functions (DRY) ============
    
    /**
     * @notice Compute claim hash from hashed components
     */
    function _computeClaimHash(
        bytes32 tickerHash,
        bytes32 periodHash,
        bytes32 metricHash,
        int256 value,
        bytes32 unitHash
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(tickerHash, periodHash, metricHash, value, unitHash));
    }
    
    /**
     * @notice Compute attestation ID from hash chain
     */
    function _computeAttestationId(
        bytes32 claimHash,
        bytes32 evidenceHash,
        bytes32 normalizedHash,
        bytes32 excerptHash,
        bytes32 promptTemplateHash,
        bytes32 responseHash
    ) internal pure returns (bytes32) {
        return keccak256(abi.encode(
            claimHash, evidenceHash, normalizedHash, 
            excerptHash, promptTemplateHash, responseHash
        ));
    }
    
    /**
     * @notice Validate attestation invariants
     */
    function _validateAttestation(Attestation memory att) internal pure {
        // Verify claim hash derivation
        bytes32 computedClaimHash = _computeClaimHash(
            att.tickerHash, att.periodHash, att.metricHash, att.value, att.unitHash
        );
        if (computedClaimHash != att.claimHash) {
            revert ClaimHashMismatch(att.claimHash, computedClaimHash);
        }
        
        // Verify attestation ID derivation
        bytes32 computedAttestationId = _computeAttestationId(
            att.claimHash, att.evidenceHash, att.normalizedHash,
            att.excerptHash, att.promptTemplateHash, att.responseHash
        );
        if (computedAttestationId != att.attestationId) {
            revert AttestationIdMismatch(att.attestationId, computedAttestationId);
        }
        
        // Verify model counts (hardcoded 2-of-3 for hackathon)
        if (att.modelTotal != 3) {
            revert InvalidModelCount(att.modelAgreement, att.modelTotal);
        }
        if (att.modelAgreement > att.modelTotal) {
            revert InvalidModelCount(att.modelAgreement, att.modelTotal);
        }
        if (att.modelAgreement < 2) {
            revert InsufficientModelAgreement(att.modelAgreement, 2);
        }
        
        // Verify agentId is non-zero
        if (att.agentId == bytes32(0)) {
            revert ZeroAgentId();
        }
    }
    
    /**
     * @notice Store attestation (shared logic)
     */
    function _storeAttestation(Attestation memory att) internal {
        // Reject overwrites
        if (_attestations[att.attestationId].attestedAt != 0) {
            revert AttestationExists(att.attestationId);
        }
        
        // Reject duplicate agent+claim
        if (agentClaimAttestations[att.claimHash][att.agentId] != bytes32(0)) {
            revert AgentAlreadyAttested(att.claimHash, att.agentId);
        }
        
        // Store
        att.attestedAt = block.timestamp;
        _attestations[att.attestationId] = att;
        agentClaimAttestations[att.claimHash][att.agentId] = att.attestationId;
        tickerPeriodAttestations[att.tickerHash][att.periodHash].push(att.attestationId);
        attestationCount++;
        
        emit AttestationStored(
            att.attestationId,
            att.claimHash,
            att.agentId,
            att.tickerHash,
            att.periodHash,
            att.metricHash,
            att.value,
            att.modelAgreement,
            att.modelTotal
        );
    }
    
    // ============ ERC-8004 Verification ============
    
    function isAgentRegistered(bytes32 agentId) public view returns (bool) {
        uint256 tokenId = uint256(agentId);
        try agentRegistry.ownerOf(tokenId) returns (address owner) {
            return owner != address(0);
        } catch {
            return false;
        }
    }
    
    function isAgentActive(bytes32 agentId) public view returns (bool) {
        uint256 tokenId = uint256(agentId);
        try agentRegistry.isActive(tokenId) returns (bool active) {
            return active;
        } catch {
            return false;
        }
    }
    
    function getAgentOwner(bytes32 agentId) public view returns (address) {
        uint256 tokenId = uint256(agentId);
        try agentRegistry.ownerOf(tokenId) returns (address owner) {
            return owner;
        } catch {
            return address(0);
        }
    }
    
    // ============ CRE Entry Point ============
    
    /**
     * @notice Process incoming CRE report
     * @dev ReceiverTemplate validates forwarder; we validate attestation
     */
    function _processReport(bytes calldata report) internal override {
        Attestation memory att = abi.decode(report, (Attestation));
        
        // Validate hash derivations and model counts
        _validateAttestation(att);
        
        // Verify agent is registered and active
        if (!isAgentRegistered(att.agentId)) {
            revert AgentNotRegistered(att.agentId);
        }
        if (!isAgentActive(att.agentId)) {
            revert AgentNotActive(att.agentId);
        }
        
        // Store
        _storeAttestation(att);
    }
    
    // ============ Direct Write (Agent Owner Only) ============
    
    /**
     * @notice Direct write for registered agents
     * @dev Caller must be the ERC-8004 agent owner
     */
    function writeAttestation(Attestation calldata att) external {
        // Validate hash derivations and model counts
        _validateAttestation(att);
        
        // Verify agent is registered and active
        address agentOwner = getAgentOwner(att.agentId);
        if (agentOwner == address(0)) {
            revert AgentNotRegistered(att.agentId);
        }
        if (!isAgentActive(att.agentId)) {
            revert AgentNotActive(att.agentId);
        }
        
        // Verify caller is agent owner (identity-to-authority binding)
        if (msg.sender != agentOwner) {
            revert NotAgentOwner(att.agentId, msg.sender, agentOwner);
        }
        
        // Store
        _storeAttestation(att);
    }
    
    // ============ Read Functions ============
    
    function getAttestation(bytes32 attestationId) 
        external view returns (Attestation memory) 
    {
        return _attestations[attestationId];
    }
    
    function getAttestationByAgent(bytes32 claimHash, bytes32 agentId) 
        external view returns (Attestation memory) 
    {
        bytes32 attId = agentClaimAttestations[claimHash][agentId];
        return _attestations[attId];
    }
    
    function getAttestationsForTicker(bytes32 tickerHash, bytes32 periodHash) 
        external view returns (bytes32[] memory) 
    {
        return tickerPeriodAttestations[tickerHash][periodHash];
    }
    
    function getLatestForTicker(bytes32 tickerHash, bytes32 periodHash) 
        external view returns (Attestation memory) 
    {
        bytes32[] storage attIds = tickerPeriodAttestations[tickerHash][periodHash];
        require(attIds.length > 0, "no attestations");
        return _attestations[attIds[attIds.length - 1]];
    }
    
    function getValue(bytes32 tickerHash, bytes32 periodHash) 
        external view returns (int256 value, uint256 attestedAt, bytes32 agentId) 
    {
        bytes32[] storage attIds = tickerPeriodAttestations[tickerHash][periodHash];
        require(attIds.length > 0, "no attestations");
        Attestation storage att = _attestations[attIds[attIds.length - 1]];
        return (att.value, att.attestedAt, att.agentId);
    }
    
    function hasAttestation(bytes32 tickerHash, bytes32 periodHash) 
        external view returns (bool) 
    {
        return tickerPeriodAttestations[tickerHash][periodHash].length > 0;
    }
    
    function attestationCountForTicker(bytes32 tickerHash, bytes32 periodHash) 
        external view returns (uint256) 
    {
        return tickerPeriodAttestations[tickerHash][periodHash].length;
    }
    
    // ============ Helper: Compute Hashes Off-Chain Style ============
    
    /**
     * @notice Helper for off-chain tooling to compute ticker/period hashes
     * @dev Use this to build queries from human-readable strings
     */
    function hashString(string calldata s) external pure returns (bytes32) {
        return keccak256(bytes(s));
    }
}
