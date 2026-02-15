/**
 * Tests for Sabaki extraction engine
 * 
 * These tests verify:
 * 1. Prompt rendering
 * 2. Numeric value parsing
 * 3. Consensus computation
 * 4. Response hash determinism
 */

import {
  renderPrompt,
  parseNumericValue,
  computeConsensus,
  computeResponseHash,
  hashPromptTemplate,
  DEFAULT_EPS_PROMPT,
  type ModelResponse,
  type PromptTemplate,
} from "./sabaki-engine.js"

describe("renderPrompt", () => {
  const template: PromptTemplate = {
    id: "test",
    version: "1.0.0",
    system: "You are a test assistant.",
    userTemplate: "Extract {{metric_id}} from:\n{{document}}",
  }

  it("replaces placeholders", () => {
    const result = renderPrompt(template, "Document text here", "non-gaap:EPS")

    expect(result).toContain("Document text here")
    expect(result).toContain("non-gaap:EPS")
    expect(result).not.toContain("{{document}}")
    expect(result).not.toContain("{{metric_id}}")
  })
})

describe("parseNumericValue", () => {
  it("parses number value", () => {
    const output = JSON.stringify({ value: 1.52 })
    const result = parseNumericValue(output, "eps")

    expect(result).toBe(1520000n)
  })

  it("parses string value", () => {
    const output = JSON.stringify({ value: "1.52" })
    const result = parseNumericValue(output, "eps")

    expect(result).toBe(1520000n)
  })

  it("parses value with dollar sign", () => {
    const output = JSON.stringify({ value: "$1.52" })
    const result = parseNumericValue(output, "eps")

    expect(result).toBe(1520000n)
  })

  it("parses value with commas", () => {
    const output = JSON.stringify({ value: "1,234.56" })
    const result = parseNumericValue(output, "eps")

    expect(result).toBe(1234560000n)
  })

  it("finds eps field", () => {
    const output = JSON.stringify({ eps: 1.52, other: "stuff" })
    const result = parseNumericValue(output, "eps")

    expect(result).toBe(1520000n)
  })

  it("finds EPS field (uppercase)", () => {
    const output = JSON.stringify({ EPS: 1.52 })
    const result = parseNumericValue(output, "eps")

    expect(result).toBe(1520000n)
  })

  it("finds adjusted_eps field", () => {
    const output = JSON.stringify({ adjusted_eps: 1.52 })
    const result = parseNumericValue(output, "eps")

    expect(result).toBe(1520000n)
  })

  it("returns null for invalid JSON", () => {
    const result = parseNumericValue("not json", "eps")

    expect(result).toBeNull()
  })

  it("returns null for missing value", () => {
    const output = JSON.stringify({ confidence: "high" })
    const result = parseNumericValue(output, "eps")

    expect(result).toBeNull()
  })

  it("handles negative values", () => {
    const output = JSON.stringify({ value: -0.25 })
    const result = parseNumericValue(output, "eps")

    expect(result).toBe(-250000n)
  })
})

describe("computeConsensus", () => {
  it("finds majority value", () => {
    const responses: ModelResponse[] = [
      { modelId: "a", rawOutput: "", parsedValue: 1520000n, timestamp: 0 },
      { modelId: "b", rawOutput: "", parsedValue: 1520000n, timestamp: 0 },
      { modelId: "c", rawOutput: "", parsedValue: 1530000n, timestamp: 0 },
    ]

    const { consensusValue, maxCount } = computeConsensus(responses)

    expect(consensusValue).toBe(1520000n)
    expect(maxCount).toBe(2)
  })

  it("handles unanimous agreement", () => {
    const responses: ModelResponse[] = [
      { modelId: "a", rawOutput: "", parsedValue: 1520000n, timestamp: 0 },
      { modelId: "b", rawOutput: "", parsedValue: 1520000n, timestamp: 0 },
      { modelId: "c", rawOutput: "", parsedValue: 1520000n, timestamp: 0 },
    ]

    const { consensusValue, maxCount } = computeConsensus(responses)

    expect(consensusValue).toBe(1520000n)
    expect(maxCount).toBe(3)
  })

  it("handles no agreement", () => {
    const responses: ModelResponse[] = [
      { modelId: "a", rawOutput: "", parsedValue: 1520000n, timestamp: 0 },
      { modelId: "b", rawOutput: "", parsedValue: 1530000n, timestamp: 0 },
      { modelId: "c", rawOutput: "", parsedValue: 1540000n, timestamp: 0 },
    ]

    const { consensusValue, maxCount } = computeConsensus(responses)

    // Each has count 1, returns one of them
    expect(maxCount).toBe(1)
  })

  it("ignores null values", () => {
    const responses: ModelResponse[] = [
      { modelId: "a", rawOutput: "", parsedValue: 1520000n, timestamp: 0 },
      { modelId: "b", rawOutput: "", parsedValue: null, timestamp: 0 },
      { modelId: "c", rawOutput: "", parsedValue: 1520000n, timestamp: 0 },
    ]

    const { consensusValue, maxCount } = computeConsensus(responses)

    expect(consensusValue).toBe(1520000n)
    expect(maxCount).toBe(2)
  })

  it("handles all null values", () => {
    const responses: ModelResponse[] = [
      { modelId: "a", rawOutput: "", parsedValue: null, timestamp: 0 },
      { modelId: "b", rawOutput: "", parsedValue: null, timestamp: 0 },
    ]

    const { consensusValue, maxCount } = computeConsensus(responses)

    expect(consensusValue).toBe(0n)
    expect(maxCount).toBe(0)
  })
})

