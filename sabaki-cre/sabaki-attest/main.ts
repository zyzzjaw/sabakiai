/**
 * Sabaki CRE Workflow
 * 
 * Extracts non-GAAP EPS from SEC filings and posts on-chain attestations
 * with cryptographic provenance via Chainlink CRE.
 * 
 * Triggers:
 * - HTTP: On-demand attestation for a specific filing
 * - Cron: Scheduled scan for new filings (optional)
 * 
 * Pipeline:
 * 1. Fetch SEC filing via HTTP
 * 2. Normalize document text
 * 3. Extract EPS using multi-LLM council (via OpenRouter)
 * 4. Build attestation with full hash chain
 * 5. Write to AttestationRegistry via CRE consensus
 */

import {
  bytesToHex,
  ConsensusAggregationByFields,
  consensusIdenticalAggregation,
  type CronPayload,
  handler,
  CronCapability,
  EVMClient,
  HTTPClient,
  type HTTPPayload,
  HTTPCapability,
  encodeCallMsg,
  getNetwork,
  type HTTPSendRequester,
  hexToBase64,
  LAST_FINALIZED_BLOCK_NUMBER,
  median,
  Runner,
  type Runtime,
  TxStatus,
} from '@chainlink/cre-sdk'
import { type Address, encodeFunctionData, keccak256, toBytes, encodeAbiParameters, parseAbiParameters } from 'viem'
import { z } from 'zod'

// ============ Config Schema ============

const configSchema = z.object({
  // Cron schedule (optional, for automated scanning)
  schedule: z.string().optional(),
  
  // OpenRouter API key for LLM extraction
  openRouterApiKey: z.string(),
  
  // LLM models to use
  models: z.array(z.string()),
  
  // Agreement threshold (e.g., 2 of 3)
  agreementThreshold: z.number(),
  
  // Agent identity (ERC-8004)
  agentId: z.string(),
  
  // EVM configuration
  evms: z.array(
    z.object({
      chainSelectorName: z.string(),
      attestationRegistryAddress: z.string(),
      gasLimit: z.string(),
    }),
  ),
  
  // Default filing for cron trigger (optional)
  defaultFilingUrl: z.string().optional(),
  defaultTicker: z.string().optional(),
})

type Config = z.infer<typeof configSchema>

// ============ Types ============

interface FilingRequest {
  ticker: string
  filingUrl: string
}

interface ExtractionResult {
  value: bigint
  agreed: number
  total: number
  responseHash: `0x${string}`
}

// Hash-only attestation struct (CRE 5KB compliant)
// Strings stored off-chain, only hashes on-chain
interface Attestation {
  // Hash chain
  claimHash: `0x${string}`
  evidenceHash: `0x${string}`
  normalizedHash: `0x${string}`
  excerptHash: `0x${string}`
  promptTemplateHash: `0x${string}`
  responseHash: `0x${string}`
  attestationId: `0x${string}`
  
  // Identity
  agentId: `0x${string}`
  
  // Claim identifiers (hashed)
  tickerHash: `0x${string}`
  periodHash: `0x${string}`
  metricHash: `0x${string}`
  unitHash: `0x${string}`
  
  // Value (scaled integer)
  value: bigint
  
  // Agreement
  modelAgreement: number
  modelTotal: number
}

// Off-chain metadata (not stored on-chain)
interface AttestationMetadata {
  ticker: string
  periodId: string
  metricId: string
  unit: string
  evidenceUrl: string
  evidenceSnapshotUrl: string
  humanReadableValue: string
}

// ============ Normalization ============

function normalizeText(rawText: string): { text: string; hash: `0x${string}` } {
  let text = rawText
  
  // Strip script and style tags
  text = text.replace(/<script[\s\S]*?<\/script>/gi, '')
  text = text.replace(/<style[\s\S]*?<\/style>/gi, '')
  
  // Strip HTML tags
  text = text.replace(/<[^>]+>/g, ' ')
  
  // Collapse whitespace
  text = text.replace(/\s+/g, ' ').trim()
  
  // NFC normalize (skip if not available in CRE sandbox)
  if (typeof text.normalize === 'function') {
    text = text.normalize('NFC')
  }
  
  const hash = keccak256(toBytes(text)) as `0x${string}`
  return { text, hash }
}

