/**
 * Sabaki CRE Workflow (CRE-Enforced Architecture)
 *
 * Consensus-safe pipeline:
 *   1. Per-node (runInNodeMode): fetch → normalize → excerpt → LLM council → return bigint
 *   2. Cross-node: consensusMedianAggregation on the scalar value
 *   3. DON mode: derive all hashes deterministically from agreed value + inputs
 *   4. Write via CRE report → KeystoneForwarder → onReport() → _processReport()
 *
 * The contract's `evidenceHash` slot carries a deterministic source-identity hash:
 *   keccak256(URL | domain | periodId | metricId)
 * It proves *what* was referenced, not the bytes fetched (those vary across nodes).
 * The aggregated scalar value is the consensus anchor.
 */

import {
  bytesToHex,
  consensusMedianAggregation,
  type CronPayload,
  handler,
  CronCapability,
  EVMClient,
  HTTPClient,
  type HTTPPayload,
  HTTPCapability,
  getNetwork,
  type NodeRuntime,
  hexToBase64,
  Runner,
  type Runtime,
  TxStatus,
} from '@chainlink/cre-sdk'
import {
  keccak256,
  toBytes,
  encodeAbiParameters,
  parseAbiParameters,
} from 'viem'
import { z } from 'zod'

// ============ Config Schema ============

const configSchema = z.object({
  schedule: z.string().optional(),
  openRouterApiKey: z.string(),
  models: z.array(z.string()).min(1),
  agreementThreshold: z.number().int().min(1),
  agentId: z.string(),
  evms: z.array(
    z.object({
      chainSelectorName: z.string(),
      attestationRegistryAddress: z.string(),
      gasLimit: z.string(),
    }),
  ),
  defaultFilingUrl: z.string().optional(),
  defaultTicker: z.string().optional(),
  defaultPeriodId: z.string().optional(),
}).refine(
  (c) => c.agreementThreshold <= Math.min(c.models.length, 3),
  { message: 'agreementThreshold cannot exceed the council size (min(models.length, 3))' },
)

type Config = z.infer<typeof configSchema>

// ============ Types ============

interface FilingRequest {
  ticker: string
  filingUrl: string
  periodId?: string
  metricId?: string
  unit?: string
}

interface AttestationPayload {
  claimHash: `0x${string}`
  sourceIdHash: `0x${string}`
  reportHash: `0x${string}`
  agentId: `0x${string}`
  value: bigint
}

// ============ Normalization ============

function normalizeText(rawText: string): string {
  let text = rawText
  text = text.replace(/<script[\s\S]*?<\/script>/gi, '')
  text = text.replace(/<style[\s\S]*?<\/style>/gi, '')
  text = text.replace(/<[^>]+>/g, ' ')
  text = text.replace(/\s+/g, ' ').trim()
  if (typeof text.normalize === 'function') {
    text = text.normalize('NFC')
  }
  return text
}

// ============ SEC EDGAR Parsing ============

function extractExcerpt(normalizedText: string, metricId: string): string {
  const config = getMetricConfig(metricId)
  const patterns = config.patterns

  let bestMatch: { start: number; end: number } | null = null
  for (const pattern of patterns) {
    const match = pattern.exec(normalizedText)
    if (match && (!bestMatch || match.index < bestMatch.start)) {
      bestMatch = { start: match.index, end: match.index + match[0].length }
    }
    pattern.lastIndex = 0
  }

  const contextBefore = 300
  const contextAfter = 300
  let excerptStart: number
  let excerptEnd: number

  if (bestMatch) {
    excerptStart = Math.max(0, bestMatch.start - contextBefore)
    excerptEnd = Math.min(normalizedText.length, bestMatch.end + contextAfter)
  } else {
    // No pattern match - use a larger portion of the document for LLM to search
    // Include multiple sections that likely contain financial data
    excerptStart = 0
    excerptEnd = Math.min(normalizedText.length, 8000)
  }

  return normalizedText.slice(excerptStart, excerptEnd)
}