describe("computeResponseHash", () => {
  const responses: ModelResponse[] = [
    { modelId: "model-b", rawOutput: '{"value": 1.52}', parsedValue: 1520000n, timestamp: 100 },
    { modelId: "model-a", rawOutput: '{"value": 1.52}', parsedValue: 1520000n, timestamp: 200 },
  ]

  it("produces deterministic hash", () => {
    const hash1 = computeResponseHash(responses)
    const hash2 = computeResponseHash(responses)

    expect(hash1).toBe(hash2)
  })

  it("returns valid hex hash", () => {
    const hash = computeResponseHash(responses)

    expect(hash).toMatch(/^0x[a-f0-9]{64}$/)
  })

  it("produces same hash regardless of input order", () => {
    // Reversed order
    const reversed: ModelResponse[] = [
      { modelId: "model-a", rawOutput: '{"value": 1.52}', parsedValue: 1520000n, timestamp: 200 },
      { modelId: "model-b", rawOutput: '{"value": 1.52}', parsedValue: 1520000n, timestamp: 100 },
    ]

    const hash1 = computeResponseHash(responses)
    const hash2 = computeResponseHash(reversed)

    // Should be same because sorted by modelId internally
    expect(hash1).toBe(hash2)
  })

  it("ignores timestamp and parsedValue", () => {
    const modified: ModelResponse[] = [
      { modelId: "model-b", rawOutput: '{"value": 1.52}', parsedValue: 999n, timestamp: 999 },
      { modelId: "model-a", rawOutput: '{"value": 1.52}', parsedValue: 999n, timestamp: 999 },
    ]

    const hash1 = computeResponseHash(responses)
    const hash2 = computeResponseHash(modified)

    // Same because only modelId and rawOutput are included
    expect(hash1).toBe(hash2)
  })

  it("changes if rawOutput changes", () => {
    const modified: ModelResponse[] = [
      { modelId: "model-b", rawOutput: '{"value": 1.53}', parsedValue: 1520000n, timestamp: 100 },
      { modelId: "model-a", rawOutput: '{"value": 1.52}', parsedValue: 1520000n, timestamp: 200 },
    ]

    const hash1 = computeResponseHash(responses)
    const hash2 = computeResponseHash(modified)

    expect(hash1).not.toBe(hash2)
  })
})

describe("hashPromptTemplate", () => {
  it("produces deterministic hash", () => {
    const hash1 = hashPromptTemplate(DEFAULT_EPS_PROMPT)
    const hash2 = hashPromptTemplate(DEFAULT_EPS_PROMPT)

    expect(hash1).toBe(hash2)
  })

  it("returns valid hex hash", () => {
    const hash = hashPromptTemplate(DEFAULT_EPS_PROMPT)

    expect(hash).toMatch(/^0x[a-f0-9]{64}$/)
  })

  it("changes if template changes", () => {
    const modified = { ...DEFAULT_EPS_PROMPT, version: "2.0.0" }

    const hash1 = hashPromptTemplate(DEFAULT_EPS_PROMPT)
    const hash2 = hashPromptTemplate(modified)

    expect(hash1).not.toBe(hash2)
  })
})

describe("DEFAULT_EPS_PROMPT", () => {
  it("has required fields", () => {
    expect(DEFAULT_EPS_PROMPT.id).toBe("eps_extraction_v1")
    expect(DEFAULT_EPS_PROMPT.version).toBe("1.0.0")
    expect(DEFAULT_EPS_PROMPT.system).toBeTruthy()
    expect(DEFAULT_EPS_PROMPT.userTemplate).toContain("{{document}}")
    expect(DEFAULT_EPS_PROMPT.userTemplate).toContain("{{metric_id}}")
  })
})