// ============ SEC EDGAR Parsing ============

function parseEarningsRelease(normalizedText: string, ticker: string): {
  periodId: string
  excerpt: string
  excerptHash: `0x${string}`
} {
  // Find EPS-related keywords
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
  
  // Extract context window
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
  const excerptHash = keccak256(toBytes(excerpt)) as `0x${string}`
  
  // Infer period from content
  const periodId = inferPeriodFromContent(normalizedText)
  
  return { periodId, excerpt, excerptHash }
}

function inferPeriodFromContent(text: string): string {
  // Try fiscal quarter patterns
  const fyqMatch = text.match(/(?:fiscal|FY)\s*(?:20)?(\d{2})\s*Q(\d)/i)
  if (fyqMatch) {
    return `FY20${fyqMatch[1]}Q${fyqMatch[2]}`
  }
  
  // Try calendar quarter patterns
  const cyqMatch = text.match(/Q(\d)\s*(?:20)?(\d{2})/i)
  if (cyqMatch) {
    return `CY20${cyqMatch[2]}Q${cyqMatch[1]}`
  }
  
  // Try quarter ending patterns
  const qeMatch = text.match(/quarter\s+end(?:ed|ing)\s+(\w+)\s+\d+,?\s*(20\d{2})/i)
  if (qeMatch) {
    const month = qeMatch[1].toLowerCase()
    const year = qeMatch[2]
    const monthMap: Record<string, number> = {
      january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
      july: 7, august: 8, september: 9, october: 10, november: 11, december: 12
    }
    const monthNum = monthMap[month] || 1
    const quarter = Math.ceil(monthNum / 3)
    return `CY${year}Q${quarter}`
  }
  
  // Default to current quarter
  const now = new Date()
  const quarter = Math.ceil((now.getMonth() + 1) / 3)
  return `CY${now.getFullYear()}Q${quarter}`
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

Response format:
{"value": <number or null>, "confidence": "high"|"medium"|"low", "source_text": "<quote>"}`,
  userTemplate: `Extract the {{metric_id}} value from this earnings release:

---
{{document}}
---

Return JSON with the extracted value.`,
}

function hashPromptTemplate(): `0x${string}` {
  const content = JSON.stringify({
    id: PROMPT_TEMPLATE.id,
    version: PROMPT_TEMPLATE.version,
    system: PROMPT_TEMPLATE.system,
    userTemplate: PROMPT_TEMPLATE.userTemplate,
  })
  return keccak256(toBytes(content)) as `0x${string}`
}

function renderPrompt(excerpt: string, metricId: string): string {
  return PROMPT_TEMPLATE.userTemplate
    .replace('{{document}}', excerpt)
    .replace('{{metric_id}}', metricId)
}

// Query a single model via OpenRouter
function queryModelSync(
  sendRequester: HTTPSendRequester,
  modelId: string,
  systemPrompt: string,
  userPrompt: string,
  apiKey: string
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
  
  // CRE SDK expects body as base64-encoded string
  const bodyBytes = new TextEncoder().encode(body)
  const bodyBase64 = Buffer.from(bodyBytes).toString('base64')
  
  const response = sendRequester.sendRequest({
    method: 'POST',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: bodyBase64,
  }).result()
  
  if (response.statusCode !== 200) {
    // Include response body in error for debugging
    let errorBody = ''
    try {
      errorBody = Buffer.from(response.body).toString('utf-8')
    } catch { /* ignore */ }
    throw new Error(`OpenRouter error: ${response.statusCode} - ${errorBody.slice(0, 200)}`)
  }
  
  const responseText = Buffer.from(response.body).toString('utf-8')
  const parsed = JSON.parse(responseText)
  return parsed.choices[0].message.content
}

function parseNumericValue(output: string): { value: bigint | null; error?: string } {
  try {
    // Clean up the output - trim and handle markdown code blocks
    let cleanOutput = output.trim()
    if (cleanOutput.startsWith('```')) {
      cleanOutput = cleanOutput.replace(/^```(?:json)?\n?/i, '').replace(/\n?```$/, '')
    }
    
    // Find JSON object boundaries
    const jsonStart = cleanOutput.indexOf('{')
    const jsonEnd = cleanOutput.lastIndexOf('}')
    if (jsonStart >= 0 && jsonEnd > jsonStart) {
      cleanOutput = cleanOutput.slice(jsonStart, jsonEnd + 1)
    }
    
    const parsed = JSON.parse(cleanOutput)
    if (parsed.value === null || parsed.value === undefined) {
      return { value: null, error: 'Model returned null value' }
    }
    // Convert to fixed-point 6 decimals
    const numValue = Number(parsed.value)
    if (isNaN(numValue)) {
      return { value: null, error: `Invalid number: ${parsed.value}` }
    }
    return { value: BigInt(Math.round(numValue * 1_000_000)) }
  } catch (e) {
    return { value: null, error: `Parse error: ${e}` }
  }
}