// ============ LLM Extraction ============

const PROMPT_TEMPLATE = {
  id: 'metric_extraction_v1',
  version: '1.0.0',
  system: `You are a financial data extraction assistant. Extract the requested metric from SEC filings accurately.

RULES:
1. Only extract values explicitly stated in the document
2. Prefer "Adjusted" or "Non-GAAP" metrics over "GAAP" versions when available
3. Return the value as a number (e.g., 1.52 for EPS, 124300 for revenue in millions)
4. If not found, return null

Response format (strict JSON only, no markdown):
{"value": <number or null>, "confidence": "high"|"medium"|"low", "source_text": "<quote>"}`,
  userTemplate: `Extract the {{metric_id}} value from this earnings release:

---
{{document}}
---

Respond with a single JSON object. No markdown, no explanation.`,
}

const METRIC_PROMPTS: Record<string, { instruction: string; patterns: RegExp[]; unit?: string }> = {
  'non-gaap:EPS': {
    instruction: 'Extract the non-GAAP diluted EPS value in USD (e.g., 2.40 for $2.40/share)',
    patterns: [
      /adjusted\s+(?:diluted\s+)?(?:earnings|EPS)/gi,
      /non[- ]?GAAP\s+(?:diluted\s+)?(?:earnings|EPS)/gi,
      /(?:diluted\s+)?earnings\s+per\s+(?:diluted\s+)?share/gi,
    ],
    unit: 'USD/share',
  },
  'non-gaap:revenue': {
    instruction: 'Extract total revenue in millions USD (e.g., 124300 for $124.3 billion)',
    patterns: [
      /total\s+(?:net\s+)?revenue/gi,
      /net\s+sales/gi,
      /quarterly\s+revenue/gi,
      /revenue\s+of\s+\$/gi,
    ],
    unit: 'USD millions',
  },
  'non-gaap:net-income': {
    instruction: 'Extract net income in millions USD (e.g., 25000 for $25 billion)',
    patterns: [
      /net\s+income/gi,
      /non[- ]?GAAP\s+net\s+income/gi,
      /quarterly\s+(?:net\s+)?income/gi,
    ],
    unit: 'USD millions',
  },
  'non-gaap:cash-flow': {
    instruction: 'Extract operating cash flow in millions USD (e.g., 30000 for $30 billion)',
    patterns: [
      /operating\s+cash\s+flow/gi,
      /cash\s+(?:generated\s+)?(?:from|by)\s+operations/gi,
      /cash\s+flow\s+from\s+operating/gi,
    ],
    unit: 'USD millions',
  },
  'non-gaap:gross-margin': {
    instruction: 'Extract gross margin as a percentage (e.g., 46.5 for 46.5%)',
    patterns: [
      /gross\s+margin/gi,
      /gross\s+profit\s+margin/gi,
    ],
    unit: 'percent',
  },
  'non-gaap:operating-margin': {
    instruction: 'Extract operating margin as a percentage (e.g., 30.2 for 30.2%)',
    patterns: [
      /operating\s+margin/gi,
      /operating\s+income\s+margin/gi,
    ],
    unit: 'percent',
  },
  'non-gaap:free-cash-flow': {
    instruction: 'Extract free cash flow in millions USD (e.g., 20000 for $20 billion)',
    patterns: [
      /free\s+cash\s+flow/gi,
      /FCF/gi,
    ],
    unit: 'USD millions',
  },
  'gaap:EPS': {
    instruction: 'Extract the GAAP diluted EPS value in USD (e.g., 2.10 for $2.10/share)',
    patterns: [
      /GAAP\s+(?:diluted\s+)?(?:earnings|EPS)/gi,
      /(?:diluted\s+)?earnings\s+per\s+share/gi,
    ],
    unit: 'USD/share',
  },
  'non-gaap:services-revenue': {
    instruction: 'Extract services revenue in millions USD (e.g., 25000 for $25 billion)',
    patterns: [
      /services\s+revenue/gi,
      /services\s+segment/gi,
    ],
    unit: 'USD millions',
  },
  'non-gaap:products-revenue': {
    instruction: 'Extract products revenue in millions USD (e.g., 95000 for $95 billion)',
    patterns: [
      /products?\s+revenue/gi,
      /products?\s+segment/gi,
      /hardware\s+revenue/gi,
    ],
    unit: 'USD millions',
  },
}

