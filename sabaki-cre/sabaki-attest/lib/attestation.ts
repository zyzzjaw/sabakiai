/**
 * Attestation Module
 * 
 * Handles claim/attestation hash derivation.
 * The hash chain binds: claim -> evidence -> normalized -> excerpt -> prompt -> response
 * 
 * CRITICAL: Hash derivation must match the on-chain verification in AttestationRegistry.sol
 */

import { keccak256, encodeAbiParameters, parseAbiParameters, toBytes } from "viem"

export type Claim = {
  ticker: string
  periodId: string      // e.g., "CY2025Q4"
  metricId: string      // e.g., "non-gaap:EPS"
  value: bigint         // Fixed-point 6 decimals (e.g., 1520000n = $1.52)
  unit: string          // e.g., "USD/share"
}

export type AttestationHashes = {
  claimHash: `0x${string}`
  evidenceHash: `0x${string}`
  normalizedHash: `0x${string}`
  excerptHash: `0x${string}`
  promptTemplateHash: `0x${string}`
  responseHash: `0x${string}`
  attestationId: `0x${string}`
}

export type Attestation = AttestationHashes & {
  claim: Claim
  agentId: `0x${string}`
  modelAgreement: number
  modelTotal: number
  evidenceUrl: string
  evidenceSnapshotUrl: string
}

/**
 * Compute claimHash from claim fields.
 * Must match Solidity: keccak256(abi.encode(keccak256(ticker), keccak256(periodId), ...))
 */
export function computeClaimHash(claim: Claim): `0x${string}` {
  // Hash each string field first (matches Solidity bytes casting)
  const tickerHash = keccak256(toBytes(claim.ticker))
  const periodIdHash = keccak256(toBytes(claim.periodId))
  const metricIdHash = keccak256(toBytes(claim.metricId))
  const unitHash = keccak256(toBytes(claim.unit))
  
  // ABI encode the hashes + value
  const encoded = encodeAbiParameters(
    parseAbiParameters("bytes32, bytes32, bytes32, int256, bytes32"),
    [tickerHash, periodIdHash, metricIdHash, claim.value, unitHash]
  )
  
  return keccak256(encoded) as `0x${string}`
}

/**
 * Compute attestationId from full hash chain.
 * Must match Solidity verification in AttestationRegistry._processReport()
 */
export function computeAttestationId(
  claimHash: `0x${string}`,
  evidenceHash: `0x${string}`,
  normalizedHash: `0x${string}`,
  excerptHash: `0x${string}`,
  promptTemplateHash: `0x${string}`,
  responseHash: `0x${string}`
): `0x${string}` {
  const encoded = encodeAbiParameters(
    parseAbiParameters("bytes32, bytes32, bytes32, bytes32, bytes32, bytes32"),
    [claimHash, evidenceHash, normalizedHash, excerptHash, promptTemplateHash, responseHash]
  )
  
  return keccak256(encoded) as `0x${string}`
}

/**
 * Build full attestation from components.
 */
export function buildAttestation(params: {
  claim: Claim
  evidenceHash: `0x${string}`
  normalizedHash: `0x${string}`
  excerptHash: `0x${string}`
  promptTemplateHash: `0x${string}`
  responseHash: `0x${string}`
  agentId: `0x${string}`
  modelAgreement: number
  modelTotal: number
  evidenceUrl: string
  evidenceSnapshotUrl: string
}): Attestation {
  const claimHash = computeClaimHash(params.claim)
  
  const attestationId = computeAttestationId(
    claimHash,
    params.evidenceHash,
    params.normalizedHash,
    params.excerptHash,
    params.promptTemplateHash,
    params.responseHash
  )
  
  return {
    claim: params.claim,
    claimHash,
    evidenceHash: params.evidenceHash,
    normalizedHash: params.normalizedHash,
    excerptHash: params.excerptHash,
    promptTemplateHash: params.promptTemplateHash,
    responseHash: params.responseHash,
    attestationId,
    agentId: params.agentId,
    modelAgreement: params.modelAgreement,
    modelTotal: params.modelTotal,
    evidenceUrl: params.evidenceUrl,
    evidenceSnapshotUrl: params.evidenceSnapshotUrl,
  }
}

/**
 * Convert a decimal number to fixed-point bigint (6 decimals).
 * e.g., 1.52 -> 1520000n
 */
export function toFixedPoint(value: number, decimals: number = 6): bigint {
  const multiplier = 10 ** decimals
  return BigInt(Math.round(value * multiplier))
}

/**
 * Convert fixed-point bigint back to decimal.
 * e.g., 1520000n -> 1.52
 */
export function fromFixedPoint(value: bigint, decimals: number = 6): number {
  const multiplier = 10 ** decimals
  return Number(value) / multiplier
}

/**
 * Hash text content (for excerpt, prompt template, etc.)
 */
export function hashText(text: string): `0x${string}` {
  return keccak256(toBytes(text)) as `0x${string}`
}
