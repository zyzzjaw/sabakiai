/**
 * ABI for current AttestationRegistry contract.
 */
export const ATTESTATION_REGISTRY_ABI = [
  // --- reads ---
  {
    type: "function",
    name: "forwarder",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "MIN_BOND",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "CHALLENGE_WINDOW",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "agentBonds",
    stateMutability: "view",
    inputs: [{ name: "agentId", type: "bytes32" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "claimSlots",
    stateMutability: "view",
    inputs: [{ name: "claimHash", type: "bytes32" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "attestationCount",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "getAttestation",
    stateMutability: "view",
    inputs: [{ name: "attestationId", type: "bytes32" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "attestationId", type: "bytes32" },
          { name: "claimHash", type: "bytes32" },
          { name: "evidenceHash", type: "bytes32" },
          { name: "reportHash", type: "bytes32" },
          { name: "agentId", type: "bytes32" },
          { name: "value", type: "int256" },
          { name: "attestedAt", type: "uint256" },
          { name: "bond", type: "uint256" },
          { name: "status", type: "uint8" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "getFinalizedClaim",
    stateMutability: "view",
    inputs: [{ name: "claimHash", type: "bytes32" }],
    outputs: [
      { name: "value", type: "int256" },
      { name: "attestationId", type: "bytes32" },
      { name: "agentId", type: "bytes32" },
    ],
  },
  {
    type: "function",
    name: "getClaimStatus",
    stateMutability: "view",
    inputs: [{ name: "claimHash", type: "bytes32" }],
    outputs: [
      { name: "status", type: "uint8" },
      { name: "attestationId", type: "bytes32" },
    ],
  },
  {
    type: "function",
    name: "isClaimLocked",
    stateMutability: "view",
    inputs: [{ name: "claimHash", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "isAgentRegistered",
    stateMutability: "view",
    inputs: [{ name: "agentId", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "isAgentActive",
    stateMutability: "view",
    inputs: [{ name: "agentId", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "getAgentOwner",
    stateMutability: "view",
    inputs: [{ name: "agentId", type: "bytes32" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "computeClaimHash",
    stateMutability: "pure",
    inputs: [
      { name: "domainHash", type: "bytes32" },
      { name: "periodHash", type: "bytes32" },
      { name: "metricHash", type: "bytes32" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "hashString",
    stateMutability: "pure",
    inputs: [{ name: "s", type: "string" }],
    outputs: [{ name: "", type: "bytes32" }],
  },

  // --- writes ---
  {
    type: "function",
    name: "depositBond",
    stateMutability: "payable",
    inputs: [{ name: "agentId", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "withdrawBond",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agentId", type: "bytes32" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "onReport",
    stateMutability: "nonpayable",
    inputs: [
      { name: "metadata", type: "bytes" },
      { name: "report", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "finalizeAttestation",
    stateMutability: "nonpayable",
    inputs: [{ name: "attestationId", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "disputeAttestation",
    stateMutability: "payable",
    inputs: [{ name: "attestationId", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "emitMetadata",
    stateMutability: "nonpayable",
    inputs: [
      { name: "attestationId", type: "bytes32" },
      { name: "domain", type: "string" },
      { name: "periodId", type: "string" },
      { name: "metricId", type: "string" },
      { name: "unit", type: "string" },
      { name: "evidenceUrl", type: "string" },
    ],
    outputs: [],
  },

  // --- events ---
  {
    type: "event",
    name: "AttestationSubmitted",
    inputs: [
      { indexed: true, name: "attestationId", type: "bytes32" },
      { indexed: true, name: "claimHash", type: "bytes32" },
      { indexed: true, name: "agentId", type: "bytes32" },
      { indexed: false, name: "value", type: "int256" },
      { indexed: false, name: "bond", type: "uint256" },
    ],
  },
  {
    type: "event",
    name: "AttestationFinalized",
    inputs: [
      { indexed: true, name: "attestationId", type: "bytes32" },
      { indexed: true, name: "claimHash", type: "bytes32" },
    ],
  },
  {
    type: "event",
    name: "AttestationMetadata",
    inputs: [
      { indexed: true, name: "attestationId", type: "bytes32" },
      { indexed: false, name: "domain", type: "string" },
      { indexed: false, name: "periodId", type: "string" },
      { indexed: false, name: "metricId", type: "string" },
      { indexed: false, name: "unit", type: "string" },
      { indexed: false, name: "evidenceUrl", type: "string" },
    ],
  },

  // --- errors ---
  {
    type: "error",
    name: "NotPending",
    inputs: [
      { name: "attestationId", type: "bytes32" },
      { name: "currentStatus", type: "uint8" },
    ],
  },
  {
    type: "error",
    name: "ClaimAlreadyLocked",
    inputs: [
      { name: "claimHash", type: "bytes32" },
      { name: "existingAttestationId", type: "bytes32" },
    ],
  },
  {
    type: "error",
    name: "AttestationNotFound",
    inputs: [{ name: "attestationId", type: "bytes32" }],
  },
  {
    type: "error",
    name: "InsufficientBond",
    inputs: [
      { name: "agentId", type: "bytes32" },
      { name: "required", type: "uint256" },
      { name: "available", type: "uint256" },
    ],
  },
  {
    type: "error",
    name: "NotAgentOwner",
    inputs: [
      { name: "agentId", type: "bytes32" },
      { name: "caller", type: "address" },
    ],
  },
] as const;

/**
 * Backward-compat name used by existing scripts.
 */
export const AttestationRegistryABI = ATTESTATION_REGISTRY_ABI;

export const ERC8004_AGENT_REGISTRY_ABI = [
  {
    type: "function",
    name: "register",
    stateMutability: "nonpayable",
    inputs: [{ name: "tokenURI", type: "string" }],
    outputs: [{ name: "agentId", type: "uint256" }],
  },
  {
    type: "function",
    name: "ownerOf",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "event",
    name: "Transfer",
    inputs: [
      { indexed: true, name: "from", type: "address" },
      { indexed: true, name: "to", type: "address" },
      { indexed: true, name: "tokenId", type: "uint256" },
    ],
  },
] as const;