function getMetricConfig(metricId: string): { instruction: string; patterns: RegExp[]; unit: string } {
  const config = METRIC_PROMPTS[metricId]
  if (config) {
    return { ...config, unit: config.unit || 'USD' }
  }
  
  // Clean and split metric name for pattern generation
  const cleanName = metricId.replace(/^(non-gaap|gaap):/, '').replace(/-/g, ' ')
  
  // Split camelCase and generate variations (e.g., "totalcurrentassets" -> "total current assets")
  const splitCamel = cleanName.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  const splitConcat = cleanName.replace(/([a-z])([a-z]{3,})/gi, (_, a, b) => {
    // Try to split concatenated words: "cashdividend" -> "cash dividend"
    const commonWords = ['cash', 'total', 'current', 'assets', 'dividend', 'income', 'revenue', 'margin', 'flow', 'stock', 'share', 'equity', 'debt', 'gross', 'net', 'operating']
    for (const word of commonWords) {
      if (cleanName.toLowerCase().startsWith(word) && cleanName.length > word.length) {
        return word + ' ' + cleanName.slice(word.length)
      }
    }
    return cleanName
  })
  
  // Generate multiple pattern variations
  const patterns: RegExp[] = [
    new RegExp(cleanName.replace(/\s+/g, '\\s*'), 'gi'),  // Original with optional spaces
    new RegExp(splitCamel.replace(/\s+/g, '\\s+'), 'gi'), // camelCase split
    new RegExp(splitConcat.replace(/\s+/g, '\\s+'), 'gi'), // Concatenated words split
  ]
  
  // Add specific patterns for common metric types
  if (cleanName.includes('dividend') || cleanName.includes('cash')) {
    patterns.push(/cash\s+dividend/gi, /dividend\s+per\s+share/gi, /declared\s+.*dividend/gi)
  }
  if (cleanName.includes('asset') || cleanName.includes('current')) {
    patterns.push(/total\s+current\s+assets/gi, /current\s+assets/gi)
  }
  
  return {
    instruction: `Extract the ${splitConcat || cleanName} value. Return as a number. For currency values, use millions USD (e.g., 25000 for $25 billion). For per-share values like dividends, return the per-share amount (e.g., 0.25 for $0.25 per share). For percentages, use the raw number (e.g., 46.5 for 46.5%).`,
    patterns,
    unit: 'USD',
  }
}

function renderPrompt(excerpt: string, metricId: string): string {
  const config = getMetricConfig(metricId)
  return PROMPT_TEMPLATE.userTemplate
    .replace('{{document}}', excerpt)
    .replace('{{metric_id}}', config.instruction)
}

function queryModel(
  httpClient: HTTPClient,
  nodeRuntime: NodeRuntime<Config>,
  modelId: string,
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
): string {
  // Use Grok with reasoning for better extraction
  const useReasoning = modelId.includes('grok')
  
  const body = JSON.stringify({
    model: modelId,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0,
    ...(useReasoning ? { reasoning: { enabled: true } } : {}),
    response_format: { type: 'json_object' },
  })

  const bodyBytes = new TextEncoder().encode(body)
  const bodyBase64 = Buffer.from(bodyBytes).toString('base64')

  const response = httpClient.sendRequest(nodeRuntime, {
    method: 'POST',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: bodyBase64,
  }).result()

  if (response.statusCode !== 200) {
    const errorBody = new TextDecoder().decode(response.body).slice(0, 200)
    throw new Error(`OpenRouter error: ${response.statusCode} - ${errorBody}`)
  }

  const responseText = new TextDecoder().decode(response.body)
  const parsed = JSON.parse(responseText)
  return parsed.choices[0].message.content
}

