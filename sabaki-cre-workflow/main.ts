/**
 * Sabaki CRE Workflow - Main Entry Point
 * 
 * This file defines the CRE workflow handlers:
 * - HTTP Trigger: Process a specific filing URL (required for demo)
 * - Cron Trigger: Scan for new filings (optional, may hit rate limits)
 * 
 * The workflow:
 * 1. Fetch document and compute content hash
 * 2. Normalize text
 * 3. Extract EPS section
 * 4. Run multi-LLM council extraction
 * 5. Build attestation with full hash chain
 * 6. Write to chain via CRE report
 * 
 * Local Testing:
 * This module exports functions that can be tested locally without CRE SDK.
 * For CRE deployment, the runner wraps these with consensus and chain write.
 */

import { encodeAbiParameters, parseAbiParameters, toHex } from "viem"

import { fetchAndNormalize, type SnapshotWithNormalized } from "./lib/snapshot.js"
import { 
  buildAttestation, 
  hashText, 
  toFixedPoint,
  type Attestation 
} from "./lib/attestation.js"
import { 
  extractWithCouncil, 
  hashPromptTemplate,
  DEFAULT_EPS_PROMPT,
  type ExtractionResult,
  type ExtractionConfig,
} from "./lib/sabaki-engine.js"
import { parseEarningsRelease, inferQuarterYearFromIso } from "./lib/sec-edgar.js"

// ============ Configuration Types ============

export type EvmConfig = {
  chainName: string
  attestationRegistryAddress: string
  gasLimit: string
}

export type AgentConfig = {
  agentId: string
  erc8004RegistryAddress: string
}

export type SabakiConfig = {
  models: string[]
  agreementThreshold: number
  promptTemplateId: string
  openRouterApiKey: string
}

export type Config = {
  evms: EvmConfig[]
  agent: AgentConfig
  sabaki: SabakiConfig
}

// ============ Request/Response Types ============

export type FilingRequest = {
  filingUrl: string      // URL to exhibit 99.1
  ticker: string         // e.g., "AAPL"
  filedAt?: string       // optional ISO date
}

export type AttestationResult = {
  ticker: string
  periodId: string
  value: bigint
  attestationId: string
  agreement: string
  txHash?: string
}

// ============ Main Processing Logic ============

/**
 * Process a single filing and build an attestation.
 * 
 * This is the core logic that:
 * 1. Fetches and normalizes the document
 * 2. Extracts EPS using multi-LLM council
 * 3. Builds the attestation with full hash chain
 * 
 * Note: Chain write happens separately in CRE context.
 * 
 * @param request - Filing request with URL and ticker
 * @param config - Configuration
 * @returns Attestation ready for chain write
 */
export async function processFilingAndAttest(
  request: FilingRequest,
  config: Config
): Promise<{ attestation: Attestation; extraction: ExtractionResult; snapshot: SnapshotWithNormalized }> {
  const sabakiConfig = config.sabaki
  
  console.log(`[1/6] Fetching and normalizing: ${request.filingUrl}`)
  
  // 1. Fetch and snapshot the document
  const snapshot = await fetchAndNormalize(request.filingUrl)
  
  console.log(`      Content hash: ${snapshot.contentHash.slice(0, 18)}...`)
  console.log(`      Normalized hash: ${snapshot.normalized.hash.slice(0, 18)}...`)
  
  // 2. Parse earnings release to find EPS section
  console.log(`[2/6] Parsing earnings release...`)
  const earningsData = parseEarningsRelease(snapshot.normalized.text, request.ticker)
  
  console.log(`      Period: ${earningsData.periodId}`)
  console.log(`      Excerpt: ${earningsData.excerptStart}-${earningsData.excerptEnd} (${earningsData.excerpt.length} chars)`)
  
  // 3. Load prompt template and hash it
  console.log(`[3/6] Loading prompt template...`)
  const promptTemplate = DEFAULT_EPS_PROMPT // TODO: Load from config/registry
  const promptTemplateHash = hashPromptTemplate(promptTemplate)
  
  console.log(`      Template: ${promptTemplate.id} v${promptTemplate.version}`)
  console.log(`      Template hash: ${promptTemplateHash.slice(0, 18)}...`)
  
  // 4. Run multi-LLM extraction
  console.log(`[4/6] Running multi-LLM extraction...`)
  console.log(`      Models: ${sabakiConfig.models.join(", ")}`)
  
  const extractionConfig: ExtractionConfig = {
    models: sabakiConfig.models,
    agreementThreshold: sabakiConfig.agreementThreshold,
    openRouterApiKey: sabakiConfig.openRouterApiKey,
  }
  
  const extraction = await extractWithCouncil(
    earningsData.excerpt,
    "non-gaap:EPS",
    promptTemplate,
    extractionConfig
  )
  
  console.log(`      Value: ${extraction.value} (${extraction.agreed}/${extraction.total} agree)`)
  console.log(`      Response hash: ${extraction.responseHash.slice(0, 18)}...`)
  
  // Check agreement threshold
  if (extraction.agreed < sabakiConfig.agreementThreshold) {
    throw new Error(
      `Agreement threshold not met: ${extraction.agreed}/${extraction.total} ` +
      `(need ${sabakiConfig.agreementThreshold})`
    )
  }
  
  // 5. Build attestation with full hash chain
  console.log(`[5/6] Building attestation...`)
  
  const attestation = buildAttestation({
    claim: {
      ticker: request.ticker,
      periodId: earningsData.periodId,
      metricId: "non-gaap:EPS",
      value: extraction.value,
      unit: "USD/share",
    },
    evidenceHash: snapshot.contentHash,
    normalizedHash: snapshot.normalized.hash,
    excerptHash: earningsData.excerptHash,
    promptTemplateHash,
    responseHash: extraction.responseHash,
    agentId: config.agent.agentId as `0x${string}`,
    modelAgreement: extraction.agreed,
    modelTotal: extraction.total,
    evidenceUrl: request.filingUrl,
    evidenceSnapshotUrl: "", // IPFS upload skipped for now (5 HTTP call limit)
  })
  
  console.log(`      Claim hash: ${attestation.claimHash.slice(0, 18)}...`)
  console.log(`      Attestation ID: ${attestation.attestationId.slice(0, 18)}...`)
  
  console.log(`[6/6] Attestation ready for chain write`)
  
  return { attestation, extraction, snapshot }
}

