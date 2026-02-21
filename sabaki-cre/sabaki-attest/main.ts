/**
 * Sabaki CRE Workflow (CRE-Enforced Architecture)
 *
 * Extracts structured facts from SEC filings via multi-LLM consensus
 * and writes CRE-signed attestations to the AttestationRegistry on Avalanche.
 *
 * Pipeline:
 *   1. Fetch SEC filing via HTTP
 *   2. Normalize document text (deterministic)
 *   3. Extract value using multi-LLM council (via OpenRouter)
 *   4. Build compact on-chain payload (claimHash, evidenceHash, reportHash, agentId, value)
 *   5. Write via CRE report -> KeystoneForwarder -> onReport() -> _processReport()
 *
 * The contract's _processReport() enforces:
 *   - ERC-8004 agent registration
 *   - First-Commit-Wins claimHash locking
 *   - Pre-deposited bond deduction
 */

import {
  bytesToHex,
  consensusIdenticalAggregation,
  type CronPayload,
  handler,
  CronCapability,
  EVMClient,
  HTTPClient,
  type HTTPPayload,
  HTTPCapability,
  getNetwork,
  type HTTPSendRequester,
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
  models: z.array(z.string()),
  agreementThreshold: z.number(),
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
})

type Config = z.infer<typeof configSchema>

// ============ Types ============

interface FilingRequest {
  ticker: string
  filingUrl: string
}

interface AttestationPayload {
  claimHash: `0x${string}`
  evidenceHash: `0x${string}`
  reportHash: `0x${string}`
  agentId: `0x${string}`
  value: bigint
}

interface AttestationMetadata {
  ticker: string
  domain: string
  periodId: string
  metricId: string
  unit: string
  evidenceUrl: string
  humanReadableValue: string
}

// ============ Normalization ============

function normalizeText(rawText: string): { text: string; hash: `0x${string}` } {
  let text = rawText
  text = text.replace(/<script[\s\S]*?<\/script>/gi, '')
  text = text.replace(/<style[\s\S]*?<\/style>/gi, '')
  text = text.replace(/<[^>]+>/g, ' ')
  text = text.replace(/\s+/g, ' ').trim()
  if (typeof text.normalize === 'function') {
    text = text.normalize('NFC')
  }
  const hash = keccak256(toBytes(text)) as `0x${string}`
  return { text, hash }
}

// ============ SEC EDGAR Parsing ============

function parseEarningsRelease(normalizedText: string): {
  periodId: string
  excerpt: string
} {
  const epsPatterns = [
    /adjusted\s+(?:diluted\s+)?(?:earnings|EPS)/gi,
    /non[- ]?GAAP\s+(?:diluted\s+)?(?:earnings|EPS)/gi,
    /(?:diluted\s+)?earnings\s+per\s+(?:diluted\s+)?share/gi,
  ]

  let bestMatch: { start: number; end: number } | null = null
  for (const pattern of epsPatterns) {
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
    excerptStart = 0
    excerptEnd = Math.min(normalizedText.length, 1000)
  }

  const excerpt = normalizedText.slice(excerptStart, excerptEnd)
  const periodId = inferPeriodFromContent(normalizedText)

  return { periodId, excerpt }
}

function inferPeriodFromContent(text: string): string {
  const fyqMatch = text.match(/(?:fiscal|FY)\s*(?:20)?(\d{2})\s*Q(\d)/i)
  if (fyqMatch) return `FY20${fyqMatch[1]}Q${fyqMatch[2]}`

  const cyqMatch = text.match(/Q(\d)\s*(?:20)?(\d{2})/i)
  if (cyqMatch) return `CY20${cyqMatch[2]}Q${cyqMatch[1]}`

  const qeMatch = text.match(/quarter\s+end(?:ed|ing)\s+(\w+)\s+\d+,?\s*(20\d{2})/i)
  if (qeMatch) {
    const monthMap: Record<string, number> = {
      january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
      july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
    }
    const monthNum = monthMap[qeMatch[1].toLowerCase()] || 1
    const quarter = Math.ceil(monthNum / 3)
    return `CY${qeMatch[2]}Q${quarter}`
  }

  const now = new Date()
  return `CY${now.getFullYear()}Q${Math.ceil((now.getMonth() + 1) / 3)}`
}