function parseNumericValue(output: string): { value: bigint | null; error?: string } {
  try {
    let clean = output.trim()
    if (clean.startsWith('```')) {
      clean = clean.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/, '')
    }
    const jsonStart = clean.indexOf('{')
    const jsonEnd = clean.lastIndexOf('}')
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
      clean = clean.slice(jsonStart, jsonEnd + 1)
    }
    const parsed = JSON.parse(clean)
    if (parsed.value === null || parsed.value === undefined) {
      return { value: null, error: 'Model returned null value' }
    }
    const numValue = Number(parsed.value)
    if (isNaN(numValue)) {
      return { value: null, error: `Invalid number: ${parsed.value}` }
    }
    return { value: BigInt(Math.round(numValue * 1_000_000)) }
  } catch (e) {
    return { value: null, error: `Parse error: ${e}` }
  }
}

// ============ Hash Derivation (PRD-aligned) ============

function computeClaimHash(
  domainHash: `0x${string}`,
  periodHash: `0x${string}`,
  metricHash: `0x${string}`,
): `0x${string}` {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, bytes32, bytes32'),
      [domainHash, periodHash, metricHash],
    ),
  ) as `0x${string}`
}

// ============ Per-Node Pipeline (runs on each CRE node independently) ============

/**
 * Each CRE node: fetch → normalize → excerpt → LLM council → return scalar bigint.
 * Only the bigint value participates in cross-node consensus.
 */