// ============ Hash Chain ============

function computeClaimHash(
  tickerHash: `0x${string}`,
  periodHash: `0x${string}`,
  metricHash: `0x${string}`,
  value: bigint,
  unitHash: `0x${string}`
): `0x${string}` {
  const encoded = encodeAbiParameters(
    parseAbiParameters('bytes32, bytes32, bytes32, int256, bytes32'),
    [tickerHash, periodHash, metricHash, value, unitHash]
  )
  return keccak256(encoded) as `0x${string}`
}

function computeAttestationId(
  claimHash: `0x${string}`,
  evidenceHash: `0x${string}`,
  normalizedHash: `0x${string}`,
  excerptHash: `0x${string}`,
  promptTemplateHash: `0x${string}`,
  responseHash: `0x${string}`
): `0x${string}` {
  const encoded = encodeAbiParameters(
    parseAbiParameters('bytes32, bytes32, bytes32, bytes32, bytes32, bytes32'),
    [claimHash, evidenceHash, normalizedHash, excerptHash, promptTemplateHash, responseHash]
  )
  return keccak256(encoded) as `0x${string}`
}

// ============ Main Pipeline ============

function fetchAndProcessFiling(
  runtime: Runtime<Config>,
  sendRequester: HTTPSendRequester,
  request: FilingRequest
): Attestation {
  runtime.log(`Fetching filing: ${request.filingUrl}`)
  
  // 1. Fetch document
  // SEC EDGAR requires a User-Agent with contact info
  const response = sendRequester.sendRequest({
    method: 'GET',
    url: request.filingUrl,
    headers: {
      'User-Agent': 'Sabaki/1.0 (contact@sabaki.ai)',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.5',
    },
  }).result()
  
  if (response.statusCode !== 200) {
    throw new Error(`Failed to fetch filing: ${response.statusCode}`)
  }
  
  // response.body might be Uint8Array or bytes array
  const rawBytes = response.body instanceof Uint8Array 
    ? response.body 
    : new Uint8Array(response.body)
  const evidenceHash = keccak256(rawBytes) as `0x${string}`
  
  runtime.log(`Evidence hash: ${evidenceHash.slice(0, 18)}...`)
  
  // 2. Normalize - decode body to string first
  let rawText: string
  try {
    // CRE might not have TextDecoder, try Buffer first
    rawText = Buffer.from(rawBytes).toString('utf-8')
  } catch {
    // Fallback to TextDecoder if Buffer isn't available
    rawText = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes)
  }
  
  const normalized = normalizeText(rawText)
  runtime.log(`Normalized hash: ${normalized.hash.slice(0, 18)}...`)
  
  // 3. Parse earnings release
  const earningsData = parseEarningsRelease(normalized.text, request.ticker)
  runtime.log(`Period: ${earningsData.periodId}`)
  
  // 4. Extract EPS using LLM council
  const promptTemplateHash = hashPromptTemplate()
  const prompt = renderPrompt(earningsData.excerpt, 'non-gaap:EPS')
  
  const models = runtime.config.models
  const apiKey = runtime.config.openRouterApiKey
  runtime.log(`API key prefix: ${apiKey?.slice(0, 10) || 'NOT SET'}...`)
  
  const responses: Array<{ modelId: string; value: bigint | null; raw: string }> = []
  
  // Query each model (within 5 HTTP call limit: 1 SEC + up to 3 LLMs = 4)
  for (const modelId of models.slice(0, 3)) {
    runtime.log(`Querying ${modelId}...`)
    try {
      const raw = queryModelSync(
        sendRequester,
        modelId,
        PROMPT_TEMPLATE.system,
        prompt,
        runtime.config.openRouterApiKey
      )
      runtime.log(`${modelId} raw: ${raw.slice(0, 100)}...`)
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
  
  // 5. Compute consensus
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
  
  // Compute response hash
  const responseHashInput = responses.map(r => r.raw).join('|||')
  const responseHash = keccak256(toBytes(responseHashInput)) as `0x${string}`
  
  // 6. Build hash-only attestation (CRE 5KB compliant)
  const ticker = request.ticker
  const periodId = earningsData.periodId
  const metricId = 'non-gaap:EPS'
  const unit = 'USD/share'
  
  // Pre-hash all strings
  const tickerHash = keccak256(toBytes(ticker)) as `0x${string}`
  const periodHash = keccak256(toBytes(periodId)) as `0x${string}`
  const metricHash = keccak256(toBytes(metricId)) as `0x${string}`
  const unitHash = keccak256(toBytes(unit)) as `0x${string}`
  
  const claimHash = computeClaimHash(tickerHash, periodHash, metricHash, consensusValue, unitHash)
  const attestationId = computeAttestationId(
    claimHash,
    evidenceHash,
    normalized.hash,
    earningsData.excerptHash,
    promptTemplateHash,
    responseHash
  )
  
  runtime.log(`Attestation ID: ${attestationId.slice(0, 18)}...`)
  
  // Return hash-only struct for on-chain
  const attestation: Attestation = {
    claimHash,
    evidenceHash,
    normalizedHash: normalized.hash,
    excerptHash: earningsData.excerptHash,
    promptTemplateHash,
    responseHash,
    attestationId,
    agentId: runtime.config.agentId as `0x${string}`,
    tickerHash,
    periodHash,
    metricHash,
    unitHash,
    value: consensusValue,
    modelAgreement: maxCount,
    modelTotal: responses.length,
  }
  
  // Metadata for off-chain storage (API, logs, indexer)
  const metadata: AttestationMetadata = {
    ticker,
    periodId,
    metricId,
    unit,
    evidenceUrl: request.filingUrl,
    evidenceSnapshotUrl: '',
    humanReadableValue: `${Number(consensusValue) / 1_000_000}`,
  }
  
  // Log metadata for off-chain indexers
  runtime.log(`Metadata: ${JSON.stringify(metadata)}`)
  
  return attestation
}

// ============ Chain Write ============

// ABI for writeAttestation function (hash-only, CRE 5KB compliant)
const WriteAttestationABI = [
  {
    name: 'writeAttestation',
    type: 'function',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'att',
        type: 'tuple',
        components: [
          { name: 'claimHash', type: 'bytes32' },
          { name: 'evidenceHash', type: 'bytes32' },
          { name: 'normalizedHash', type: 'bytes32' },
          { name: 'excerptHash', type: 'bytes32' },
          { name: 'promptTemplateHash', type: 'bytes32' },
          { name: 'responseHash', type: 'bytes32' },
          { name: 'attestationId', type: 'bytes32' },
          { name: 'agentId', type: 'bytes32' },
          { name: 'tickerHash', type: 'bytes32' },
          { name: 'periodHash', type: 'bytes32' },
          { name: 'metricHash', type: 'bytes32' },
          { name: 'unitHash', type: 'bytes32' },
          { name: 'value', type: 'int256' },
          { name: 'modelAgreement', type: 'uint8' },
          { name: 'modelTotal', type: 'uint8' },
          { name: 'attestedAt', type: 'uint256' },
        ],
      },
    ],
    outputs: [],
  },
] as const

