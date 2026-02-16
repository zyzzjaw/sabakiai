/**
 * AttestationRegistry ABI (hash-only, CRE 5KB compliant)
 */
export const ATTESTATION_REGISTRY_ABI = [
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
          { name: "tickerHash", type: "bytes32" },
          { name: "periodHash", type: "bytes32" },
          { name: "metricHash", type: "bytes32" },
          { name: "unitHash", type: "bytes32" },
          { name: "value", type: "int256" },
          { name: "modelAgreement", type: "uint8" },
          { name: "modelTotal", type: "uint8" },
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
      { name: "tickerHash", type: "bytes32" },
      { name: "periodHash", type: "bytes32" },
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
      { name: "tickerHash", type: "bytes32" },
      { name: "periodHash", type: "bytes32" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    name: "getLatestForTicker",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "tickerHash", type: "bytes32" },
      { name: "periodHash", type: "bytes32" },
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
          { name: "tickerHash", type: "bytes32" },
          { name: "periodHash", type: "bytes32" },
          { name: "metricHash", type: "bytes32" },
          { name: "unitHash", type: "bytes32" },
          { name: "value", type: "int256" },
          { name: "modelAgreement", type: "uint8" },
          { name: "modelTotal", type: "uint8" },
          { name: "attestedAt", type: "uint256" },
        ],
      },
    ],
  },
  {
    name: "getAttestationsForTicker",
    type: "function",
    stateMutability: "view",
    inputs: [
      { name: "tickerHash", type: "bytes32" },
      { name: "periodHash", type: "bytes32" },
    ],
    outputs: [{ name: "", type: "bytes32[]" }],
  },
  {
    name: "attestationCount",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    name: "isAgentRegistered",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "agentId", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    name: "isAgentActive",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "agentId", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    name: "hashString",
    type: "function",
    stateMutability: "pure",
    inputs: [{ name: "s", type: "string" }],
    outputs: [{ name: "", type: "bytes32" }],
  },
  // Write function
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
          { name: "tickerHash", type: "bytes32" },
          { name: "periodHash", type: "bytes32" },
          { name: "metricHash", type: "bytes32" },
          { name: "unitHash", type: "bytes32" },
          { name: "value", type: "int256" },
          { name: "modelAgreement", type: "uint8" },
          { name: "modelTotal", type: "uint8" },
          { name: "attestedAt", type: "uint256" },
        ],
      },
    ],
    outputs: [],
  },
  // Events
  {
    name: "AttestationStored",
    type: "event",
    inputs: [
      { name: "attestationId", type: "bytes32", indexed: true },
      { name: "claimHash", type: "bytes32", indexed: true },
      { name: "agentId", type: "bytes32", indexed: true },
      { name: "tickerHash", type: "bytes32", indexed: false },
      { name: "periodHash", type: "bytes32", indexed: false },
      { name: "metricHash", type: "bytes32", indexed: false },
      { name: "value", type: "int256", indexed: false },
      { name: "modelAgreement", type: "uint8", indexed: false },
      { name: "modelTotal", type: "uint8", indexed: false },
    ],
  },
] as const;

/**
 * Attestation struct type (hash-only)
 */
export interface AttestationStruct {
  claimHash: `0x${string}`;
  evidenceHash: `0x${string}`;
  normalizedHash: `0x${string}`;
  excerptHash: `0x${string}`;
  promptTemplateHash: `0x${string}`;
  responseHash: `0x${string}`;
  attestationId: `0x${string}`;
  agentId: `0x${string}`;
  tickerHash: `0x${string}`;
  periodHash: `0x${string}`;
  metricHash: `0x${string}`;
  unitHash: `0x${string}`;
  value: bigint;
  modelAgreement: number;
  modelTotal: number;
  attestedAt: bigint;
}