// ============ ABI Encoding for Chain Write ============

/**
 * Encode attestation for chain write.
 * Must match Solidity struct layout in AttestationRegistry.sol
 */
export function encodeAttestationForChain(attestation: Attestation): `0x${string}` {
  const encoded = encodeAbiParameters(
    parseAbiParameters(
      "bytes32 claimHash, bytes32 evidenceHash, bytes32 normalizedHash, bytes32 excerptHash, " +
      "bytes32 promptTemplateHash, bytes32 responseHash, bytes32 attestationId, bytes32 agentId, " +
      "(string ticker, string periodId, string metricId, int256 value, string unit) claim, " +
      "uint8 modelAgreement, uint8 modelTotal, string evidenceUrl, string evidenceSnapshotUrl, uint256 attestedAt"
    ),
    [
      attestation.claimHash,
      attestation.evidenceHash,
      attestation.normalizedHash,
      attestation.excerptHash,
      attestation.promptTemplateHash,
      attestation.responseHash,
      attestation.attestationId,
      attestation.agentId,
      {
        ticker: attestation.claim.ticker,
        periodId: attestation.claim.periodId,
        metricId: attestation.claim.metricId,
        value: attestation.claim.value,
        unit: attestation.claim.unit,
      },
      attestation.modelAgreement,
      attestation.modelTotal,
      attestation.evidenceUrl,
      attestation.evidenceSnapshotUrl,
      BigInt(0), // attestedAt filled by contract
    ]
  )
  
  return encoded
}

// ============ Local Testing Entry Point ============

/**
 * Run the workflow locally (without CRE).
 * Useful for testing the extraction pipeline.
 */
export async function runLocal(request: FilingRequest, config: Config): Promise<AttestationResult> {
  const { attestation, extraction } = await processFilingAndAttest(request, config)
  
  // In local mode, we don't write to chain
  // Just return the result
  return {
    ticker: request.ticker,
    periodId: attestation.claim.periodId,
    value: extraction.value,
    attestationId: attestation.attestationId,
    agreement: `${extraction.agreed}/${extraction.total}`,
  }
}

// ============ CLI Entry Point ============

async function main() {
  const args = process.argv.slice(2)
  
  if (args.length < 2) {
    console.log("Usage: npx ts-node main.ts <ticker> <filing-url>")
    console.log("")
    console.log("Example:")
    console.log("  npx ts-node main.ts AAPL https://www.sec.gov/Archives/edgar/.../ex99-1.htm")
    console.log("")
    console.log("Environment variables required:")
    console.log("  OPENROUTER_API_KEY - OpenRouter API key for LLM access")
    console.log("  AGENT_ID - ERC-8004 agent identity (optional, defaults to zero)")
    process.exit(1)
  }
  
  const [ticker, filingUrl] = args
  
  const openRouterApiKey = process.env.OPENROUTER_API_KEY
  if (!openRouterApiKey) {
    console.error("Error: OPENROUTER_API_KEY environment variable required")
    process.exit(1)
  }
  
  const config: Config = {
    evms: [{
      chainName: "avalanche-testnet-fuji",
      attestationRegistryAddress: "0x0000000000000000000000000000000000000000", // TODO: Deploy
      gasLimit: "500000",
    }],
    agent: {
      agentId: process.env.AGENT_ID || "0x0000000000000000000000000000000000000000000000000000000000000000",
      erc8004RegistryAddress: "0x0000000000000000000000000000000000000000",
    },
    sabaki: {
      models: [
        "google/gemini-2.0-flash-001",
        "anthropic/claude-3.5-sonnet",
        "openai/gpt-4o-mini",
      ],
      agreementThreshold: 2,
      promptTemplateId: "eps_extraction_v1",
      openRouterApiKey,
    },
  }
  
  console.log("=== Sabaki CRE Workflow (Local Mode) ===")
  console.log(`Ticker: ${ticker}`)
  console.log(`Filing: ${filingUrl}`)
  console.log("")
  
  try {
    const result = await runLocal({ ticker, filingUrl }, config)
    
    console.log("")
    console.log("=== Result ===")
    console.log(`Ticker: ${result.ticker}`)
    console.log(`Period: ${result.periodId}`)
    console.log(`Value: ${Number(result.value) / 1_000_000} (raw: ${result.value})`)
    console.log(`Agreement: ${result.agreement}`)
    console.log(`Attestation ID: ${result.attestationId}`)
  } catch (error) {
    console.error("")
    console.error("=== Error ===")
    console.error(error)
    process.exit(1)
  }
}

// Run if called directly
const isMainModule = import.meta.url === `file://${process.argv[1]}`
if (isMainModule) {
  main()
}
