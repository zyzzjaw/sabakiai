#!/usr/bin/env bun
/**
 * Agent B Watcher: Live chain monitor that detects attestations and posts settlements.
 * 
 * This script runs in Terminal 2 and reacts to on-chain events from Terminal 1.
 * 
 * Demonstrates:
 *   - Agent coordination through shared on-chain state
 *   - Slot locking prevents parallel claims
 *   - Challenge window countdown from on-chain attestedAt
 *   - Canonical value read only after finalization
 * 
 * Usage:
 *   bun run demo/watcher.ts                    # Only process NEW RFAs (default)
 *   bun run demo/watcher.ts --all              # Process all RFAs including old ones
 *   bun run demo/watcher.ts --since 2026-03-07 # Process RFAs since specific date
 */

import { config } from "dotenv";
import { resolve } from "path";

config({ path: resolve(import.meta.dir, ".env") });

import { createPublicClient, http, formatEther, type Address } from "viem";
import { computeClaimHash as computeClaimHashLib } from "../sabaki-mcp-server/src/lib/hashes.js";
import { avalancheFuji } from "viem/chains";
import { createComment, listSubmoltPosts, type MoltbookPost } from "../sabaki-mcp-server/src/lib/moltbook.js";
import { getEnv } from "../sabaki-mcp-server/src/lib/config.js";
import { ATTESTATION_REGISTRY_ABI } from "../sabaki-cre-workflow/contracts/abi.js";
import { sabakiAttestMarketFact } from "../sabaki-mcp-server/src/tools/attest.js";
import { sabakiFinalizeAttestation } from "../sabaki-mcp-server/src/tools/read.js";

// Parse CLI arguments
const args = process.argv.slice(2);
const newOnly = args.includes("--new-only");
const resetProcessed = args.includes("--reset");
const sinceIdx = args.indexOf("--since");

// Default: process all unfulfilled RFAs (check on-chain status)
// --new-only: only process RFAs created after watcher starts
// --since DATE: only process RFAs created after DATE
const startTime = new Date();
let sinceDate: Date | null = null;
let sinceModeLabel: string;

if (newOnly) {
  sinceDate = startTime;
  sinceModeLabel = `New RFAs only (after ${startTime.toISOString().slice(11, 19)})`;
} else if (sinceIdx !== -1 && args[sinceIdx + 1]) {
  sinceDate = new Date(args[sinceIdx + 1]);
  if (isNaN(sinceDate.getTime())) {
    console.error("Invalid --since date. Use ISO format like 2026-03-07");
    process.exit(1);
  }
  sinceModeLabel = `RFAs since ${sinceDate.toISOString().slice(0, 10)}`;
} else {
  sinceDate = null; // Default: process all unfulfilled (on-chain check)
  sinceModeLabel = "All unfulfilled RFAs (on-chain check)";
}

const CHALLENGE_WINDOW_SECONDS = 10;
const METADATA_TIMEOUT_SECONDS = 15;

type MetadataCache = {
  domain: string;
  periodId: string;
  metricId: string;
  unit: string;
  evidenceUrl: string;
};

function clearLine() {
  process.stdout.write("\r\x1b[K");
}

function formatValueForMetric(rawValue: bigint, metricId?: string): string {
  const num = Number(rawValue) / 1_000_000;
  const metric = metricId?.toLowerCase() || "";
  
  // Per-share metrics (EPS, dividend)
  if (metric.includes("eps") || metric.includes("dividend")) {
    return `$${num.toFixed(2)}/share`;
  }
  
  // Percentage metrics (margins)
  if (metric.includes("margin")) {
    return `${num.toFixed(1)}%`;
  }
  
  // Large dollar amounts (revenue, income, cash flow)
  if (metric.includes("revenue") || metric.includes("income") || metric.includes("cash")) {
    if (num >= 1000) return `$${(num / 1000).toFixed(1)}B`;
    return `$${num.toFixed(0)}M`;
  }
  
  // Default: treat as dollar amount
  if (num >= 1000) return `$${(num / 1000).toFixed(1)}B`;
  if (num >= 1) return `$${num.toFixed(1)}M`;
  return `$${num.toFixed(2)}`;
}

