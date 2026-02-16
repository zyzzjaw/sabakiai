#!/usr/bin/env npx tsx
/**
 * Write Attestation to Chain
 * 
 * This script:
 * 1. Runs the full attestation pipeline (fetch, normalize, extract)
 * 2. Writes the attestation to AttestationRegistry on Fuji
 * 
 * Usage:
 *   npx tsx write-attestation.ts AAPL "https://www.sec.gov/Archives/..."
 * 
 * Requires:
 *   OPENROUTER_API_KEY - for LLM extraction
 *   PRIVATE_KEY - for signing transaction
 *   ATTESTATION_REGISTRY_ADDRESS - deployed contract
 *   FUJI_RPC_URL - Avalanche Fuji RPC
 */

import { 
  createWalletClient, 
  createPublicClient,
  http, 
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { avalancheFuji } from "viem/chains"

import { processFilingAndAttest, type Config, type FilingRequest } from "./main.js"
import { AttestationRegistryABI } from "./contracts/abi.js"

// Load env
const PRIVATE_KEY = process.env.PRIVATE_KEY as Hex
const ATTESTATION_REGISTRY_ADDRESS = process.env.ATTESTATION_REGISTRY_ADDRESS as Hex
const FUJI_RPC_URL = process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc"
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY

async function main() {
  const args = process.argv.slice(2)
  
  if (args.length < 2) {
    console.log("Usage: npx tsx write-attestation.ts <ticker> <filing-url>")
    console.log("")
    console.log("Example:")
    console.log("  npx tsx write-attestation.ts AAPL https://www.sec.gov/Archives/.../ex99-1.htm")
    console.log("")
    console.log("Environment variables required:")
    console.log("  OPENROUTER_API_KEY")
    console.log("  PRIVATE_KEY")
    console.log("  ATTESTATION_REGISTRY_ADDRESS")
    process.exit(1)
  }
  
  const [ticker, filingUrl] = args
  
  // Validate env
  if (!OPENROUTER_API_KEY) {
    console.error("Error: OPENROUTER_API_KEY not set")
    process.exit(1)
  }
  if (!PRIVATE_KEY) {
    console.error("Error: PRIVATE_KEY not set")
    process.exit(1)
  }
  if (!ATTESTATION_REGISTRY_ADDRESS) {
    console.error("Error: ATTESTATION_REGISTRY_ADDRESS not set")
    process.exit(1)
  }
  
  console.log("=== Sabaki Write Attestation ===")
  console.log(`Ticker: ${ticker}`)
  console.log(`Filing: ${filingUrl}`)
  console.log(`Registry: ${ATTESTATION_REGISTRY_ADDRESS}`)
  console.log("")
  
  // Create wallet client
  const account = privateKeyToAccount(PRIVATE_KEY)
  const walletClient = createWalletClient({
    account,
    chain: avalancheFuji,
    transport: http(FUJI_RPC_URL),
  })
  
  const publicClient = createPublicClient({
    chain: avalancheFuji,
    transport: http(FUJI_RPC_URL),
  })
  
  console.log(`Wallet: ${account.address}`)
  console.log("")
  
  // Build config
  const config: Config = {
    evms: [{
      chainName: "avalanche-testnet-fuji",
      attestationRegistryAddress: ATTESTATION_REGISTRY_ADDRESS,
      gasLimit: "500000",
    }],
    agent: {
      agentId: process.env.AGENT_ID || "0x0000000000000000000000000000000000000000000000000000000000000001",
      erc8004RegistryAddress: process.env.ERC8004_REGISTRY_ADDRESS || "0x947B58885eee5f47C12a1B4320fFc7DC34aC6652",
    },
    sabaki: {
      models: [
        "google/gemini-2.0-flash-001",
        "anthropic/claude-3.5-sonnet",
        "openai/gpt-4o-mini",
      ],
      agreementThreshold: 2,
      promptTemplateId: "eps_extraction_v1",
      openRouterApiKey: OPENROUTER_API_KEY,
    },
  }
  
  const request: FilingRequest = {
    ticker,
    filingUrl,
  }
  
  // Run attestation pipeline
  console.log("--- Running Attestation Pipeline ---")
  const { attestation } = await processFilingAndAttest(request, config)
  
  console.log("")
  console.log("--- Writing to Chain ---")
  
  // Prepare attestation struct for Solidity
  const attestationStruct = {
    claimHash: attestation.claimHash,
    evidenceHash: attestation.evidenceHash,
    normalizedHash: attestation.normalizedHash,
    excerptHash: attestation.excerptHash,
    promptTemplateHash: attestation.promptTemplateHash,
    responseHash: attestation.responseHash,
    attestationId: attestation.attestationId,
    agentId: attestation.agentId,
    claim: {
      ticker: attestation.claim.ticker,
      periodId: attestation.claim.periodId,
      metricId: attestation.claim.metricId,
      value: attestation.claim.value,
      unit: attestation.claim.unit,
    },
    modelAgreement: attestation.modelAgreement,
    modelTotal: attestation.modelTotal,
    evidenceUrl: attestation.evidenceUrl,
    evidenceSnapshotUrl: attestation.evidenceSnapshotUrl,
    attestedAt: 0n, // Contract will set this
  }
  
  // Write to chain
  const txHash = await walletClient.writeContract({
    address: ATTESTATION_REGISTRY_ADDRESS,
    abi: AttestationRegistryABI,
    functionName: "writeAttestation",
    args: [attestationStruct],
  })
  
  console.log(`Transaction submitted: ${txHash}`)
  
  // Wait for confirmation
  console.log("Waiting for confirmation...")
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash })
  
  console.log("")
  console.log("=== Attestation Written ===")
  console.log(`TX Hash: ${receipt.transactionHash}`)
  console.log(`Block: ${receipt.blockNumber}`)
  console.log(`Gas Used: ${receipt.gasUsed}`)
  console.log(`Attestation ID: ${attestation.attestationId}`)
  console.log("")
  console.log("Verify with:")
  console.log(`  npx tsx verify-attestation.ts ${attestation.attestationId}`)
  console.log("")
  console.log("Or lookup by ticker:")
  console.log(`  npx tsx verify-attestation.ts --ticker ${ticker} --period ${attestation.claim.periodId}`)
}

main().catch(err => {
  console.error("Error:", err)
  process.exit(1)
})
