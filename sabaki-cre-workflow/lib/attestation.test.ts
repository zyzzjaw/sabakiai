/**
 * Tests for attestation hash derivation
 * 
 * Critical: These tests verify the hash chain is computed correctly.
 * Any failure here means on-chain verification will fail.
 */

import {
  computeClaimHash,
  computeAttestationId,
  buildAttestation,
  toFixedPoint,
  fromFixedPoint,
  hashText,
  type Claim,
} from "./attestation.js"

describe("computeClaimHash", () => {
  const testClaim: Claim = {
    ticker: "AAPL",
    periodId: "CY2025Q4",
    metricId: "non-gaap:EPS",
    value: 1520000n, // $1.52
    unit: "USD/share",
  }

  it("produces deterministic hash for same claim", () => {
    const hash1 = computeClaimHash(testClaim)
    const hash2 = computeClaimHash(testClaim)

    expect(hash1).toBe(hash2)
  })

  it("returns valid 32-byte hex hash", () => {
    const hash = computeClaimHash(testClaim)

    expect(hash).toMatch(/^0x[a-f0-9]{64}$/)
  })

  it("produces different hash for different ticker", () => {
    const claim2 = { ...testClaim, ticker: "MSFT" }

    const hash1 = computeClaimHash(testClaim)
    const hash2 = computeClaimHash(claim2)

    expect(hash1).not.toBe(hash2)
  })

  it("produces different hash for different value", () => {
    const claim2 = { ...testClaim, value: 1530000n }

    const hash1 = computeClaimHash(testClaim)
    const hash2 = computeClaimHash(claim2)

    expect(hash1).not.toBe(hash2)
  })

  it("produces different hash for different period", () => {
    const claim2 = { ...testClaim, periodId: "CY2025Q3" }

    const hash1 = computeClaimHash(testClaim)
    const hash2 = computeClaimHash(claim2)

    expect(hash1).not.toBe(hash2)
  })
})

describe("computeAttestationId", () => {
  const hashes = {
    claimHash: "0x1111111111111111111111111111111111111111111111111111111111111111" as `0x${string}`,
    evidenceHash: "0x2222222222222222222222222222222222222222222222222222222222222222" as `0x${string}`,
    normalizedHash: "0x3333333333333333333333333333333333333333333333333333333333333333" as `0x${string}`,
    excerptHash: "0x4444444444444444444444444444444444444444444444444444444444444444" as `0x${string}`,
    promptTemplateHash: "0x5555555555555555555555555555555555555555555555555555555555555555" as `0x${string}`,
    responseHash: "0x6666666666666666666666666666666666666666666666666666666666666666" as `0x${string}`,
  }

  it("produces deterministic hash for same inputs", () => {
    const id1 = computeAttestationId(
      hashes.claimHash,
      hashes.evidenceHash,
      hashes.normalizedHash,
      hashes.excerptHash,
      hashes.promptTemplateHash,
      hashes.responseHash
    )
    const id2 = computeAttestationId(
      hashes.claimHash,
      hashes.evidenceHash,
      hashes.normalizedHash,
      hashes.excerptHash,
      hashes.promptTemplateHash,
      hashes.responseHash
    )

    expect(id1).toBe(id2)
  })

  it("returns valid 32-byte hex hash", () => {
    const id = computeAttestationId(
      hashes.claimHash,
      hashes.evidenceHash,
      hashes.normalizedHash,
      hashes.excerptHash,
      hashes.promptTemplateHash,
      hashes.responseHash
    )

    expect(id).toMatch(/^0x[a-f0-9]{64}$/)
  })

  it("changes if any input hash changes", () => {
    const original = computeAttestationId(
      hashes.claimHash,
      hashes.evidenceHash,
      hashes.normalizedHash,
      hashes.excerptHash,
      hashes.promptTemplateHash,
      hashes.responseHash
    )

    // Change evidence hash
    const modified = computeAttestationId(
      hashes.claimHash,
      "0x7777777777777777777777777777777777777777777777777777777777777777" as `0x${string}`,
      hashes.normalizedHash,
      hashes.excerptHash,
      hashes.promptTemplateHash,
      hashes.responseHash
    )

    expect(original).not.toBe(modified)
  })
})

describe("buildAttestation", () => {
  it("builds complete attestation with computed hashes", () => {
    const attestation = buildAttestation({
      claim: {
        ticker: "AAPL",
        periodId: "CY2025Q4",
        metricId: "non-gaap:EPS",
        value: 1520000n,
        unit: "USD/share",
      },
      evidenceHash: "0x2222222222222222222222222222222222222222222222222222222222222222" as `0x${string}`,
      normalizedHash: "0x3333333333333333333333333333333333333333333333333333333333333333" as `0x${string}`,
      excerptHash: "0x4444444444444444444444444444444444444444444444444444444444444444" as `0x${string}`,
      promptTemplateHash: "0x5555555555555555555555555555555555555555555555555555555555555555" as `0x${string}`,
      responseHash: "0x6666666666666666666666666666666666666666666666666666666666666666" as `0x${string}`,
      agentId: "0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890" as `0x${string}`,
      modelAgreement: 3,
      modelTotal: 3,
      evidenceUrl: "https://sec.gov/example",
      evidenceSnapshotUrl: "ipfs://Qm...",
    })

    // Has all required fields
    expect(attestation.claim.ticker).toBe("AAPL")
    expect(attestation.claimHash).toMatch(/^0x[a-f0-9]{64}$/)
    expect(attestation.attestationId).toMatch(/^0x[a-f0-9]{64}$/)
    expect(attestation.modelAgreement).toBe(3)

    // Computed claimHash should be deterministic
    const expectedClaimHash = computeClaimHash(attestation.claim)
    expect(attestation.claimHash).toBe(expectedClaimHash)

    // Computed attestationId should be deterministic
    const expectedAttestationId = computeAttestationId(
      attestation.claimHash,
      attestation.evidenceHash,
      attestation.normalizedHash,
      attestation.excerptHash,
      attestation.promptTemplateHash,
      attestation.responseHash
    )
    expect(attestation.attestationId).toBe(expectedAttestationId)
  })
})

describe("fixed point conversion", () => {
  it("converts decimal to fixed point", () => {
    expect(toFixedPoint(1.52)).toBe(1520000n)
    expect(toFixedPoint(0.01)).toBe(10000n)
    expect(toFixedPoint(-0.50)).toBe(-500000n)
    expect(toFixedPoint(100)).toBe(100000000n)
  })

  it("converts fixed point back to decimal", () => {
    expect(fromFixedPoint(1520000n)).toBe(1.52)
    expect(fromFixedPoint(10000n)).toBe(0.01)
    expect(fromFixedPoint(-500000n)).toBe(-0.5)
    expect(fromFixedPoint(100000000n)).toBe(100)
  })

  it("round-trips correctly", () => {
    const original = 1.52
    const fixedPoint = toFixedPoint(original)
    const back = fromFixedPoint(fixedPoint)

    expect(back).toBe(original)
  })
})

describe("hashText", () => {
  it("produces deterministic hash", () => {
    const text = "This is a test excerpt."
    const hash1 = hashText(text)
    const hash2 = hashText(text)

    expect(hash1).toBe(hash2)
  })

  it("returns valid hex hash", () => {
    const hash = hashText("test")

    expect(hash).toMatch(/^0x[a-f0-9]{64}$/)
  })
})
