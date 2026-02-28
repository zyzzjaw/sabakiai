// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ReceiverTemplate} from "./ReceiverTemplate.sol";

interface IERC8004AgentRegistry {
    function ownerOf(uint256 tokenId) external view returns (address);
    function isActive(uint256 agentId) external view returns (bool);
}

/**
 * @title AttestationRegistry
 * @notice CRE-enforced structured claim registry with First-Commit-Wins state locking
 *
 * Architecture:
 *   - CRE writes via KeystoneForwarder -> onReport() -> _processReport()
 *   - Agents pre-deposit bonds via depositBond() before triggering CRE
 *   - claimHash slots lock on first submission (no parallel claims)
 *   - Dispute window before finalization
 *   - O(1) canonical lookup via getFinalizedClaim()
 *
 * On-chain: hashes, agentId, value, bond, status
 * Off-chain: domain, period, metric, unit, URLs (emitted as events)
 */
contract AttestationRegistry is ReceiverTemplate {

    // ============ Structs ============

    struct Attestation {
        bytes32 attestationId;   // keccak256(reportHash, agentId)
        bytes32 claimHash;       // keccak256(domainHash, periodHash, metricHash)
        bytes32 evidenceHash;    // keccak256(raw source bytes)
        bytes32 reportHash;      // keccak256(CRE aggregated report payload)
        bytes32 agentId;         // ERC-8004 tokenId as bytes32
        int256  value;           // structured extracted value (fixed-point 6 decimals)
        uint256 attestedAt;      // block.timestamp at submission
        uint256 bond;            // economic stake locked at submission
        uint8   status;          // 0=pending, 1=finalized, 2=slashed
    }

    // ============ Constants ============

    uint8 public constant STATUS_PENDING   = 0;
    uint8 public constant STATUS_FINALIZED = 1;
    uint8 public constant STATUS_SLASHED   = 2;

    uint256 public constant CHALLENGE_WINDOW = 10 seconds;
    uint256 public constant MIN_BOND = 0.01 ether;

    // ============ State ============

    IERC8004AgentRegistry public immutable agentRegistry;

    mapping(bytes32 => Attestation) internal _attestations;

    // First-Commit-Wins: claimHash -> attestationId (only one per claim)
    mapping(bytes32 => bytes32) public claimSlots;

    // Agent bond balances (pre-deposited, available for locking)
    mapping(bytes32 => uint256) public agentBonds;

    uint256 public attestationCount;

    // ============ Events ============

    event AttestationSubmitted(
        bytes32 indexed attestationId,
        bytes32 indexed claimHash,
        bytes32 indexed agentId,
        int256  value,
        uint256 bond
    );

    event AttestationFinalized(
        bytes32 indexed attestationId,
        bytes32 indexed claimHash
    );

    event AttestationSlashed(
        bytes32 indexed attestationId,
        bytes32 indexed claimHash,
        address disputor
    );

    event AttestationMetadata(
        bytes32 indexed attestationId,
        string  domain,
        string  periodId,
        string  metricId,
        string  unit,
        string  evidenceUrl
    );

    event BondDeposited(bytes32 indexed agentId, uint256 amount);
    event BondWithdrawn(bytes32 indexed agentId, uint256 amount);

    // ============ Errors ============

    error ClaimAlreadyLocked(bytes32 claimHash, bytes32 existingAttestationId);
    error AttestationExists(bytes32 attestationId);
    error AttestationNotFound(bytes32 attestationId);
    error NotPending(bytes32 attestationId, uint8 currentStatus);
    error ChallengeWindowActive(bytes32 attestationId, uint256 expiresAt);
    error ChallengeWindowExpired(bytes32 attestationId);
    error InsufficientBond(uint256 available, uint256 required);
    error AgentNotRegistered(bytes32 agentId);
    error AgentNotActive(bytes32 agentId);
    error NotAgentOwner(bytes32 agentId, address caller, address owner);
    error ZeroAgentId();
    error NothingToWithdraw();

    // ============ Constructor ============

    constructor(
        address _forwarderAddress,
        address _agentRegistryAddress
    ) ReceiverTemplate(_forwarderAddress) {
        agentRegistry = IERC8004AgentRegistry(_agentRegistryAddress);
    }

    // ============ Bond Management ============

    /**
     * @notice Pre-deposit bond for an agent. Must be called by agent owner
     *         before triggering a CRE workflow.
     */
    function depositBond(bytes32 agentId) external payable {
        _requireAgentOwner(agentId);
        agentBonds[agentId] += msg.value;
        emit BondDeposited(agentId, msg.value);
    }

    /**
     * @notice Withdraw unlocked bond balance
     */
    function withdrawBond(bytes32 agentId, uint256 amount) external {
        _requireAgentOwner(agentId);
        if (agentBonds[agentId] < amount) revert InsufficientBond(agentBonds[agentId], amount);
        agentBonds[agentId] -= amount;
        payable(msg.sender).transfer(amount);
        emit BondWithdrawn(agentId, amount);
    }

    // ============ CRE Entry Point (Forwarder -> onReport -> _processReport) ============

    /**
     * @notice Process incoming CRE report. Called by KeystoneForwarder only.
     * @dev The Forwarder has already validated CRE signatures. We validate
     *      identity, bond, and First-Commit-Wins locking.
     */
    function _processReport(bytes calldata report) internal override {
        (
            bytes32 claimHash,
            bytes32 evidenceHash,
            bytes32 reportHash,
            bytes32 agentId,
            int256  value
        ) = abi.decode(report, (bytes32, bytes32, bytes32, bytes32, int256));

        _submitAttestation(claimHash, evidenceHash, reportHash, agentId, value);
    }

    // ============ Core Submission Logic ============

    function _submitAttestation(
        bytes32 claimHash,
        bytes32 evidenceHash,
        bytes32 reportHash,
        bytes32 agentId,
        int256  value
    ) internal {
        if (agentId == bytes32(0)) revert ZeroAgentId();

        // ERC-8004 identity checks
        if (!isAgentRegistered(agentId)) revert AgentNotRegistered(agentId);
        if (!isAgentActive(agentId)) revert AgentNotActive(agentId);

        // First-Commit-Wins: revert if claimHash is already locked
        if (claimSlots[claimHash] != bytes32(0)) {
            revert ClaimAlreadyLocked(claimHash, claimSlots[claimHash]);
        }

        // Derive attestationId
        bytes32 attestationId = keccak256(abi.encode(reportHash, agentId));
        if (_attestations[attestationId].attestedAt != 0) {
            revert AttestationExists(attestationId);
        }

        // Lock bond
        if (agentBonds[agentId] < MIN_BOND) {
            revert InsufficientBond(agentBonds[agentId], MIN_BOND);
        }
        uint256 bondAmount = MIN_BOND;
        agentBonds[agentId] -= bondAmount;

        // Store attestation
        _attestations[attestationId] = Attestation({
            attestationId: attestationId,
            claimHash:     claimHash,
            evidenceHash:  evidenceHash,
            reportHash:    reportHash,
            agentId:       agentId,
            value:         value,
            attestedAt:    block.timestamp,
            bond:          bondAmount,
            status:        STATUS_PENDING
        });

        // Lock the claimHash slot
        claimSlots[claimHash] = attestationId;
        attestationCount++;

        emit AttestationSubmitted(attestationId, claimHash, agentId, value, bondAmount);
    }

    // ============ Lifecycle ============

    /**
     * @notice Finalize an attestation after the challenge window. Anyone can call.
     */
    function finalizeAttestation(bytes32 attestationId) external {
        Attestation storage att = _attestations[attestationId];
        if (att.attestedAt == 0) revert AttestationNotFound(attestationId);
        if (att.status != STATUS_PENDING) revert NotPending(attestationId, att.status);

        uint256 expiresAt = att.attestedAt + CHALLENGE_WINDOW;
        if (block.timestamp < expiresAt) {
            revert ChallengeWindowActive(attestationId, expiresAt);
        }

        att.status = STATUS_FINALIZED;

        // Return bond to agent
        agentBonds[att.agentId] += att.bond;

        emit AttestationFinalized(attestationId, att.claimHash);
    }

    /**
     * @notice Dispute a pending attestation. Requires matching bond.
     *         Hackathon-grade: slashes immediately without competing CRE report.
     *         Production: competing CRE execution + comparison.
     *
     *         Economics: disputor's bond is burned (sent to treasury/contract).
     *         Disputor receives only the attester's original bond as reward.
     *         Net: disputor risks `att.bond` to gain `att.bond` — symmetric game.
     */
    function disputeAttestation(bytes32 attestationId) external payable {
        Attestation storage att = _attestations[attestationId];
        if (att.attestedAt == 0) revert AttestationNotFound(attestationId);
        if (att.status != STATUS_PENDING) revert NotPending(attestationId, att.status);

        uint256 expiresAt = att.attestedAt + CHALLENGE_WINDOW;
        if (block.timestamp >= expiresAt) {
            revert ChallengeWindowExpired(attestationId);
        }

        if (msg.value < att.bond) {
            revert InsufficientBond(msg.value, att.bond);
        }

        att.status = STATUS_SLASHED;

        // Disputor receives the attester's bond as reward.
        // Disputor's own stake (msg.value) stays in the contract as treasury/reserve.
        uint256 reward = att.bond;
        att.bond = 0;

        claimSlots[att.claimHash] = bytes32(0);

        payable(msg.sender).transfer(reward);

        emit AttestationSlashed(attestationId, att.claimHash, msg.sender);
    }

    // ============ Metadata (called by MCP server after CRE write) ============

    /**
     * @notice Emit human-readable metadata for indexers. Anyone can call
     *         as long as the attestation exists.
     */
    function emitMetadata(
        bytes32 attestationId,
        string calldata domain,
        string calldata periodId,
        string calldata metricId,
        string calldata unit,
        string calldata evidenceUrl
    ) external {
        if (_attestations[attestationId].attestedAt == 0) {
            revert AttestationNotFound(attestationId);
        }
        emit AttestationMetadata(attestationId, domain, periodId, metricId, unit, evidenceUrl);
    }

    // ============ Read Functions ============

    function getAttestation(bytes32 attestationId)
        external view returns (Attestation memory)
    {
        return _attestations[attestationId];
    }

    /**
     * @notice O(1) canonical lookup. Returns the finalized value for a claimHash.
     *         Reverts if no attestation exists or if it is not yet finalized.
     */
    function getFinalizedClaim(bytes32 claimHash)
        external view returns (int256 value, bytes32 attestationId, bytes32 agentId)
    {
        attestationId = claimSlots[claimHash];
        require(attestationId != bytes32(0), "no attestation for claim");

        Attestation storage att = _attestations[attestationId];
        require(att.status == STATUS_FINALIZED, "not finalized");

        return (att.value, att.attestationId, att.agentId);
    }

    /**
     * @notice Check if a claimHash slot is occupied (pending or finalized)
     */
    function isClaimLocked(bytes32 claimHash) external view returns (bool) {
        return claimSlots[claimHash] != bytes32(0);
    }

    /**
     * @notice Get the status of a claimHash slot
     */
    function getClaimStatus(bytes32 claimHash)
        external view returns (uint8 status, bytes32 attestationId)
    {
        attestationId = claimSlots[claimHash];
        if (attestationId == bytes32(0)) return (255, bytes32(0)); // 255 = empty
        return (_attestations[attestationId].status, attestationId);
    }

    // ============ ERC-8004 Helpers ============

    function isAgentRegistered(bytes32 agentId) public view returns (bool) {
        try agentRegistry.ownerOf(uint256(agentId)) returns (address agentOwner) {
            return agentOwner != address(0);
        } catch {
            return false;
        }
    }

    function isAgentActive(bytes32 agentId) public view returns (bool) {
        if (!isAgentRegistered(agentId)) return false;
        try agentRegistry.isActive(uint256(agentId)) returns (bool active) {
            return active;
        } catch {
            return true; // backward compat: if isActive() not implemented, assume active
        }
    }

    function getAgentOwner(bytes32 agentId) public view returns (address) {
        try agentRegistry.ownerOf(uint256(agentId)) returns (address agentOwner) {
            return agentOwner;
        } catch {
            return address(0);
        }
    }

    // ============ Internal ============

    function _requireAgentOwner(bytes32 agentId) internal view {
        if (agentId == bytes32(0)) revert ZeroAgentId();
        address agentOwner = getAgentOwner(agentId);
        if (agentOwner == address(0)) revert AgentNotRegistered(agentId);
        if (msg.sender != agentOwner) revert NotAgentOwner(agentId, msg.sender, agentOwner);
    }

    // ============ Hash Helpers (for off-chain tooling) ============

    function computeClaimHash(
        bytes32 domainHash,
        bytes32 periodHash,
        bytes32 metricHash
    ) external pure returns (bytes32) {
        return keccak256(abi.encode(domainHash, periodHash, metricHash));
    }

    function hashString(string calldata s) external pure returns (bytes32) {
        return keccak256(bytes(s));
    }
}
