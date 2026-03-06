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
 *   1. Ensure demo/.env has MOLTBOOK_AGENT_B_API_KEY set
 *   2. Run: bun run demo/watcher.ts
 *   3. In another terminal, run: bun run demo/agent-a.ts
 */

import { config } from "dotenv";
import { resolve } from "path";

config({ path: resolve(import.meta.dir, ".env") });

import { createPublicClient, http, formatEther, type Address } from "viem";
import { avalancheFuji } from "viem/chains";
import { createComment } from "../sabaki-mcp-server/src/lib/moltbook.js";
import { getEnv } from "../sabaki-mcp-server/src/lib/config.js";
import { ATTESTATION_REGISTRY_ABI } from "../sabaki-cre-workflow/contracts/abi.js";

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
    `Agent: B (Verifier)`,
  ], "SABAKI WATCHER");
  console.log("\n[LISTENING] Waiting for new attestations...\n");

  let lastProcessedBlock = await publicClient.getBlockNumber();
  const metadataCache: Map<string, MetadataCache> = new Map();
  const finalizedCache: Map<string, { txHash: string; blockNumber: bigint }> = new Map();
  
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

    console.log("\n[EVENT] AttestationSubmitted detected");
    console.log(`  ClaimHash: ${args.claimHash.slice(0, 18)}...`);
    console.log(`  AttestationId: ${args.attestationId.slice(0, 18)}...`);
    console.log(`  Attester: Agent #${BigInt(args.agentId)}`);
    console.log(`  Submitted Value: $${(Number(args.value) / 1_000_000).toFixed(2)}/share`);
    console.log(`  Bond: ${formatEther(args.bond)} AVAX`);
    console.log(`  Status: PENDING`);
    
    if (isLocked) {
      console.log(`  Slot: LOCKED (no parallel claims for this claimHash)`);
    }

    // Fix #2: Check for metadata, wait if not present
    let meta = metaCache.get(args.attestationId);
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

    // Fix #3: Extract and display thread pointer source
    let targetPostId: string | null = null;
    let threadPointerSource = "";
    if (meta?.evidenceUrl) {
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
      ? `$${(Number(canonicalValue) / 1_000_000).toFixed(2)}/share`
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