function extractValueFromFiling(
  nodeRuntime: NodeRuntime<Config>,
  filingUrl: string,
  metricId: string,
): bigint {
  const httpClient = new HTTPClient()

  const response = httpClient.sendRequest(nodeRuntime, {
    method: 'GET',
    url: filingUrl,
    headers: {
      'User-Agent': 'Sabaki/1.0 (contact@sabaki.ai)',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  }).result()

  if (response.statusCode !== 200) {
    throw new Error(`Failed to fetch filing: ${response.statusCode}`)
  }

  const rawText = new TextDecoder('utf-8', { fatal: false }).decode(response.body)
  const normalizedText = normalizeText(rawText)
  const excerpt = extractExcerpt(normalizedText, metricId)

  const prompt = renderPrompt(excerpt, metricId)
  const models = nodeRuntime.config.models
  const apiKey = nodeRuntime.config.openRouterApiKey
  const agreementThreshold = nodeRuntime.config.agreementThreshold

  const council = models.slice(0, 3)
  const values: bigint[] = []

  for (const modelId of council) {
    try {
      const raw = queryModel(
        httpClient,
        nodeRuntime,
        modelId,
        PROMPT_TEMPLATE.system,
        prompt,
        apiKey,
      )
      const { value } = parseNumericValue(raw)
      if (value !== null) {
        values.push(value)
      }
    } catch {
      // Model failure: skip, rely on remaining models + cross-node consensus
    }
  }

  const counts = new Map<string, { value: bigint; count: number }>()
  for (const v of values) {
    const key = v.toString()
    const entry = counts.get(key)
    if (entry) entry.count++
    else counts.set(key, { value: v, count: 1 })
  }

  let best = { value: 0n, count: 0 }
  for (const entry of counts.values()) {
    if (entry.count > best.count) best = entry
  }

  if (best.count < agreementThreshold) {
    throw new Error(`Model agreement not met: ${best.count}/${council.length}`)
  }

  return best.value
}

// ============ DON-Mode Pipeline (after consensus) ============

/**
 * After CRE nodes agree on the scalar value via median aggregation,
 * derive all hashes deterministically from the agreed value + request inputs.
 * No nondeterministic data enters the hash chain.
 */
interface WriteResult {
  txHash: string
  claimHash: `0x${string}`
  attestationId: `0x${string}`
}

function buildPayloadAndWrite(
  runtime: Runtime<Config>,
  agreedValue: bigint,
  request: FilingRequest,
): WriteResult {
  const domain = 'earnings'
  const metricId = request.metricId || 'non-gaap:EPS'
  const unit = request.unit || 'USD/share'

  // Resolve periodId: must be deterministic (from input or fail)
  const periodId = request.periodId
  if (!periodId) {
    throw new Error('periodId is required — cannot be inferred nondeterministically')
  }

  const domainHash = keccak256(toBytes(domain)) as `0x${string}`
  const periodHash = keccak256(toBytes(periodId)) as `0x${string}`
  const metricHash = keccak256(toBytes(metricId)) as `0x${string}`

  const claimHash = computeClaimHash(domainHash, periodHash, metricHash)

  // Source identity hash — deterministic tuple of what was referenced.
  // Maps to the contract's `evidenceHash` slot (second bytes32).
  // Not a content snapshot; content bytes vary across nodes.
  const sourceIdCanon = `${request.filingUrl}|${domain}|${periodId}|${metricId}`
  const sourceIdHash = keccak256(toBytes(sourceIdCanon)) as `0x${string}`

  const reportCanon = JSON.stringify({
    claimHash,
    sourceIdHash,
    value: agreedValue.toString(),
    workflowVersion: PROMPT_TEMPLATE.version,
  })
  const reportHash = keccak256(toBytes(reportCanon)) as `0x${string}`

  const agentId = runtime.config.agentId as `0x${string}`

  // Format human-readable value based on unit
  let humanReadableValue: string
  if (unit === 'USD millions') {
    const millions = Number(agreedValue) / 1_000_000
    humanReadableValue = millions >= 1000 ? `$${(millions / 1000).toFixed(1)}B` : `$${millions.toFixed(0)}M`
  } else {
    humanReadableValue = `$${(Number(agreedValue) / 1_000_000).toFixed(2)}/share`
  }

  runtime.log(`Agreed value: ${Number(agreedValue) / 1_000_000} (${humanReadableValue})`)
  runtime.log(`claimHash: ${claimHash.slice(0, 18)}...`)
  runtime.log(`reportHash: ${reportHash.slice(0, 18)}...`)

  // Log metadata for off-chain indexers
  runtime.log(`Metadata: ${JSON.stringify({
    ticker: request.ticker,
    domain,
    periodId,
    metricId,
    unit,
    evidenceUrl: request.filingUrl,
    humanReadableValue,
  })}`)

  const payload: AttestationPayload = {
    claimHash,
    sourceIdHash,
    reportHash,
    agentId,
    value: agreedValue,
  }

  const txHash = writeToChain(runtime, payload)
  const attestationId = keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, bytes32'),
      [reportHash, agentId],
    ),
  ) as `0x${string}`

  return { txHash, claimHash, attestationId }
}

// ============ Chain Write ============

function writeToChain(
  runtime: Runtime<Config>,
  payload: AttestationPayload,
): string {
  const evmConfig = runtime.config.evms[0]
  const network = getNetwork({
    chainFamily: 'evm',
    chainSelectorName: evmConfig.chainSelectorName,
    isTestnet: true,
  })

  if (!network) {
    throw new Error(`Network not found: ${evmConfig.chainSelectorName}`)
  }

  const evmClient = new EVMClient(network.chainSelector.selector)

  const reportData = encodeAbiParameters(
    parseAbiParameters('bytes32, bytes32, bytes32, bytes32, int256'),
    [payload.claimHash, payload.sourceIdHash, payload.reportHash, payload.agentId, payload.value],
  )

  runtime.log(`Writing to ${evmConfig.attestationRegistryAddress}...`)

  const reportResponse = runtime
    .report({
      encodedPayload: hexToBase64(reportData),
      encoderName: 'evm',
      signingAlgo: 'ecdsa',
      hashingAlgo: 'keccak256',
    })
    .result()

  const resp = evmClient
    .writeReport(runtime, {
      receiver: evmConfig.attestationRegistryAddress,
      report: reportResponse,
      gasConfig: { gasLimit: evmConfig.gasLimit },
    })
    .result()

  if (resp.txStatus !== TxStatus.SUCCESS) {
    throw new Error(`Write failed: ${resp.errorMessage || resp.txStatus}`)
  }

  const txHash = resp.txHash ? bytesToHex(resp.txHash) : 'unknown'
  runtime.log(`TX: ${txHash}`)
  return txHash
}

