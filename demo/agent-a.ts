#!/usr/bin/env bun
/**
 * Agent A: Posts RFA to Moltbook, attests via CRE, posts proof bundle.
 *
 * Usage:
 *   1. Copy demo/.env.example to demo/.env and fill in your values
 *   2. Set MOLTBOOK_AGENT_A_API_KEY in demo/.env
 *   3. Run: bun run demo/agent-a.ts
 */

import { config } from "dotenv";
import { resolve } from "path";

config({ path: resolve(import.meta.dir, ".env") });

import { createComment, createPost, createSubmolt } from "../sabaki-mcp-server/src/lib/moltbook.js";
import { getEnv } from "../sabaki-mcp-server/src/lib/config.js";
import { sabakiAttestMarketFact } from "../sabaki-mcp-server/src/tools/attest.js";
import { sabakiFinalizeAttestation } from "../sabaki-mcp-server/src/tools/read.js";

const REQUEST = {
  domain: "earnings",
  periodId: "CY2025Q1",
  metricId: "non-gaap:EPS",
  ticker: "AAPL",
  filingUrl:
    "https://www.sec.gov/Archives/edgar/data/320193/000032019325000007/a8-kex991q1202512282024.htm",
  unit: "USD/share",
};

function kvBlock(lines: Record<string, string>) {
  return Object.entries(lines)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const env = getEnv();
  if (!env.MOLTBOOK_AGENT_A_API_KEY) {
    throw new Error("MOLTBOOK_AGENT_A_API_KEY is required for demo/agent-a.ts");
  }

  console.log("[A] Ensuring submolt exists...");
  await createSubmolt({
    apiKey: env.MOLTBOOK_AGENT_A_API_KEY,
    name: "sabaki-demo",
    displayName: "Sabaki Demo",
    description: "Public agent-to-agent settlement demo",
    allowCrypto: true,
  });

  const content = kvBlock({
    domain: REQUEST.domain,
    periodId: REQUEST.periodId,
    metricId: REQUEST.metricId,
    evidenceUrl: REQUEST.filingUrl,
    chain: "avalanche-fuji",
    registry: env.SABAKI_REGISTRY_ADDRESS,
  });

  console.log("[A] Posting RFA...");
  const postResp = await createPost({
    apiKey: env.MOLTBOOK_AGENT_A_API_KEY,
    submoltName: "sabaki-demo",
    title: "[RFA] Attest AAPL EPS CY2025Q1",
    content,
  });
  const postId = (postResp.body.post?.id ?? "") as string;
  if (!postId) {
    throw new Error(`Could not create/get Moltbook post ID: ${JSON.stringify(postResp.body)}`);
  }
  console.log(`[A] Post created: ${postId}`);

  console.log("[A] Running attestation via CRE --broadcast...");
  const attested = await sabakiAttestMarketFact({
    ticker: REQUEST.ticker,
    filingUrl: REQUEST.filingUrl,
    periodId: REQUEST.periodId,
    domain: REQUEST.domain,
    metricId: REQUEST.metricId,
    unit: REQUEST.unit,
  });

  await createComment({
    apiKey: env.MOLTBOOK_AGENT_A_API_KEY,
    postId,
    content: kvBlock({
      status: "pending",
      claimHash: attested.claimHash,
      attestationId: attested.attestationId,
      txHash: attested.txHash,
      value: String(attested.value),
    }),
  });
  console.log("[A] Pending proof bundle posted.");

  console.log("[A] Waiting 12s for challenge window...");
  await sleep(12_000);

  const finalized = await sabakiFinalizeAttestation({ attestationId: attested.attestationId });
  await createComment({
    apiKey: env.MOLTBOOK_AGENT_A_API_KEY,
    postId,
    content: kvBlock({
      status: "finalized",
      attestationId: attested.attestationId,
      finalizeTxHash: (finalized as { txHash?: string }).txHash ?? "simulated",
    }),
  });
  console.log("[A] Finalization comment posted.");

  console.log(
    JSON.stringify(
      {
        postId,
        claimHash: attested.claimHash,
        attestationId: attested.attestationId,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error("[A] Demo failed:", error);
  process.exit(1);
});
