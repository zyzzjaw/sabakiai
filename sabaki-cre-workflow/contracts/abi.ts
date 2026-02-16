/**
 * AttestationRegistry Contract ABI
 * 
 * This ABI matches the Solidity contract in arbigrant.md Section 6.1.
 * The contract extends CRE's ReceiverTemplate and stores verified attestations.
 */

export const AttestationRegistryABI = [
  // Read functions
  {
    name: "getAttestation",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "attestationId", type: "bytes32" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "claimHash", type: "bytes32" },
          { name: "evidenceHash", type: "bytes32" },
          { name: "normalizedHash", type: "bytes32" },
          { name: "excerptHash", type: "bytes32" },
          { name: "promptTemplateHash", type: "bytes32" },
          { name: "responseHash", type: "bytes32" },
          { name: "attestationId", type: "bytes32" },
          { name: "agentId", type: "bytes32" },
          {
            name: "claim",
            type: "tuple",
            components: [
              { name: "ticker", type: "string" },
              { name: "periodId", type: "string" },
              { name: "metricId", type: "string" },
              { name: "value", type: "int256" },
              { name: "unit", type: "string" },
            ],
          },
          { name: "modelAgreement", type: "uint8" },
          { name: "modelTotal", type: "uint8" },
          { name: "evidenceUrl", type: "string" },
          { name: "evidenceSnapshotUrl", type: "string" },
          { name: "attestedAt", type: "uint256" },
        ],
      },
    ],
  },
  {
    name: "getLatestForTicker",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "ticker", type: "string" },
      { name: "periodId", type: "string" },
    ],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "claimHash", type: "bytes32" },
          { name: "evidenceHash", type: "bytes32" },
          { name: "normalizedHash", type: "bytes32" },
          { name: "excerptHash", type: "bytes32" },
          { name: "promptTemplateHash", type: "bytes32" },
          { name: "responseHash", type: "bytes32" },
          { name: "attestationId", type: "bytes32" },
          { name: "agentId", type: "bytes32" },
          {
            name: "claim",
            type: "tuple",
            components: [
              { name: "ticker", type: "string" },
              { name: "periodId", type: "string" },
              { name: "metricId", type: "string" },
              { name: "value", type: "int256" },
              { name: "unit", type: "string" },
            ],
          },
          { name: "modelAgreement", type: "uint8" },
          { name: "modelTotal", type: "uint8" },
          { name: "evidenceUrl", type: "string" },
          { name: "evidenceSnapshotUrl", type: "string" },
          { name: "attestedAt", type: "uint256" },
        ],
      },
    ],
  },
  {
    name: "getValue",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "ticker", type: "string" },
      { name: "periodId", type: "string" },
    ],
    outputs: [
      { name: "value", type: "int256" },
      { name: "attestedAt", type: "uint256" },
      { name: "agentId", type: "bytes32" },
    ],
  },
  {
    name: "hasAttestation",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "ticker", type: "string" },
      { name: "periodId", type: "string" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    name: "attestationCount",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "getAttestationsForTicker",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "ticker", type: "string" },
      { name: "periodId", type: "string" },
    ],
    outputs: [{ name: "", type: "bytes32[]" }],
  },
  // Write functions
  {
    name: "writeAttestation",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "att",
        type: "tuple",
        components: [
          { name: "claimHash", type: "bytes32" },
          { name: "evidenceHash", type: "bytes32" },
          { name: "normalizedHash", type: "bytes32" },
          { name: "excerptHash", type: "bytes32" },
          { name: "promptTemplateHash", type: "bytes32" },
          { name: "responseHash", type: "bytes32" },
          { name: "attestationId", type: "bytes32" },
          { name: "agentId", type: "bytes32" },
          {
            name: "claim",
            type: "tuple",
            components: [
              { name: "ticker", type: "string" },
              { name: "periodId", type: "string" },
              { name: "metricId", type: "string" },
              { name: "value", type: "int256" },
              { name: "unit", type: "string" },
            ],
          },
          { name: "modelAgreement", type: "uint8" },
          { name: "modelTotal", type: "uint8" },
          { name: "evidenceUrl", type: "string" },
          { name: "evidenceSnapshotUrl", type: "string" },
          { name: "attestedAt", type: "uint256" },
        ],
      },
    ],
    outputs: [],
  },
  // Events
  {
    name: "AttestationReceived",
    type: "event",
    inputs: [
      { name: "attestationId", type: "bytes32", indexed: true },
      { name: "claimHash", type: "bytes32", indexed: true },
      { name: "ticker", type: "string", indexed: false },
      { name: "periodId", type: "string", indexed: false },
      { name: "metricId", type: "string", indexed: false },
      { name: "value", type: "int256", indexed: false },
      { name: "modelAgreement", type: "uint8", indexed: false },
    ],
  },
  {
    name: "AttestationFinalized",
    type: "event",
    inputs: [
      { name: "attestationId", type: "bytes32", indexed: true },
      { name: "claimHash", type: "bytes32", indexed: true },
    ],
  },
] as const
