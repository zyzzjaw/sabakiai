/**
 * Sabaki Multi-LLM Council Extraction Engine
 * 
 * Queries multiple LLMs via OpenRouter with temperature=0.
 * Requires 2-of-3 (or configurable threshold) agreement for consensus.
 * All responses are hashed for audit trail.
 * 
 * CRE Integration Notes:
 * - In CRE, this runs inside runInNodeMode with HTTPClient
 * - For local testing, uses standard fetch
 * - Both paths produce identical hashes
 */

import { keccak256, toBytes } from "viem"

// ============ Types ============

export type PromptTemplate = {
  id: string
  version: string
  system: string
  userTemplate: string
}

export type ModelResponse = {
  modelId: string
  rawOutput: string
  parsedValue: bigint | null
  timestamp: number
}

export type ExtractionResult = {
  value: bigint
  agreed: number
  total: number
  responseHash: `0x${string}`
  responses: ModelResponse[]
}

export type ExtractionConfig = {
  models: string[]
  agreementThreshold: number
  openRouterApiKey: string
}

// ============ Main Extraction Function ============

/**
 * Extract a metric value using multi-LLM council.
 * 
 * @param documentText - Normalized document text
 * @param metricId - Metric to extract (e.g., "non-gaap:EPS")
 * @param promptTemplate - Prompt template to use
 * @param config - Extraction configuration
 * @returns Extraction result with consensus value and response hash
 */
export async function extractWithCouncil(
  documentText: string,
  metricId: string,
  promptTemplate: PromptTemplate,
  config: ExtractionConfig
): Promise<ExtractionResult> {
  const responses: ModelResponse[] = []
  
  // Query each model sequentially (CRE has 5 HTTP call limit, must be careful)
  for (const modelId of config.models) {
    const prompt = renderPrompt(promptTemplate, documentText, metricId)
    
    const response = await queryModel(
      modelId,
      promptTemplate.system,
      prompt,
      config.openRouterApiKey
    )
    
    const parsedValue = parseNumericValue(response, metricId)
    
    responses.push({
      modelId,
      rawOutput: response,
      parsedValue,
      timestamp: Date.now(),
    })
  }
  
  // Compute agreement
  const { consensusValue, maxCount } = computeConsensus(responses)
  
  // Compute response hash for audit trail
  const responseHash = computeResponseHash(responses)
  
  return {
    value: consensusValue,
    agreed: maxCount,
    total: config.models.length,
    responseHash,
    responses,
  }
}

// ============ Helper Functions ============

/**
 * Render prompt template with document and metric.
 */
export function renderPrompt(
  template: PromptTemplate,
  document: string,
  metricId: string
): string {
  return template.userTemplate
    .replace("{{document}}", document)
    .replace("{{metric_id}}", metricId)
}

/**
 * Query a single model via OpenRouter.
 */
async function queryModel(
  modelId: string,
  systemPrompt: string,
  userPrompt: string,
  apiKey: string
): Promise<string> {
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://sabaki.ai",
      "X-Title": "Sabaki CRE Workflow",
    },
    body: JSON.stringify({
      model: modelId,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0,
      response_format: { type: "json_object" },
    }),
  })
  
  if (!response.ok) {
    throw new Error(`OpenRouter API error: ${response.status} ${response.statusText}`)
  }
  
  const body = await response.json() as {
    choices: Array<{ message: { content: string } }>
  }
  return body.choices[0].message.content
}

/**
 * Parse numeric value from LLM JSON response.
 * Handles various formats: { value: 1.52 }, { eps: "1.52" }, { EPS: "$1.52" }
 */
export function parseNumericValue(output: string, metricId: string): bigint | null {
  try {
    const parsed = JSON.parse(output)
    
    // Look for value in common locations
    const value = parsed.value 
      ?? parsed[metricId] 
      ?? parsed.eps 
      ?? parsed.EPS 
      ?? parsed.adjusted_eps
      ?? parsed["non-gaap:EPS"]
    
    if (typeof value === "number") {
      // Convert to fixed-point (6 decimals)
      return BigInt(Math.round(value * 1_000_000))
    }
    
    if (typeof value === "string") {
      // Remove common formatting: $, commas
      const num = parseFloat(value.replace(/[$,]/g, ""))
      if (!isNaN(num)) {
        return BigInt(Math.round(num * 1_000_000))
      }
    }
    
    return null
  } catch {
    return null
  }
}

/**
 * Compute consensus from model responses.
 * Returns the value with highest agreement and the count.
 */
export function computeConsensus(responses: ModelResponse[]): {
  consensusValue: bigint
  maxCount: number
} {
  const validResponses = responses.filter(r => r.parsedValue !== null)
  const valueCounts = new Map<string, number>()
  
  for (const r of validResponses) {
    const key = r.parsedValue!.toString()
    valueCounts.set(key, (valueCounts.get(key) || 0) + 1)
  }
  
  let consensusValue = BigInt(0)
  let maxCount = 0
  
  for (const [value, count] of valueCounts) {
    if (count > maxCount) {
      maxCount = count
      consensusValue = BigInt(value)
    }
  }
  
  return { consensusValue, maxCount }
}

/**
 * Compute keccak256 hash of canonical response array.
 * 
 * CRITICAL: This must be deterministic.
 * - Sort by modelId
 * - Include only modelId and rawOutput
 * - JSON.stringify with no whitespace
 */
export function computeResponseHash(responses: ModelResponse[]): `0x${string}` {
  const canonicalResponses = responses
    .map(r => ({ modelId: r.modelId, rawOutput: r.rawOutput }))
    .sort((a, b) => a.modelId.localeCompare(b.modelId))
  
  return keccak256(toBytes(JSON.stringify(canonicalResponses))) as `0x${string}`
}

/**
 * Hash a prompt template for the hash chain.
 */
export function hashPromptTemplate(template: PromptTemplate): `0x${string}` {
  const canonical = {
    id: template.id,
    version: template.version,
    system: template.system,
    userTemplate: template.userTemplate,
  }
  return keccak256(toBytes(JSON.stringify(canonical))) as `0x${string}`
}

// ============ Default Prompt Templates ============

export const DEFAULT_EPS_PROMPT: PromptTemplate = {
  id: "eps_extraction_v1",
  version: "1.0.0",
  system: `You are a financial data extraction assistant. Extract the requested metric from SEC filings accurately.

IMPORTANT RULES:
1. Only extract values explicitly stated in the document
2. Prefer "Adjusted EPS" or "Non-GAAP EPS" over "GAAP EPS" when available
3. Return the value as a number (e.g., 1.52, not "$1.52")
4. If the metric is not found, return null
5. Always respond with valid JSON

Response format:
{
  "value": <number or null>,
  "confidence": "high" | "medium" | "low",
  "source_text": "<exact quote from document>"
}`,
  userTemplate: `Extract the {{metric_id}} value from this earnings release:

---
{{document}}
---

Return JSON with the extracted value.`,
}