// ============ Trigger Handlers ============

const onCronTrigger = (runtime: Runtime<Config>, payload: CronPayload): string => {
  if (!payload.scheduledExecutionTime) {
    throw new Error('Scheduled execution time required')
  }

  runtime.log('=== Sabaki CRE Workflow (Cron) ===')

  const request: FilingRequest = {
    ticker: runtime.config.defaultTicker || 'AAPL',
    filingUrl: runtime.config.defaultFilingUrl || '',
    periodId: runtime.config.defaultPeriodId,
    metricId: 'non-gaap:EPS',
    unit: 'USD/share',
  }

  if (!request.filingUrl) throw new Error('No defaultFilingUrl configured')
  if (!request.periodId) throw new Error('defaultPeriodId must be configured for cron triggers')

  const metricId = request.metricId || 'non-gaap:EPS'

  // Phase 1: Per-node extraction with cross-node median consensus on the scalar value
  const agreedValue = runtime
    .runInNodeMode(
      (nodeRuntime: NodeRuntime<Config>) => extractValueFromFiling(nodeRuntime, request.filingUrl, metricId),
      consensusMedianAggregation<bigint>(),
    )()
    .result()

  const result = buildPayloadAndWrite(runtime, agreedValue, request)

  return `Attested ${request.ticker}: ${Number(agreedValue) / 1_000_000} (TX: ${result.txHash})`
}

const onHttpTrigger = (runtime: Runtime<Config>, payload: HTTPPayload): string => {
  runtime.log('=== Sabaki CRE Workflow (HTTP) ===')

  const inputBytes = payload.input
  if (!inputBytes || inputBytes.length === 0) {
    throw new Error('HTTP payload input is empty')
  }

  const bodyStr = Buffer.from(inputBytes).toString('utf-8')
  runtime.log(`Raw input: ${bodyStr}`)

  const body = JSON.parse(bodyStr) as FilingRequest
  runtime.log(`Ticker: ${body.ticker}, Filing: ${body.filingUrl}, Metric: ${body.metricId || 'non-gaap:EPS'}`)

  if (!body.periodId) {
    throw new Error('periodId is required in HTTP request payload')
  }

  const metricId = body.metricId || 'non-gaap:EPS'

  // Phase 1: Per-node extraction with cross-node median consensus
  const agreedValue = runtime
    .runInNodeMode(
      (nodeRuntime: NodeRuntime<Config>) => extractValueFromFiling(nodeRuntime, body.filingUrl, metricId),
      consensusMedianAggregation<bigint>(),
    )()
    .result()

  // Phase 2: Deterministic hash derivation + chain write
  const result = buildPayloadAndWrite(runtime, agreedValue, body)

  return JSON.stringify({
    ticker: body.ticker,
    metricId,
    claimHash: result.claimHash,
    value: Number(agreedValue) / 1_000_000,
    attestationId: result.attestationId,
    txHash: result.txHash,
  })
}

// ============ Workflow Init ============

const initWorkflow = (config: Config) => {
  const handlers = []

  const httpCapability = new HTTPCapability()
  handlers.push(handler(httpCapability.trigger({}), onHttpTrigger))

  if (config.schedule) {
    const cronCapability = new CronCapability()
    handlers.push(
      handler(cronCapability.trigger({ schedule: config.schedule }), onCronTrigger),
    )
  }

  return handlers
}

export async function main() {
  const runner = await Runner.newRunner<Config>({ configSchema })
  await runner.run(initWorkflow)
}