// ============ LLM Extraction ============

const PROMPT_TEMPLATE = {
  id: 'eps_extraction_v1',
  version: '1.0.0',
  system: `You are a financial data extraction assistant. Extract the requested metric from SEC filings accurately.

RULES:
1. Only extract values explicitly stated in the document
2. Prefer "Adjusted EPS" or "Non-GAAP EPS" over "GAAP EPS"
3. Return the value as a number (e.g., 1.52, not "$1.52")
4. If not found, return null

Response format (strict JSON):
{"value": <number or null>, "confidence": "high"|"medium"|"low", "source_text": "<quote>"}`,
  userTemplate: `Extract the {{metric_id}} value from this earnings release:

---
{{document}}
---

Return JSON with the extracted value.`,
}

function renderPrompt(excerpt: string, metricId: string): string {
  return PROMPT_TEMPLATE.userTemplate
    .replace('{{document}}', excerpt)
    .replace('{{metric_id}}', metricId)
}

function queryModel(
  sendRequester: HTTPSendRequester,
  modelId: string,
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
): string {
  const body = JSON.stringify({
    model: modelId,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0,
    response_format: { type: 'json_object' },
  })

  const bodyBytes = new TextEncoder().encode(body)
  const bodyBase64 = Buffer.from(bodyBytes).toString('base64')

  const response = sendRequester.sendRequest({
    method: 'POST',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: bodyBase64,
  }).result()

  if (response.statusCode !== 200) {
    let errorBody = ''
    try { errorBody = Buffer.from(response.body).toString('utf-8') } catch { /* */ }
    throw new Error(`OpenRouter error: ${response.statusCode} - ${errorBody.slice(0, 200)}`)
  }

  const responseText = Buffer.from(response.body).toString('utf-8')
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

// ============ Main Pipeline ============

function fetchAndProcessFiling(
  runtime: Runtime<Config>,
  sendRequester: HTTPSendRequester,
  request: FilingRequest,
): AttestationPayload {
  runtime.log(`Fetching: ${request.filingUrl}`)

  // 1. Fetch document
  const response = sendRequester.sendRequest({
    method: 'GET',
    url: request.filingUrl,
    headers: {
      'User-Agent': 'Sabaki/1.0 (contact@sabaki.ai)',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
  }).result()

  if (response.statusCode !== 200) {
    throw new Error(`Failed to fetch filing: ${response.statusCode}`)
  }

  const rawBytes = response.body instanceof Uint8Array
    ? response.body
    : new Uint8Array(response.body)
  const evidenceHash = keccak256(rawBytes) as `0x${string}`

  runtime.log(`Evidence hash: ${evidenceHash.slice(0, 18)}...`)

  // 2. Normalize
  let rawText: string
  try {
    rawText = Buffer.from(rawBytes).toString('utf-8')
  } catch {
    rawText = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes)
  }

  const normalized = normalizeText(rawText)

  // 3. Parse earnings release
  const earningsData = parseEarningsRelease(normalized.text)
  runtime.log(`Period: ${earningsData.periodId}`)

  // 4. Extract value via LLM council
  const prompt = renderPrompt(earningsData.excerpt, 'non-gaap:EPS')
  const models = runtime.config.models
  const apiKey = runtime.config.openRouterApiKey

  const responses: Array<{ modelId: string; value: bigint | null; raw: string }> = []

  for (const modelId of models.slice(0, 3)) {
    runtime.log(`Querying ${modelId}...`)
    try {
      const raw = queryModel(sendRequester, modelId, PROMPT_TEMPLATE.system, prompt, apiKey)
      const { value, error } = parseNumericValue(raw)
      responses.push({ modelId, value, raw })
      if (error) {
        runtime.log(`${modelId}: null (${error})`)
      } else {
        runtime.log(`${modelId}: ${Number(value) / 1_000_000}`)
      }
    } catch (err) {
      runtime.log(`${modelId} failed: ${err}`)
      responses.push({ modelId, value: null, raw: '' })
    }
  }

  // 5. Compute mode consensus
  const valueCounts = new Map<string, number>()
  for (const r of responses) {
    if (r.value !== null) {
      const key = r.value.toString()
      valueCounts.set(key, (valueCounts.get(key) || 0) + 1)
    }
  }

  let consensusValue = 0n
  let maxCount = 0
  for (const [val, count] of valueCounts) {
    if (count > maxCount) {
      maxCount = count
      consensusValue = BigInt(val)
    }
  }

  runtime.log(`Consensus: ${Number(consensusValue) / 1_000_000} (${maxCount}/${responses.length} agree)`)

  if (maxCount < runtime.config.agreementThreshold) {
    throw new Error(`Agreement threshold not met: ${maxCount}/${responses.length}`)
  }

  // 6. Build compact on-chain payload (PRD-aligned)
  const domain = 'earnings'
  const metricId = 'non-gaap:EPS'

  const domainHash = keccak256(toBytes(domain)) as `0x${string}`
  const periodHash = keccak256(toBytes(earningsData.periodId)) as `0x${string}`
  const metricHash = keccak256(toBytes(metricId)) as `0x${string}`

  const claimHash = computeClaimHash(domainHash, periodHash, metricHash)

  // reportHash: hash of the CRE aggregated computation output
  const reportContent = JSON.stringify({
    consensusValue: consensusValue.toString(),
    agreement: maxCount,
    total: responses.length,
    evidenceHash,
    normalizedHash: normalized.hash,
  })
  const reportHash = keccak256(toBytes(reportContent)) as `0x${string}`

  const agentId = runtime.config.agentId as `0x${string}`

  runtime.log(`claimHash: ${claimHash.slice(0, 18)}...`)
  runtime.log(`reportHash: ${reportHash.slice(0, 18)}...`)

  // Log metadata for off-chain indexers (MCP server will call emitMetadata() separately)
  const metadata: AttestationMetadata = {
    ticker: request.ticker,
    domain,
    periodId: earningsData.periodId,
    metricId,
    unit: 'USD/share',
    evidenceUrl: request.filingUrl,
    humanReadableValue: `${Number(consensusValue) / 1_000_000}`,
  }
  runtime.log(`Metadata: ${JSON.stringify(metadata)}`)

  return { claimHash, evidenceHash, reportHash, agentId, value: consensusValue }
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

  // Encode the compact payload the contract expects:
  // abi.decode(report, (bytes32, bytes32, bytes32, bytes32, int256))
  const reportData = encodeAbiParameters(
    parseAbiParameters('bytes32, bytes32, bytes32, bytes32, int256'),
    [payload.claimHash, payload.evidenceHash, payload.reportHash, payload.agentId, payload.value],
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
  }

  if (!request.filingUrl) throw new Error('No defaultFilingUrl configured')

  const httpClient = new HTTPClient()

  const attestationPayload = httpClient
    .sendRequest(
      runtime,
      (sendRequester: HTTPSendRequester) => fetchAndProcessFiling(runtime, sendRequester, request),
      consensusIdenticalAggregation(),
    )()
    .result() as AttestationPayload

  const txHash = writeToChain(runtime, attestationPayload)

  return `Attested ${request.ticker}: ${Number(attestationPayload.value) / 1_000_000} USD/share (TX: ${txHash})`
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
  runtime.log(`Ticker: ${body.ticker}, Filing: ${body.filingUrl}`)

  const httpClient = new HTTPClient()

  const attestationPayload = httpClient
    .sendRequest(
      runtime,
      (sendRequester: HTTPSendRequester) => fetchAndProcessFiling(runtime, sendRequester, body),
      consensusIdenticalAggregation(),
    )()
    .result() as AttestationPayload

  const txHash = writeToChain(runtime, attestationPayload)

  // attestationId is derived on-chain, but we can compute it here too
  const attestationId = keccak256(
    encodeAbiParameters(
      parseAbiParameters('bytes32, bytes32'),
      [attestationPayload.reportHash, attestationPayload.agentId],
    ),
  )

  return JSON.stringify({
    ticker: body.ticker,
    claimHash: attestationPayload.claimHash,
    value: Number(attestationPayload.value) / 1_000_000,
    attestationId,
    txHash,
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