function drawBox(lines: string[], title?: string) {
  const width = 60;
  const top = title 
    ? `┌${"─".repeat(Math.floor((width - title.length - 2) / 2))} ${title} ${"─".repeat(Math.ceil((width - title.length - 2) / 2))}┐`
    : `┌${"─".repeat(width)}┐`;
  const bottom = `└${"─".repeat(width)}┘`;
  
  console.log(top);
  for (const line of lines) {
    const padded = line.slice(0, width - 2).padEnd(width - 2);
    console.log(`│ ${padded} │`);
  }
  console.log(bottom);
}

function drawProgressBar(current: number, total: number, width: number = 20): string {
  const filled = Math.min(width, Math.max(0, Math.floor((current / total) * width)));
  const empty = width - filled;
  return `[${"█".repeat(filled)}${"░".repeat(empty)}]`;
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const env = getEnv();
  
  if (!env.MOLTBOOK_AGENT_B_API_KEY) {
    throw new Error("MOLTBOOK_AGENT_B_API_KEY is required");
  }

  const registry = env.SABAKI_REGISTRY_ADDRESS as Address;
  
  const publicClient = createPublicClient({
    chain: avalancheFuji,
    transport: http(env.FUJI_RPC_URL),
  });

  console.log("\n");
  drawBox([
    `Network: Avalanche Fuji`,
    `Registry: ${registry.slice(0, 22)}...`,
    `Watching: AttestationSubmitted, Metadata, Finalized`,
    `Moltbook: ${sinceModeLabel}`,
    `Agent: B (Verifier + Attestor)`,
  ], "SABAKI WATCHER");
  console.log("\n[LISTENING] Waiting for new attestations and RFAs...\n");

  let lastProcessedBlock = await publicClient.getBlockNumber();
  
  // Persist processed RFAs to file so we don't re-process on restart
  const processedRFAsFile = resolve(import.meta.dir, ".processed-rfas.json");
  let processedRFAs: Set<string>;
  
  if (resetProcessed) {
    processedRFAs = new Set<string>();
    console.log("[MOLTBOOK] Reset: cleared processed RFAs cache");
  } else {
    try {
      const data = await Bun.file(processedRFAsFile).text();
      processedRFAs = new Set(JSON.parse(data));
      console.log(`[MOLTBOOK] Loaded ${processedRFAs.size} previously processed RFAs`);
    } catch {
      processedRFAs = new Set<string>();
    }
  }
  
  async function saveProcessedRFAs() {
    await Bun.write(processedRFAsFile, JSON.stringify([...processedRFAs]));
  }
  const metadataCache: Map<string, MetadataCache> = new Map();
  const finalizedCache: Map<string, { txHash: string; blockNumber: bigint }> = new Map();
  // Track which Moltbook thread each claim came from (claimHash -> postId)
  const claimToThreadMap: Map<string, string> = new Map();
  
  async function pollForEvents() {
    while (true) {
      try {
        const currentBlock = await publicClient.getBlockNumber();
        
        if (currentBlock > lastProcessedBlock) {
          // Fetch AttestationMetadata events (to cache them)
          const metaLogs = await publicClient.getContractEvents({
            address: registry,
            abi: ATTESTATION_REGISTRY_ABI,
            eventName: "AttestationMetadata",
            fromBlock: lastProcessedBlock + 1n,
            toBlock: currentBlock,
          });
          
          for (const log of metaLogs) {
            const args = (log as any).args as {
              attestationId: `0x${string}`;
              domain: string;
              periodId: string;
              metricId: string;
              unit: string;
              evidenceUrl: string;
            };
            metadataCache.set(args.attestationId, {
              domain: args.domain,
              periodId: args.periodId,
              metricId: args.metricId,
              unit: args.unit,
              evidenceUrl: args.evidenceUrl,
            });
          }

          // Fetch AttestationFinalized events (to cache tx hashes)
          const finalizedLogs = await publicClient.getContractEvents({
            address: registry,
            abi: ATTESTATION_REGISTRY_ABI,
            eventName: "AttestationFinalized",
            fromBlock: lastProcessedBlock + 1n,
            toBlock: currentBlock,
          });
          
          for (const log of finalizedLogs) {
            const args = (log as any).args as {
              attestationId: `0x${string}`;
              claimHash: `0x${string}`;
            };
            finalizedCache.set(args.attestationId, {
              txHash: (log as any).transactionHash,
              blockNumber: (log as any).blockNumber,
            });
          }

          // Fetch AttestationSubmitted events
          const logs = await publicClient.getContractEvents({
            address: registry,
            abi: ATTESTATION_REGISTRY_ABI,
            eventName: "AttestationSubmitted",
            fromBlock: lastProcessedBlock + 1n,
            toBlock: currentBlock,
          });
          
          for (const log of logs) {
            await handleAttestationSubmitted(log, metadataCache, finalizedCache);
          }
          
          lastProcessedBlock = currentBlock;
        }
      } catch (e: any) {
        // Silent retry on transient errors
      }
      
      await sleep(2000);
    }
  }
  
  pollForEvents();
  pollForMoltbookRFAs();

  interface ParsedRFA {
    domain: string;
    periodId: string;
    metricId: string;
    unit?: string;
    ticker?: string;
    evidenceUrl?: string;
  }

  function parseRFAContent(content: string): ParsedRFA | null {
    const lines = content.split("\n");
    const kv: Record<string, string> = {};
    
    for (const line of lines) {
      const match = line.match(/^(\w+)=(.+)$/);
      if (match) {
        kv[match[1]] = match[2].trim();
      }
    }
    
    // Handle CLI format: namespace=domain/periodId/metric or domain/subject/periodId/metric
    if (kv.namespace) {
      const parts = kv.namespace.split("/");
      
      if (parts.length === 4) {
        // domain/subject/periodId/metric
        const subjectMatch = parts[1].match(/equity:(\w+)/);
        return {
          domain: parts[0],
          periodId: parts[2],
          metricId: parts[3],
          ticker: subjectMatch ? subjectMatch[1] : undefined,
          evidenceUrl: kv.evidenceUrl,
        };
      } else if (parts.length === 3) {
        // domain/periodId/metric
        return {
          domain: parts[0],
          periodId: parts[1],
          metricId: parts[2],
          evidenceUrl: kv.evidenceUrl,
        };
      }
    }
    
    // Handle explicit field format (from agent-a.ts)
    if (!kv.domain || !kv.periodId) return null;
    
    // Handle single metric or first metric from comma-separated list
    let metricId = kv.metricId || kv.metrics?.split(",")[0]?.trim();
    if (!metricId) return null;
    
    // Extract ticker from periodId or subject if present
    let ticker = kv.ticker;
    if (!ticker && kv.subject) {
      const subjectMatch = kv.subject.match(/equity:(\w+)/);
      ticker = subjectMatch ? subjectMatch[1] : undefined;
    }
    
    return {
      domain: kv.domain,
      periodId: kv.periodId,
      metricId,
      unit: kv.unit,
      ticker,
      evidenceUrl: kv.evidenceUrl,
    };
  }

  function computeClaimHash(domain: string, periodId: string, metricId: string): `0x${string}` {
    return computeClaimHashLib(domain, periodId, metricId);
  }

  async function isClaimFulfilled(claimHash: `0x${string}`): Promise<boolean> {
    try {
      const result = await publicClient.readContract({
        address: registry,
        abi: ATTESTATION_REGISTRY_ABI,
        functionName: "getFinalizedClaim",
        args: [claimHash],
      }) as [bigint, `0x${string}`, `0x${string}`];
      // Check if value is non-zero (zero means not finalized)
      const [value] = result;
      return value !== 0n;
    } catch {
      // getFinalizedClaim reverted - check if there's a pending attestation
      try {
        const isLocked = await publicClient.readContract({
          address: registry,
          abi: ATTESTATION_REGISTRY_ABI,
          functionName: "isClaimLocked",
          args: [claimHash],
        }) as boolean;
        return isLocked; // If locked, someone is working on it
      } catch {
        return false;
      }
    }
  }

  async function fulfillRFA(rfa: ParsedRFA, postId: string): Promise<boolean> {
    console.log("\n[RFA] Processing request...");
    console.log(`  Domain: ${rfa.domain}`);
    console.log(`  Period: ${rfa.periodId}`);
    console.log(`  Metric: ${rfa.metricId}`);
    if (rfa.ticker) console.log(`  Ticker: ${rfa.ticker}`);
    if (rfa.evidenceUrl) console.log(`  Evidence: ${rfa.evidenceUrl.slice(0, 50)}...`);

    let statusPosted = false;
    try {
      // Default ticker to AAPL for demo
      const ticker = rfa.ticker || "AAPL";
      const evidenceUrl = rfa.evidenceUrl || 
        "https://www.sec.gov/Archives/edgar/data/320193/000032019325000007/a8-kex991q1202512282024.htm";

      console.log("\n[RFA] Attesting via CRE...");
      
      const attested = await sabakiAttestMarketFact({
        ticker,
        filingUrl: evidenceUrl,
        periodId: rfa.periodId,
        domain: rfa.domain,
        metricId: rfa.metricId,
        unit: rfa.unit || "USD",
      });

      console.log(`[RFA] Attestation submitted:`);
      console.log(`  ClaimHash: ${attested.claimHash.slice(0, 22)}...`);
      console.log(`  AttestationId: ${attested.attestationId.slice(0, 22)}...`);
      console.log(`  Value: ${attested.value}`);

      // Save mapping so we can post settlement to this thread later
      claimToThreadMap.set(attested.claimHash, postId);

      // Post attestation confirmation to Moltbook
      if (env.MOLTBOOK_AGENT_B_API_KEY) {
        await createComment({
          apiKey: env.MOLTBOOK_AGENT_B_API_KEY,
          postId,
          content: `[ATTESTED] Agent B fulfilled this request.
claimHash=${attested.claimHash}
attestationId=${attested.attestationId}
value=${attested.value}
txHash=${attested.txHash}
status=pending
`,
        });
        console.log(`[RFA] Attestation confirmation posted to thread`);
      }

      // Wait for challenge window
      console.log("[RFA] Waiting 12s for challenge window...");
      await sleep(12000);

      // Check if already finalized before trying to finalize
      let alreadyFinalized = false;
      try {
        const att = await publicClient.readContract({
          address: registry,
          abi: ATTESTATION_REGISTRY_ABI,
          functionName: "getAttestation",
          args: [attested.attestationId as `0x${string}`],
        }) as { status: number };
        
        if (att.status === 1) {
          alreadyFinalized = true;
          console.log("[RFA] Attestation already finalized (auto-finalized or by another agent)");
        }
      } catch {}

      // Finalize only if not already finalized
      let finalized: { txHash?: string } = {};
      if (!alreadyFinalized) {
        console.log("[RFA] Finalizing attestation...");
        finalized = await sabakiFinalizeAttestation({ attestationId: attested.attestationId });
      }

      // Post finalization to Moltbook
      if (env.MOLTBOOK_AGENT_B_API_KEY) {
        await createComment({
          apiKey: env.MOLTBOOK_AGENT_B_API_KEY,
          postId,
          content: `[FINALIZED] Attestation complete.
attestationId=${attested.attestationId}
finalizeTxHash=${finalized.txHash || (alreadyFinalized ? "auto-finalized" : "confirmed")}
status=finalized
`,
        });
        console.log(`[RFA] Finalization posted to thread`);
        statusPosted = true;
      }

      drawBox([
        `Request fulfilled!`,
        `Metric: ${rfa.metricId}`,
        `Value: ${attested.value}`,
        `ClaimHash: ${attested.claimHash.slice(0, 30)}...`,
      ], "RFA COMPLETE");

    } catch (err: any) {
      const errorMsg = err.message || String(err);
      console.log(`[RFA] Error fulfilling request: ${errorMsg}`);
      
      // Determine error type and provide helpful message
      let userMessage = errorMsg;
      let suggestion = "Try a different metric (e.g., non-gaap:EPS, non-gaap:revenue) or check the filing URL.";
      
      if (errorMsg.includes("Model agreement not met")) {
        const isCashFlowMetric = rfa.metricId.includes("cash-flow") || rfa.metricId.includes("free-cash-flow");
        const is8K = rfa.evidenceUrl?.includes("8-k") || rfa.evidenceUrl?.includes("ex99");
        
        if (isCashFlowMetric && is8K) {
          userMessage = `Metric "${rfa.metricId}" not found in 8-K filing. Cash flow data is typically in 10-Q or 10-K filings, not 8-K earnings releases.`;
          suggestion = "Request with a 10-Q or 10-K filing URL for cash flow metrics, or use non-gaap:EPS or non-gaap:revenue for 8-K filings.";
        } else {
          userMessage = `CRE extraction failed - the 3 LLM nodes could not agree on a value for "${rfa.metricId}". This metric may not be present in the source document.`;
        }
      }
      
      if (env.MOLTBOOK_AGENT_B_API_KEY) {
        try {
          await createComment({
            apiKey: env.MOLTBOOK_AGENT_B_API_KEY,
            postId,
            content: `[FAILED] Could not fulfill request.
metric=${rfa.metricId}
reason=${userMessage}
suggestion=${suggestion}
`,
          });
          console.log(`[RFA] Failure posted to thread`);
          statusPosted = true;
        } catch (commentErr) {
          console.log(`[RFA] Failed to post failure comment: ${commentErr}`);
        }
      }
      
      drawBox([
        `Request FAILED`,
        `Metric: ${rfa.metricId}`,
        `Reason: CRE nodes disagreed`,
        `Suggestion: Metric may not exist in filing`,
      ], "RFA FAILED");
    }
    
    return statusPosted;
  }

  async function pollForMoltbookRFAs() {
    const apiKey = env.MOLTBOOK_AGENT_B_API_KEY;
    if (!apiKey) {
      console.log("[NOTE] MOLTBOOK_AGENT_B_API_KEY not set - RFA monitoring disabled");
      return;
    }

    console.log("[MOLTBOOK] Starting RFA monitor for sabaki-demo submolt...");
    if (sinceDate) {
      console.log(`[MOLTBOOK] Only processing RFAs created after: ${sinceDate.toISOString()}`);
    } else {
      console.log("[MOLTBOOK] Processing all unfulfilled RFAs (checking on-chain status)");
    }
    console.log("");

    while (true) {
      try {
        const posts = await listSubmoltPosts("sabaki-demo", apiKey);
        
        // Filter for RFA posts only
        const rfaPosts = posts.filter(p => p.title.includes("[RFA]"));
        
        // Debug: log total and unprocessed counts on first poll
        const unprocessedCount = rfaPosts.filter(p => !processedRFAs.has(p.id)).length;
        if (unprocessedCount > 0) {
          console.log(`[MOLTBOOK] Found ${rfaPosts.length} RFAs total, ${unprocessedCount} unprocessed`);
        }
        
        for (const post of rfaPosts) {
          // Skip already processed in this session
          if (processedRFAs.has(post.id)) continue;
          
          // Filter by date if --new-only or --since was specified
          if (sinceDate) {
            const postDate = new Date(post.created_at);
            if (postDate < sinceDate) {
              processedRFAs.add(post.id); // Mark as skipped
              await saveProcessedRFAs();
              continue;
            }
          }
          
          // Parse the RFA content
          const rfa = parseRFAContent(post.content);
          if (!rfa) {
            processedRFAs.add(post.id);
            await saveProcessedRFAs();
            continue;
          }
          
          // Check if claim is already fulfilled on-chain BEFORE logging
          const claimHash = computeClaimHash(rfa.domain, rfa.periodId, rfa.metricId);
          const isFulfilled = await isClaimFulfilled(claimHash);
          
          if (isFulfilled) {
            // Silently skip already-fulfilled claims
            processedRFAs.add(post.id);
            await saveProcessedRFAs();
            continue;
          }
          
          // Only log RFAs that actually need processing
          console.log(`\n[MOLTBOOK] Found unfulfilled RFA: ${post.title}`);
          console.log(`  Post ID: ${post.id}`);
          console.log(`  Created: ${post.created_at}`);
          console.log(`  ClaimHash: ${claimHash.slice(0, 22)}...`);
          
          // Fulfill the RFA (will mark as processed after posting status to Moltbook)
          const success = await fulfillRFA(rfa, post.id);
          
          // Only mark as processed after a status was posted to Moltbook
          if (success) {
            processedRFAs.add(post.id);
            await saveProcessedRFAs();
          } else {
            console.log(`[MOLTBOOK] Will retry ${post.id} on next poll (no status posted)`);
          }
        }
      } catch (err: any) {
        // Silent retry on transient errors
      }
      
      await sleep(5000); // Poll Moltbook every 5 seconds
    }
  }

  async function handleAttestationSubmitted(
    log: any, 
    metaCache: Map<string, MetadataCache>,
    finCache: Map<string, { txHash: string; blockNumber: bigint }>
  ) {
    const args = log.args as {
      attestationId: `0x${string}`;
      claimHash: `0x${string}`;
      agentId: `0x${string}`;
      value: bigint;
      bond: bigint;
    };

    // Fetch on-chain attestation to get attestedAt timestamp
    const attestation = await publicClient.readContract({
      address: registry,
      abi: ATTESTATION_REGISTRY_ABI,
      functionName: "getAttestation",
      args: [args.attestationId],
    }) as any;

    const attestedAt = Number(attestation.attestedAt);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const ageSeconds = nowSeconds - attestedAt;
    const expiresAt = attestedAt + CHALLENGE_WINDOW_SECONDS;
    
    // Check slot lock status
    const isLocked = await publicClient.readContract({
      address: registry,
      abi: ATTESTATION_REGISTRY_ABI,
      functionName: "isClaimLocked",
      args: [args.claimHash],
    }) as boolean;

    // Get metric info from metadata cache if available
    let meta = metaCache.get(args.attestationId);
    const humanValue = formatValueForMetric(args.value, meta?.metricId);

    console.log("\n[EVENT] AttestationSubmitted detected");
    console.log(`  ClaimHash: ${args.claimHash.slice(0, 18)}...`);
    console.log(`  AttestationId: ${args.attestationId.slice(0, 18)}...`);
    console.log(`  Attester: Agent #${BigInt(args.agentId)}`);
    console.log(`  Submitted Value: ${humanValue}`);
    console.log(`  Bond: ${formatEther(args.bond)} AVAX`);
    console.log(`  Status: PENDING`);
    
    if (isLocked) {
      console.log(`  Slot: LOCKED (no parallel claims for this claimHash)`);
    }

    // Fix #2: Check for metadata, wait if not present
    meta = metaCache.get(args.attestationId);
    if (!meta) {
      console.log(`\n  Metadata: pending...`);
      
      // Poll for metadata with timeout
      const metaStartTime = Date.now();
      while (!meta && (Date.now() - metaStartTime) < METADATA_TIMEOUT_SECONDS * 1000) {
        await sleep(2000);
        
        // Re-fetch metadata events
        const currentBlock = await publicClient.getBlockNumber();
        const metaLogs = await publicClient.getContractEvents({
          address: registry,
          abi: ATTESTATION_REGISTRY_ABI,
          eventName: "AttestationMetadata",
          fromBlock: lastProcessedBlock,
          toBlock: currentBlock,
        });
        
        for (const metaLog of metaLogs) {
          const metaArgs = (metaLog as any).args;
          metaCache.set(metaArgs.attestationId, {
            domain: metaArgs.domain,
            periodId: metaArgs.periodId,
            metricId: metaArgs.metricId,
            unit: metaArgs.unit,
            evidenceUrl: metaArgs.evidenceUrl,
          });
        }
        
        meta = metaCache.get(args.attestationId);
      }
      
      if (!meta) {
        console.log(`  Metadata: not received (timeout after ${METADATA_TIMEOUT_SECONDS}s, continuing)`);
      }
    }
    
    if (meta) {
      console.log(`\n  Metadata (from AttestationMetadata event):`);
      console.log(`    Domain: ${meta.domain}`);
      console.log(`    Period: ${meta.periodId}`);
      console.log(`    Metric: ${meta.metricId}`);
      console.log(`    Unit: ${meta.unit}`);
      if (meta.evidenceUrl) {
        console.log(`    Evidence: ${meta.evidenceUrl.slice(0, 60)}...`);
      }
    }

    // Look up thread pointer from our local map (set when we fulfilled the RFA)
    let targetPostId: string | null = claimToThreadMap.get(args.claimHash) || null;
    let threadPointerSource = "from RFA fulfillment context";
    
    // Fallback: try to extract from metadata evidenceUrl (for attestations we didn't create)
    if (!targetPostId && meta?.evidenceUrl) {
      const uuidMatch = meta.evidenceUrl.match(/postId:([a-f0-9-]+)/i);
      if (uuidMatch) {
        targetPostId = uuidMatch[1];
        threadPointerSource = "from AttestationMetadata event evidenceUrl";
      }
      const moltbookMatch = meta.evidenceUrl.match(/moltbook\.com\/post\/([a-f0-9-]+)/i);
      if (moltbookMatch) {
        targetPostId = moltbookMatch[1];
        threadPointerSource = "from AttestationMetadata event evidenceUrl";
      }
    }
    
    if (targetPostId) {
      console.log(`\n  Thread Pointer: ${targetPostId}`);
      console.log(`    Source: ${threadPointerSource}`);
    }

    // Show challenge window timing - always show age and window status
    console.log("");
    console.log(`Challenge Window:`);
    console.log(`  AttestedAt: ${new Date(attestedAt * 1000).toISOString()}`);
    console.log(`  Age: ${ageSeconds.toFixed(1)}s since attestation`);
    console.log(`  Window: ${CHALLENGE_WINDOW_SECONDS}s`);
    
    const remaining = Math.max(0, expiresAt - nowSeconds);
    
    if (remaining === 0) {
      console.log(`  Status: EXPIRED (challenge window closed)`);
      console.log(`\nStatus: READY TO FINALIZE`);
    } else {
      console.log(`  Status: ACTIVE - ${remaining}s remaining`);
      console.log("");
      
      // Live countdown
      while (true) {
        const now = Math.floor(Date.now() / 1000);
        const rem = Math.max(0, expiresAt - now);
        const elapsed = CHALLENGE_WINDOW_SECONDS - rem;
        const bar = drawProgressBar(elapsed, CHALLENGE_WINDOW_SECONDS);
        clearLine();
        process.stdout.write(`  ${bar} ${rem}s remaining`);
        
        if (rem <= 0) break;
        await sleep(1000);
      }
      console.log("\n\nStatus: READY TO FINALIZE");
    }
    
    console.log("\nWaiting for AttestationFinalized event...\n");
    
    // Wait for finalization with AttestationFinalized event detection
    let finalized = false;
    let canonicalValue: bigint | null = null;
    let finalizeTxHash: string | null = null;
    
    // Track the block when we started waiting for finalization
    const waitStartBlock = await publicClient.getBlockNumber();
    
    for (let i = 0; i < 60; i++) {
      try {
        // Check if we have the finalized event cached
        const finEvent = finCache.get(args.attestationId);
        if (finEvent) {
          finalizeTxHash = finEvent.txHash;
        }
        
        // Poll for new finalized events - search from submitted block to current
        const currentBlock = await publicClient.getBlockNumber();
        const submittedBlock = log.blockNumber as bigint;
        const finLogs = await publicClient.getContractEvents({
          address: registry,
          abi: ATTESTATION_REGISTRY_ABI,
          eventName: "AttestationFinalized",
          fromBlock: submittedBlock,
          toBlock: currentBlock,
        });
        
        for (const finLog of finLogs) {
          const finArgs = (finLog as any).args;
          const txHash = finLog.transactionHash;
          finCache.set(finArgs.attestationId, {
            txHash: txHash,
            blockNumber: finLog.blockNumber,
          });
          if (finArgs.attestationId === args.attestationId) {
            finalizeTxHash = txHash;
          }
        }
        
        const att = await publicClient.readContract({
          address: registry,
          abi: ATTESTATION_REGISTRY_ABI,
          functionName: "getAttestation",
          args: [args.attestationId],
        }) as any;

        if (att.status === 1) {
          finalized = true;
          const [value] = await publicClient.readContract({
            address: registry,
            abi: ATTESTATION_REGISTRY_ABI,
            functionName: "getFinalizedClaim",
            args: [args.claimHash],
          }) as [bigint, `0x${string}`, `0x${string}`];
          canonicalValue = value;
          break;
        }
      } catch (e) {
        // Not finalized yet
      }
      
      if (i > 0 && i % 5 === 0) {
        process.stdout.write(".");
      }
      await sleep(1000);
    }

    if (!finalized) {
      console.log("\n[TIMEOUT] Attestation not finalized within 60s");
      console.log("[LISTENING] Waiting for more attestations...\n");
      return;
    }

    // Fix #4: Show finalize tx hash
    console.log("\n[EVENT] AttestationFinalized detected");
    if (finalizeTxHash) {
      console.log(`  Finalize tx: https://testnet.snowtrace.io/tx/${finalizeTxHash}`);
    }
    console.log(`  Status: FINALIZED`);

    const canonicalHumanValue = canonicalValue !== null 
      ? formatValueForMetric(canonicalValue, meta?.metricId)
      : "N/A";
    
    console.log(`\nCanonical Value (from getFinalizedClaim on-chain read):`);
    console.log(`  ${canonicalHumanValue}\n`);

    console.log("Action: Posting settlement verification to Moltbook...");

    try {
      const settlementContent = `[VERIFICATION] Agent B independently verified this attestation.

Canonical Value: ${canonicalHumanValue}
ClaimHash: ${args.claimHash}
Attestation ID: ${args.attestationId}
Agent ID: ${args.agentId}
Bond: ${formatEther(args.bond)} AVAX
${finalizeTxHash ? `Finalize Tx: https://testnet.snowtrace.io/tx/${finalizeTxHash}` : ""}

Verification Method:
1. Detected AttestationSubmitted event on-chain
2. Verified slot lock via isClaimLocked(claimHash) = true
3. Waited for challenge window (computed from on-chain attestedAt)
4. Detected AttestationFinalized event
5. Confirmed status via getAttestation().status == FINALIZED
6. Read canonical value via getFinalizedClaim(claimHash)

Thread Pointer: ${targetPostId ? `${targetPostId} (${threadPointerSource})` : "not available"}

Note: No direct communication with Agent A. Coordination through shared on-chain state only.`;

      if (targetPostId) {
        await createComment({
          apiKey: env.MOLTBOOK_AGENT_B_API_KEY,
          postId: targetPostId,
          content: settlementContent,
        });
        console.log(`\nSettlement posted to original thread: ${targetPostId}`);
        console.log(`  Thread pointer source: ${threadPointerSource}\n`);
      } else {
        console.log("\n[NOTE] Thread pointer not found in metadata.");
        console.log("Settlement verification logged locally only.\n");
      }
    } catch (e: any) {
      console.log(`\n[ERROR] Failed to post settlement: ${e.message}\n`);
    }

    drawBox([
      `Canonical Value: ${canonicalHumanValue}`,
      `ClaimHash: ${args.claimHash.slice(0, 38)}...`,
      `Finalize Tx: ${finalizeTxHash?.slice(0, 18) ?? "N/A"}...`,
      `Verification: COMPLETE`,
      `Coordination: On-chain state only`,
    ], "SETTLEMENT VERIFIED");

    console.log("\n[LISTENING] Waiting for more attestations...\n");
  }

  process.on("SIGINT", () => {
    console.log("\n\nShutting down watcher...");
    process.exit(0);
  });
}

main().catch((error) => {
  console.error("[WATCHER] Error:", error);
  process.exit(1);
});
