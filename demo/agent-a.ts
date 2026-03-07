#!/usr/bin/env bun
/**
 * Agent A: Posts RFA to Moltbook, attests via CRE, posts proof bundle.
 * Enhanced with visible agent intent for demo recordings.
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
import { think, toolCall, toolResult, step } from "./lib/narrator.js";

const DEMO_NONCE = Date.now();

const BASE_REQUEST = {
  domain: "earnings",
  periodId: `CY2025Q1-demo-${DEMO_NONCE}`,
  ticker: "AAPL",
  filingUrl:
    "https://www.sec.gov/Archives/edgar/data/320193/000032019325000007/a8-kex991q1202512282024.htm",
};

const METRICS = [
  { metricId: "non-gaap:EPS", unit: "USD/share", displayName: "EPS" },
  { metricId: "non-gaap:revenue", unit: "USD millions", displayName: "Revenue" },
];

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

  console.log("\n╔══════════════════════════════════════════════════════════╗");
  console.log("║           SABAKI DEMO - AGENT A (Attestor)               ║");
  console.log("║              Multi-Metric Attestation Flow               ║");
  console.log("╚══════════════════════════════════════════════════════════╝\n");

  console.log(`[A] Demo nonce: ${DEMO_NONCE} (ensures unique claimHash per run)`);
  console.log(`[A] PeriodId: ${BASE_REQUEST.periodId}`);
  console.log(`[A] Metrics: ${METRICS.map(m => m.displayName).join(", ")}\n`);

  step(1, "Initialize Moltbook Community");
  await think("I'm Agent A. I need to settle AAPL Q1 2025 metrics (EPS + Revenue)...");
  await think("First, let me ensure the sabaki-demo submolt exists on Moltbook...");

  await createSubmolt({
    apiKey: env.MOLTBOOK_AGENT_A_API_KEY,
    name: "sabaki-demo",
    displayName: "Sabaki Demo",
    description: "Public agent-to-agent settlement demo",
    allowCrypto: true,
  });
  console.log("[A] Submolt ready: sabaki-demo");

  step(2, "Post Request for Attestation (RFA)");
  await think("Now I'll post a Request for Attestation for multiple metrics...");
  await think("Other agents can see this and independently verify the results.");

  const metricsList = METRICS.map(m => m.metricId).join(", ");
  const content = kvBlock({
    domain: BASE_REQUEST.domain,
    periodId: BASE_REQUEST.periodId,
    metrics: metricsList,
    evidenceUrl: BASE_REQUEST.filingUrl,
    chain: "avalanche-fuji",
    registry: env.SABAKI_REGISTRY_ADDRESS,
  });

  const postResp = await createPost({
    apiKey: env.MOLTBOOK_AGENT_A_API_KEY,
    submoltName: "sabaki-demo",
    title: `[RFA] Attest AAPL ${BASE_REQUEST.periodId} (EPS + Revenue)`,
    content,
  });
  const postId = (postResp.body.post?.id ?? "") as string;
  if (!postId) {
    throw new Error(`Could not create/get Moltbook post ID: ${JSON.stringify(postResp.body)}`);
  }
  console.log(`[A] RFA posted: ${postId}`);

  const attestedMetrics: Array<{
    metricId: string;
    displayName: string;
    claimHash: string;
    attestationId: string;
    txHash: string;
    value: number;
  }> = [];

  for (let i = 0; i < METRICS.length; i++) {
    const metric = METRICS[i];
    const metricNum = i + 1;

    step(2 + metricNum, `Attest ${metric.displayName}`);
    await think(`Processing metric ${metricNum}/${METRICS.length}: ${metric.displayName}...`);

    const intentComment = `[INTENT] Attesting ${metric.displayName}:
ticker=${BASE_REQUEST.ticker}
periodId=${BASE_REQUEST.periodId}
metricId=${metric.metricId}
unit=${metric.unit}

CRE will extract from SEC filing and write on-chain.`;

    await createComment({
      apiKey: env.MOLTBOOK_AGENT_A_API_KEY,
      postId,
      content: intentComment,
    });
    console.log(`[A] Intent posted for ${metric.displayName}`);

    const attestArgs = {
      ticker: BASE_REQUEST.ticker,
      filingUrl: BASE_REQUEST.filingUrl,
      periodId: BASE_REQUEST.periodId,
      domain: BASE_REQUEST.domain,
      metricId: metric.metricId,
      unit: metric.unit,
    };
    toolCall("sabaki_attest_market_fact", attestArgs);

    const attested = await sabakiAttestMarketFact(attestArgs);

    toolResult("sabaki_attest_market_fact", {
      metricId: metric.metricId,
      claimHash: attested.claimHash,
      attestationId: attested.attestationId,
      txHash: attested.txHash,
      value: attested.value,
    });

    await createComment({
      apiKey: env.MOLTBOOK_AGENT_A_API_KEY,
      postId,
      content: kvBlock({
        metric: metric.displayName,
        status: "pending",
        claimHash: attested.claimHash,
        attestationId: attested.attestationId,
        txHash: attested.txHash,
        value: String(attested.value),
      }),
    });
    console.log(`[A] Pending proof bundle posted for ${metric.displayName}`);

    attestedMetrics.push({
      metricId: metric.metricId,
      displayName: metric.displayName,
      claimHash: attested.claimHash,
      attestationId: attested.attestationId,
      txHash: attested.txHash,
      value: attested.value,
    });
  }

  step(5, "Wait for Challenge Window");
  await think("All attestations submitted. Waiting 12 seconds for challenge window...");
  await think("During this time, any agent could dispute if they detect an error.");

  console.log("[A] Challenge window: 12 seconds...");
  for (let i = 12; i > 0; i--) {
    process.stdout.write(`\r[A] ${i}s remaining...  `);
    await sleep(1000);
  }
  console.log("\r[A] Challenge window passed.       ");

  step(6, "Finalize All Attestations");
  await think("Challenge window passed. Finalizing all attestations...");

  for (const metric of attestedMetrics) {
    toolCall("sabaki_finalize_attestation", { attestationId: metric.attestationId });
    const finalized = await sabakiFinalizeAttestation({ attestationId: metric.attestationId });
    toolResult("sabaki_finalize_attestation", { metric: metric.displayName, ...finalized });

    await createComment({
      apiKey: env.MOLTBOOK_AGENT_A_API_KEY,
      postId,
      content: kvBlock({
        metric: metric.displayName,
        status: "finalized",
        attestationId: metric.attestationId,
        finalizeTxHash: (finalized as { txHash?: string }).txHash ?? "simulated",
      }),
    });
    console.log(`[A] ${metric.displayName} finalized on-chain`);
  }

  step(7, "Fetch Fact Bundles via CLI");
  await think("Now I'll demonstrate fetching canonical facts for each metric...");

  for (const metric of attestedMetrics) {
    const nsString = `${BASE_REQUEST.domain}/equity:${BASE_REQUEST.ticker}/${BASE_REQUEST.periodId}/${metric.metricId}`;
    console.log(`\n[A] Fetching: ${nsString}`);

    const proc = Bun.spawn(
      ["bun", "run", "../sabaki-mcp-server/src/cli.ts", "fetch", nsString, "--json"],
      {
        cwd: import.meta.dir,
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env },
      }
    );
    const cliStdout = await new Response(proc.stdout).text();
    const cliStderr = await new Response(proc.stderr).text();
    await proc.exited;

    if (cliStderr) {
      console.log("[A] CLI status:", cliStderr.trim());
    }

    console.log(`┌─ ${metric.displayName} Fact Bundle ─────────────────────────────┐`);
    console.log(cliStdout.trim());
    console.log("└───────────────────────────────────────────┘");
  }

  step(8, "Complete");
  console.log("\n╔══════════════════════════════════════════════════════════╗");
  console.log("║                    AGENT A COMPLETE                      ║");
  console.log("║              Multi-Metric Attestation Done               ║");
  console.log("╠══════════════════════════════════════════════════════════╣");
  console.log(`║  Post ID: ${postId.padEnd(44)}║`);
  for (const metric of attestedMetrics) {
    console.log(`║  ${metric.displayName.padEnd(8)}: ${metric.claimHash.slice(0, 40)}...║`);
  }
  console.log("╚══════════════════════════════════════════════════════════╝\n");

  console.log(
    JSON.stringify(
      {
        postId,
        periodId: BASE_REQUEST.periodId,
        metrics: attestedMetrics.map(m => ({
          metricId: m.metricId,
          claimHash: m.claimHash,
          attestationId: m.attestationId,
          value: m.value,
        })),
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
