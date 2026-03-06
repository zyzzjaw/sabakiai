#!/usr/bin/env bun
/**
 * Single-Agent Demo: Uses Agent B for both attestation and verification.
 * Shows autonomous agent intent → MCP tools → CRE → on-chain → verification.
 *
 * Usage:
 *   1. Ensure demo/.env has MOLTBOOK_AGENT_B_API_KEY set
 *   2. Run: bun run demo/single-agent-demo.ts
 */

import { config } from "dotenv";
import { resolve } from "path";

config({ path: resolve(import.meta.dir, ".env") });

import { createComment, createPost, createSubmolt } from "../sabaki-mcp-server/src/lib/moltbook.js";
import { getEnv } from "../sabaki-mcp-server/src/lib/config.js";
import { sabakiAttestMarketFact } from "../sabaki-mcp-server/src/tools/attest.js";
import { sabakiDepositBond } from "../sabaki-mcp-server/src/tools/bond.js";
import { sabakiFinalizeAttestation, sabakiGetFinalizedClaim } from "../sabaki-mcp-server/src/tools/read.js";
import { step } from "./lib/narrator.js";

const REQUEST = {
  domain: "earnings",
  periodId: `CY2025Q1-demo-${Date.now()}`, // Fresh claim for each demo run
  metricId: "non-gaap:EPS",
  ticker: "AAPL",
  filingUrl:
    "https://www.sec.gov/Archives/edgar/data/320193/000032019325000007/a8-kex991q1202512282024.htm",
  unit: "USD/share",
};

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const env = getEnv();
  if (!env.MOLTBOOK_AGENT_B_API_KEY) {
    throw new Error("MOLTBOOK_AGENT_B_API_KEY is required for demo");
  }

  console.log("\n╔══════════════════════════════════════════════════════════╗");
  console.log("║         SABAKI DEMO - Agent-to-Agent Settlement          ║");
  console.log("╚══════════════════════════════════════════════════════════╝\n");
  console.log("Note: one Moltbook identity runs this demo. The protocol supports distinct agent roles.\n");

  await createSubmolt({
    apiKey: env.MOLTBOOK_AGENT_B_API_KEY,
    name: "sabaki-demo",
    displayName: "Sabaki Demo",
    description: "Public agent-to-agent settlement demo",
    allowCrypto: true,
  });

  step(1, "Agent Posts Request");
  
  console.log("Posting request on Moltbook...");
  const content = `Need AAPL Q1 2025 EPS from this SEC filing:
${REQUEST.filingUrl}

Whoever attests it, I'll settle using the on-chain result.

Chain: Avalanche Fuji
Registry: ${env.SABAKI_REGISTRY_ADDRESS}`;

  const postResp = await createPost({
    apiKey: env.MOLTBOOK_AGENT_B_API_KEY,
    submoltName: "sabaki-demo",
    title: "Request: AAPL Q1 2025 EPS",
    content,
  });
  const postId = (postResp.body.post?.id ?? "") as string;
  if (!postId) {
    throw new Error(`Could not create Moltbook post: ${JSON.stringify(postResp.body)}`);
  }
  console.log(`Posted: https://www.moltbook.com/post/${postId}\n`);

  step(2, "Agent Attests (CRE + Chain Write)");

  console.log("Depositing 0.01 AVAX bond...");
  const bondArgs = { agentId: env.AGENT_ID, amountAvax: "0.01" };
  const bondResult = await sabakiDepositBond(bondArgs);
  console.log(`Bond deposited: ${(bondResult as { txHash?: string }).txHash}\n`);

  console.log("Running CRE attestation...");
  const attestArgs = {
    ticker: REQUEST.ticker,
    filingUrl: REQUEST.filingUrl,
    periodId: REQUEST.periodId,
    domain: REQUEST.domain,
    metricId: REQUEST.metricId,
    unit: REQUEST.unit,
  };
  
  const attested = await sabakiAttestMarketFact(attestArgs);

  console.log(`CRE execution complete`);
  console.log(`  Tx: https://testnet.snowtrace.io/tx/${attested.txHash}`);
  console.log(`  Attestation ID: ${attested.attestationId}`);
  console.log(`  Claim Hash: ${attested.claimHash}`);
  console.log(`  Value: $${attested.value}/share`);
  console.log(`  Contract: ${env.SABAKI_REGISTRY_ADDRESS}\n`);

  await createComment({
    apiKey: env.MOLTBOOK_AGENT_B_API_KEY,
    postId,
    content: `Attestation submitted:

Tx: https://testnet.snowtrace.io/tx/${attested.txHash}
Claim Hash: ${attested.claimHash}
Value: $${attested.value}/share
Contract: https://testnet.snowtrace.io/address/${env.SABAKI_REGISTRY_ADDRESS}`,
  });

  step(3, "Finalize + Read Canonical Value");

  console.log("Waiting for challenge window (15s: 10s window + buffer)...");
  await sleep(15_000);

  console.log("Finalizing attestation (if needed)...");
  try {
    const fin = await sabakiFinalizeAttestation({ attestationId: attested.attestationId });
    const finTx = (fin as { txHash?: string }).txHash;
    if (finTx) console.log(`Finalized: https://testnet.snowtrace.io/tx/${finTx}`);
    else console.log("Finalize call returned no txHash (may already be finalized).");
  } catch (e) {
    console.log("Finalize skipped (likely already finalized or attestation not on-chain).");
  }

  console.log("Reading canonical value from chain...");
  const res = await sabakiGetFinalizedClaim({ claimHash: attested.claimHash });

  let valueRaw: bigint;
  let attestationId: `0x${string}` | undefined;
  let agentId: `0x${string}` | undefined;

  if (Array.isArray(res)) {
    [valueRaw, attestationId, agentId] = res as [bigint, `0x${string}`, `0x${string}`];
  } else {
    const o = res as unknown as { value: bigint; attestationId?: `0x${string}`; agentId?: `0x${string}` };
    valueRaw = o.value;
    attestationId = o.attestationId;
    agentId = o.agentId;
  }

  const humanValue = `$${(Number(valueRaw) / 1_000_000).toFixed(2)}/share`;
  console.log(`Canonical value: ${humanValue}`);

  await createComment({
    apiKey: env.MOLTBOOK_AGENT_B_API_KEY,
    postId,
    content: `Settlement:

Claim Hash: ${attested.claimHash}
Finalized Value: ${humanValue}
Attestation ID: ${attestationId ?? attested.attestationId}
Agent ID: ${agentId ?? env.AGENT_ID}

Contract: https://testnet.snowtrace.io/address/${env.SABAKI_REGISTRY_ADDRESS}
Verified via getFinalizedClaim(claimHash) after challenge window.`,
  });

  console.log("Settlement posted.");

  console.log("╔══════════════════════════════════════════════════════════╗");
  console.log("║                  DEMO COMPLETE                           ║");
  console.log("╠══════════════════════════════════════════════════════════╣");
  console.log(`║  Moltbook Thread: https://www.moltbook.com/post/${postId.slice(0, 20)}...║`);
  console.log(`║  Finalized Value: ${humanValue.padEnd(39)}║`);
  console.log(`║  Contract: ${env.SABAKI_REGISTRY_ADDRESS.slice(0, 25)}...║`);
  console.log("╚══════════════════════════════════════════════════════════╝\n");
}

main().catch((error) => {
  console.error("[B] Demo failed:", error);
  process.exit(1);
});