function writeAttestationToChain(
  runtime: Runtime<Config>,
  attestation: Attestation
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
  
  // Encode the writeAttestation call (hash-only struct)
  const callData = encodeFunctionData({
    abi: WriteAttestationABI,
    functionName: 'writeAttestation',
    args: [{
      claimHash: attestation.claimHash,
      evidenceHash: attestation.evidenceHash,
      normalizedHash: attestation.normalizedHash,
      excerptHash: attestation.excerptHash,
      promptTemplateHash: attestation.promptTemplateHash,
      responseHash: attestation.responseHash,
      attestationId: attestation.attestationId,
      agentId: attestation.agentId,
      tickerHash: attestation.tickerHash,
      periodHash: attestation.periodHash,
      metricHash: attestation.metricHash,
      unitHash: attestation.unitHash,
      value: attestation.value,
      modelAgreement: attestation.modelAgreement,
      modelTotal: attestation.modelTotal,
      attestedAt: 0n, // Contract sets this
    }],
  })
  
  runtime.log(`Writing to ${evmConfig.attestationRegistryAddress}...`)
  
  // Generate CRE report
  const reportResponse = runtime
    .report({
      encodedPayload: hexToBase64(callData),
      encoderName: 'evm',
      signingAlgo: 'ecdsa',
      hashingAlgo: 'keccak256',
    })
    .result()
  
  // Write via CRE
  const resp = evmClient
    .writeReport(runtime, {
      receiver: evmConfig.attestationRegistryAddress,
      report: reportResponse,
      gasConfig: {
        gasLimit: evmConfig.gasLimit,
      },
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
  
  // Use default filing from config
  const request: FilingRequest = {
    ticker: runtime.config.defaultTicker || 'AAPL',
    filingUrl: runtime.config.defaultFilingUrl || '',
  }
  
  if (!request.filingUrl) {
    throw new Error('No defaultFilingUrl configured')
  }
  
  const httpClient = new HTTPClient()
  
  // Use the CRE SDK pattern: sendRequest(runtime, fetchFn, aggregation)().result()
  // We use identicalAggregation since all nodes should produce same attestation
  const attestation = httpClient
    .sendRequest(
      runtime,
      (sendRequester: HTTPSendRequester) => fetchAndProcessFiling(runtime, sendRequester, request),
      consensusIdenticalAggregation()
    )()
    .result() as Attestation
  
  const txHash = writeAttestationToChain(runtime, attestation)
  
  return `Attested ${request.ticker}: ${Number(attestation.value) / 1_000_000} USD/share (TX: ${txHash})`
}

const onHttpTrigger = (runtime: Runtime<Config>, payload: HTTPPayload): string => {
  runtime.log('=== Sabaki CRE Workflow (HTTP) ===')
  
  // Parse request from HTTP payload - CRE uses 'input' field
  const inputBytes = payload.input
  if (!inputBytes || inputBytes.length === 0) {
    throw new Error('HTTP payload input is empty')
  }
  
  const bodyStr = Buffer.from(inputBytes).toString('utf-8')
  runtime.log(`Raw input: ${bodyStr}`)
  
  const body = JSON.parse(bodyStr) as FilingRequest
  
  runtime.log(`Ticker: ${body.ticker}`)
  runtime.log(`Filing: ${body.filingUrl}`)
  
  const httpClient = new HTTPClient()
  
  const attestation = httpClient
    .sendRequest(
      runtime,
      (sendRequester: HTTPSendRequester) => fetchAndProcessFiling(runtime, sendRequester, body),
      consensusIdenticalAggregation()
    )()
    .result() as Attestation
  
  const txHash = writeAttestationToChain(runtime, attestation)
  
  // Return result with attestation info
  // Note: ticker/periodId are in metadata log, not on-chain struct
  return JSON.stringify({
    ticker: body.ticker,
    tickerHash: attestation.tickerHash,
    periodHash: attestation.periodHash,
    value: Number(attestation.value) / 1_000_000,
    attestationId: attestation.attestationId,
    agreement: `${attestation.modelAgreement}/${attestation.modelTotal}`,
    txHash,
  })
}

// ============ Workflow Init ============

const initWorkflow = (config: Config) => {
  const handlers = []
  
  // HTTP trigger (always enabled)
  const httpCapability = new HTTPCapability()
  handlers.push(
    handler(
      httpCapability.trigger({}),
      onHttpTrigger
    )
  )
  
  // Cron trigger (if schedule configured)
  if (config.schedule) {
    const cronCapability = new CronCapability()
    handlers.push(
      handler(
        cronCapability.trigger({ schedule: config.schedule }),
        onCronTrigger
      )
    )
  }
  
  return handlers
}

export async function main() {
  const runner = await Runner.newRunner<Config>({
    configSchema,
  })
  await runner.run(initWorkflow)
}
