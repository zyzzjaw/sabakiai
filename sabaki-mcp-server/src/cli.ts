#!/usr/bin/env bun
/**
 * Sabaki CLI - Fact Request Market
 *
 * Usage:
 *   sabaki fetch <namespace> [--request-if-missing] [--evidence-url <url>] [--verify] [--json]
 *   sabaki get --namespace <namespace> [--verify] [--json]
 *   sabaki get --claim-hash <hash> [--verify] [--json]
 *   sabaki register --uri <metadata-url>
 *   sabaki deposit-bond --agent-id <bytes32> --amount <avax>
 */

import { config } from "dotenv";
import { resolve } from "path";

config({ path: resolve(process.cwd(), "demo", ".env") });
config({ path: resolve(process.cwd(), ".env") });

import {
  createPublicClient,
  http,
  type Address,
  type Hex,
} from "viem";
import { avalancheFuji } from "viem/chains";
import { ATTESTATION_REGISTRY_ABI } from "../../sabaki-cre-workflow/contracts/abi.js";
import { computeClaimHash, computeSourceIdHash, hashString } from "./lib/hashes.js";
import { createPost, createSubmolt } from "./lib/moltbook.js";
import { registerAgent, depositBond } from "./lib/contracts.js";

const RPC_URL = process.env.FUJI_RPC_URL || "https://avalanche-fuji-c-chain-rpc.publicnode.com";
const REGISTRY_ADDRESS = (process.env.SABAKI_REGISTRY_ADDRESS ||
  "0x00dd2E0a867BA1502e80044A395A4e2a175EC581") as Address;
const CHALLENGE_WINDOW_SEC = 10;

const publicClient = createPublicClient({
  chain: avalancheFuji,
  transport: http(RPC_URL),
});

interface AttestationData {
  namespace: string;
  claimHash: string;
  attestationId: string;
  status: "PENDING" | "FINALIZED" | "SLASHED";
  value: string;
  humanValue: string;
  agentId: string;
  bond?: string;
  attestedAt?: string;
  evidenceUrl?: string;
  txHash?: string;
  finalizeTxHash?: string;
  registry: string;
  chain: string;
  countdown?: number;
}

interface PendingResult {
  status: "PENDING";
  namespace: string;
  claimHash: string;
  attestationId: string;
  countdown: number;
  message: string;
}

interface NotFoundResult {
  status: "NOT_FOUND";
  namespace: string;
  claimHash: string;
  message: string;
}

interface RequestedResult {
  status: "REQUESTED";
  namespace: string;
  claimHash: string;
  moltbookPostId: string;
  message: string;
}

type FetchResult = AttestationData | PendingResult | NotFoundResult | RequestedResult;

function formatValue(rawValue: bigint, unit?: string, metricId?: string): string {
  const num = Number(rawValue) / 1_000_000;
  if (unit?.toLowerCase().includes("million") || metricId?.toLowerCase().includes("revenue")) {
    if (num >= 1000) return `$${(num / 1000).toFixed(1)}B`;
    return `$${num.toFixed(1)}M`;
  }
  return `$${num.toFixed(2)}`;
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

function toYaml(data: FetchResult): string {
  if ("humanValue" in data) {
    const lines = [
      `# Sabaki Fact Bundle`,
      `# Chain: ${data.chain}`,
      `# Exported: ${new Date().toISOString()}`,
      ``,
      `namespace: "${data.namespace}"`,
      `claimHash: "${data.claimHash}"`,
      `attestationId: "${data.attestationId}"`,
      `status: ${data.status}`,
      `value: "${data.value}"`,
      `humanValue: "${data.humanValue}"`,
      `agentId: "${data.agentId}"`,
    ];
    if (data.bond) lines.push(`bond: "${data.bond}"`);
    if (data.attestedAt) lines.push(`attestedAt: "${data.attestedAt}"`);
    if (data.evidenceUrl) lines.push(`evidenceUrl: "${data.evidenceUrl}"`);
    if (data.txHash) lines.push(`txHash: "${data.txHash}"`);
    if (data.finalizeTxHash) lines.push(`finalizeTxHash: "${data.finalizeTxHash}"`);
    lines.push(`registry: "${data.registry}"`);
    const explorerBase = data.chain === "avalanche-fuji" ? "https://testnet.snowtrace.io" : "https://snowtrace.io";
    lines.push(`snowtrace: "${explorerBase}/address/${data.registry}"`);
    return lines.join("\n");
  }

  const lines = [`status: ${data.status}`, `namespace: "${data.namespace}"`, `claimHash: "${data.claimHash}"`];
  if ("attestationId" in data) lines.push(`attestationId: "${data.attestationId}"`);
  if ("countdown" in data) lines.push(`countdown: ${data.countdown}`);
  if ("moltbookPostId" in data) lines.push(`moltbookPostId: "${data.moltbookPostId}"`);
  lines.push(`message: "${data.message}"`);
  return lines.join("\n");
}

async function checkClaimStatus(
  claimHash: Hex,
  namespace: string
): Promise<{ status: "finalized" | "pending" | "not_found"; data?: AttestationData; pendingData?: { attestationId: Hex; countdown: number } }> {
  // First, try to get finalized claim directly (most efficient)
  try {
    // Contract returns: (value, attestationId, agentId)
    const [value, attestationId, agentId] = await publicClient.readContract({
      address: REGISTRY_ADDRESS,
      abi: ATTESTATION_REGISTRY_ABI,
      functionName: "getFinalizedClaim",
      args: [claimHash],
    }) as [bigint, Hex, Hex];
    
    // If value is non-zero, it's finalized
    if (value !== 0n) {
      const parsed = parseNamespace(namespace);
      const humanValue = formatValueForMetric(value, parsed?.metric);
      
      // Fetch full attestation data for bond and attestedAt
      let bond: string | undefined;
      let attestedAt: string | undefined;
      try {
        const attestation = await publicClient.readContract({
          address: REGISTRY_ADDRESS,
          abi: ATTESTATION_REGISTRY_ABI,
          functionName: "getAttestation",
          args: [attestationId],
        }) as { bond: bigint; attestedAt: bigint };
        
        if (attestation.bond > 0n) {
          bond = `${(Number(attestation.bond) / 1e18).toFixed(4)} AVAX`;
        }
        if (attestation.attestedAt > 0n) {
          attestedAt = new Date(Number(attestation.attestedAt) * 1000).toISOString();
        }
      } catch {
        // Could not fetch full attestation - omit these fields
      }
      
      const data: AttestationData = {
        status: "FINALIZED",
        namespace,
        claimHash,
        attestationId,
        agentId,
        value: value.toString(),
        humanValue,
        registry: REGISTRY_ADDRESS,
        chain: "avalanche-fuji",
      };
      
      // Only include if we have real values
      if (bond) data.bond = bond;
      if (attestedAt) data.attestedAt = attestedAt;
      
      return { status: "finalized", data };
    }
  } catch {
    // getFinalizedClaim reverts if not finalized - continue to event-based check
  }
  
  // Fall back to event-based check for pending attestations
  const currentBlock = await publicClient.getBlockNumber();
  const fromBlock = currentBlock > 500n ? currentBlock - 500n : 0n;

  const submittedEvents = await publicClient.getContractEvents({
    address: REGISTRY_ADDRESS,
    abi: ATTESTATION_REGISTRY_ABI,
    eventName: "AttestationSubmitted",
    fromBlock,
    toBlock: "latest",
  });

  const matchingSubmission = submittedEvents.find(
    (e) => (e.args as { claimHash?: Hex }).claimHash === claimHash
  );

  if (!matchingSubmission) {
    return { status: "not_found" };
  }

  const attestationId = (matchingSubmission.args as { attestationId: Hex }).attestationId;

  const attestation = (await publicClient.readContract({
    address: REGISTRY_ADDRESS,
    abi: ATTESTATION_REGISTRY_ABI,
    functionName: "getAttestation",
    args: [attestationId],
  })) as {
    claimHash: Hex;
    sourceIdHash: Hex;
    reportHash: Hex;
    agentId: Hex;
    value: bigint;
    attestedAt: bigint;
    status: number;
    bond: bigint;
  };

  const statusMap = ["PENDING", "FINALIZED", "SLASHED"] as const;
  const status = statusMap[attestation.status] || "PENDING";

  if (status === "FINALIZED") {
    const recentFromBlock = currentBlock > 40000n ? currentBlock - 40000n : 0n;
    
    const metadataEvents = await publicClient.getContractEvents({
      address: REGISTRY_ADDRESS,
      abi: ATTESTATION_REGISTRY_ABI,
      eventName: "AttestationMetadata",
      fromBlock: recentFromBlock,
      toBlock: "latest",
      args: { attestationId },
    });

    let evidenceUrl: string | undefined;
    let unit: string | undefined;
    let metricId: string | undefined;

    if (metadataEvents.length > 0) {
      const meta = metadataEvents[0].args as {
        domain?: string;
        periodId?: string;
        metricId?: string;
        unit?: string;
        evidenceUrl?: string;
      };
      evidenceUrl = meta.evidenceUrl;
      unit = meta.unit;
      metricId = meta.metricId;
    }

    const finalizedEvents = await publicClient.getContractEvents({
      address: REGISTRY_ADDRESS,
      abi: ATTESTATION_REGISTRY_ABI,
      eventName: "AttestationFinalized",
      fromBlock: recentFromBlock,
      toBlock: "latest",
      args: { attestationId },
    });

    return {
      status: "finalized",
      data: {
        namespace,
        claimHash,
        attestationId,
        status: "FINALIZED",
        value: attestation.value.toString(),
        humanValue: formatValue(attestation.value, unit, metricId),
        agentId: attestation.agentId,
        bond: `${Number(attestation.bond) / 1e18} AVAX`,
        attestedAt: new Date(Number(attestation.attestedAt) * 1000).toISOString(),
        evidenceUrl,
        txHash: matchingSubmission.transactionHash,
        finalizeTxHash: finalizedEvents[0]?.transactionHash,
        registry: REGISTRY_ADDRESS,
        chain: "avalanche-fuji",
      },
    };
  }

  const now = Math.floor(Date.now() / 1000);
  const attestedAt = Number(attestation.attestedAt);
  const countdown = Math.max(0, CHALLENGE_WINDOW_SEC - (now - attestedAt));

  return {
    status: "pending",
    pendingData: { attestationId, countdown },
  };
}

async function findAllMetricsForPeriod(
  targetDomain: string,
  targetPeriod: string
): Promise<AttestationData[]> {
  const currentBlock = await publicClient.getBlockNumber();
  const fromBlock = currentBlock > 2000n ? currentBlock - 2000n : 0n;

  const metadataEvents = await publicClient.getContractEvents({
    address: REGISTRY_ADDRESS,
    abi: ATTESTATION_REGISTRY_ABI,
    eventName: "AttestationMetadata",
    fromBlock,
    toBlock: "latest",
  });

  const matchingAttestations: AttestationData[] = [];

  for (const event of metadataEvents) {
    const args = event.args as {
      attestationId: Hex;
      domain?: string;
      periodId?: string;
      metricId?: string;
      unit?: string;
      evidenceUrl?: string;
    };

    if (args.domain !== targetDomain || args.periodId !== targetPeriod) {
      continue;
    }

    const attestationId = args.attestationId;

    try {
      const attestation = (await publicClient.readContract({
        address: REGISTRY_ADDRESS,
        abi: ATTESTATION_REGISTRY_ABI,
        functionName: "getAttestation",
        args: [attestationId],
      })) as {
        claimHash: Hex;
        agentId: Hex;
        value: bigint;
        attestedAt: bigint;
        status: number;
        bond: bigint;
      };

      const statusMap = ["PENDING", "FINALIZED", "SLASHED"] as const;
      const status = statusMap[attestation.status] || "PENDING";

      if (status !== "FINALIZED") continue;

      const namespace = `${args.domain}/${args.periodId}/${args.metricId}`;

      matchingAttestations.push({
        namespace,
        claimHash: attestation.claimHash,
        attestationId,
        status: "FINALIZED",
        value: attestation.value.toString(),
        humanValue: formatValue(attestation.value, args.unit, args.metricId),
        agentId: attestation.agentId,
        bond: `${Number(attestation.bond) / 1e18} AVAX`,
        attestedAt: new Date(Number(attestation.attestedAt) * 1000).toISOString(),
        evidenceUrl: args.evidenceUrl,
        txHash: event.transactionHash,
        registry: REGISTRY_ADDRESS,
        chain: "avalanche-fuji",
      });
    } catch {
      continue;
    }
  }

  return matchingAttestations;
}

async function findAllFactsForTicker(ticker: string): Promise<AttestationData[]> {
  const currentBlock = await publicClient.getBlockNumber();
  const fromBlock = currentBlock > 40000n ? currentBlock - 40000n : 0n;

  const metadataEvents = await publicClient.getContractEvents({
    address: REGISTRY_ADDRESS,
    abi: ATTESTATION_REGISTRY_ABI,
    eventName: "AttestationMetadata",
    fromBlock,
    toBlock: "latest",
  });

  const matchingAttestations: AttestationData[] = [];
  const tickerUpper = ticker.toUpperCase();

  for (const event of metadataEvents) {
    const args = event.args as {
      attestationId: Hex;
      domain?: string;
      periodId?: string;
      metricId?: string;
      unit?: string;
      evidenceUrl?: string;
    };

    // Check if periodId contains the ticker (e.g., "equity:AAPL" in periodId or evidenceUrl)
    const periodContainsTicker = args.periodId?.toUpperCase().includes(tickerUpper);
    const evidenceContainsTicker = args.evidenceUrl?.toUpperCase().includes(tickerUpper);
    
    if (!periodContainsTicker && !evidenceContainsTicker) {
      continue;
    }

    const attestationId = args.attestationId;

    try {
      const attestation = (await publicClient.readContract({
        address: REGISTRY_ADDRESS,
        abi: ATTESTATION_REGISTRY_ABI,
        functionName: "getAttestation",
        args: [attestationId],
      })) as {
        claimHash: Hex;
        agentId: Hex;
        value: bigint;
        attestedAt: bigint;
        status: number;
        bond: bigint;
      };

      const statusMap = ["PENDING", "FINALIZED", "SLASHED"] as const;
      const status = statusMap[attestation.status] || "PENDING";

      if (status !== "FINALIZED") continue;

      const namespace = `${args.domain}/${args.periodId}/${args.metricId}`;

      matchingAttestations.push({
        namespace,
        claimHash: attestation.claimHash,
        attestationId,
        status: "FINALIZED",
        value: attestation.value.toString(),
        humanValue: formatValue(attestation.value, args.unit, args.metricId),
        agentId: attestation.agentId,
        bond: `${Number(attestation.bond) / 1e18} AVAX`,
        attestedAt: new Date(Number(attestation.attestedAt) * 1000).toISOString(),
        evidenceUrl: args.evidenceUrl,
        txHash: event.transactionHash,
        registry: REGISTRY_ADDRESS,
        chain: "avalanche-fuji",
      });
    } catch {
      continue;
    }
  }

  return matchingAttestations;
}

async function postRFA(
  namespace: string,
  claimHash: string,
  evidenceUrl?: string
): Promise<string> {
  const apiKey = process.env.MOLTBOOK_AGENT_A_API_KEY;
  if (!apiKey) {
    throw new Error("MOLTBOOK_AGENT_A_API_KEY required for --request-if-missing");
  }

  await createSubmolt({
    apiKey,
    name: "sabaki-demo",
    displayName: "Sabaki Demo",
    description: "Public agent-to-agent settlement demo",
    allowCrypto: true,
  });

  // Parse namespace to include explicit fields for watcher compatibility
  const parts = namespace.split("/");
  let domain = "", periodId = "", metricId = "";
  
  if (parts.length === 4) {
    // domain/subject/periodId/metric
    domain = parts[0];
    periodId = parts[2];
    metricId = parts[3];
  } else if (parts.length === 3) {
    // domain/periodId/metric
    domain = parts[0];
    periodId = parts[1];
    metricId = parts[2];
  }

  const content = [
    `namespace=${namespace}`,
    `domain=${domain}`,
    `periodId=${periodId}`,
    `metricId=${metricId}`,
    `claimHash=${claimHash}`,
    `registry=${REGISTRY_ADDRESS}`,
    `chain=avalanche-fuji`,
    evidenceUrl ? `evidenceUrl=${evidenceUrl}` : "",
    `requester=cli`,
    `replyMode=thread`,
  ]
    .filter(Boolean)
    .join("\n");

  const resp = await createPost({
    apiKey,
    submoltName: "sabaki-demo",
    title: `[RFA] ${namespace}`,
    content,
  });

  const postId = resp.body.post?.id;
  if (!postId) {
    throw new Error(`Failed to create RFA post: ${JSON.stringify(resp.body)}`);
  }

  return postId;
}

interface ParsedNamespace {
  domain: string;
  subject: string | null;
  period: string;
  metric: string | null;
  isWildcard: boolean;
}

function parseNamespace(ns: string): ParsedNamespace | null {
  const parts = ns.split("/").map((p) => p.trim());
  
  // Canonical format: domain/subject/period/metric (4 parts)
  // e.g., earnings/equity:AAPL/CY2025Q1/non-gaap:EPS
  if (parts.length === 4) {
    return { 
      domain: parts[0],
      subject: parts[1],
      period: parts[2], 
      metric: parts[3], 
      isWildcard: false 
    };
  }
  
  // Legacy 3-part: domain/periodId/metric (subject inferred or null)
  if (parts.length === 3) {
    return { 
      domain: parts[0],
      subject: null,
      period: parts[1], 
      metric: parts[2], 
      isWildcard: false 
    };
  }
  
  // 2-part: domain/periodId (wildcard for all metrics)
  if (parts.length === 2) {
    return { 
      domain: parts[0],
      subject: null,
      period: parts[1], 
      metric: null, 
      isWildcard: true 
    };
  }
  
  return null;
}

function printUsage() {
  console.log(`
Sabaki CLI - Fact Request Market

Usage:
  sabaki fetch <namespace> [options]
  sabaki fetch --ticker <TICKER> [options]
  sabaki get --claim-hash <hash> [options]
  sabaki register --uri <metadata-url>
  sabaki deposit-bond --agent-id <bytes32> --amount <avax>

Commands:
  fetch         Fetch a fact by namespace or ticker. Returns finalized, pending, or not-found status.
  get           Fetch by claim hash directly
  register      Register a new ERC-8004 agent identity. Returns tokenId (convert to bytes32 for AGENT_ID).
  deposit-bond  Deposit AVAX bond for an agent (required for attestations).

Options:
  --request-if-missing    If no claim exists, post RFA to Moltbook and wait for fulfillment
  --evidence-url <url>    Evidence URL for RFA (used with --request-if-missing)
  --ticker <TICKER>       Search for all facts by ticker symbol (e.g., AAPL)
  --verify                Recompute and verify all hashes for finalized claims
  --json                  Output as JSON instead of YAML
  --uri <url>             Metadata URI for agent registration
  --agent-id <bytes32>    Agent ID for bond deposit (hex, 32 bytes)
  --amount <avax>         Bond amount in AVAX (e.g., "0.1")
  --help, -h              Show this help

Canonical Namespace Format:
  domain/subject/period/metric

  Examples:
    earnings/equity:AAPL/CY2025Q1/non-gaap:EPS
    governance/entity:TRUMP/2024-11/election-outcome
    price/crypto:BTC/2025-03-07/spot-close

Examples:
  # Register a new agent (returns tokenId)
  sabaki register --uri "https://example.com/agent-metadata.json"
  # Convert tokenId to bytes32:  0x + tokenId.toString(16).padStart(64, '0')
  # Set AGENT_ID in demo/.env and config.staging.json

  # Deposit bond for agent
  sabaki deposit-bond --agent-id 0x000...01 --amount 0.1

  # Fetch specific fact (canonical format)
  sabaki fetch earnings/equity:AAPL/CY2025Q1/non-gaap:EPS --json

  # Request if missing (posts RFA, waits for fulfillment)
  sabaki fetch earnings/equity:AAPL/CY2025Q1/non-gaap:EPS --request-if-missing

  # Fetch all facts for a ticker
  sabaki fetch --ticker AAPL --json

  # Fetch all metrics for a period (wildcard)
  sabaki fetch earnings/CY2025Q1-demo-1772853894642

  # Fetch by claim hash directly
  sabaki get --claim-hash 0x1234... --json

Note: The periodId must match exactly what was used during attestation.
Demo runs include a nonce in periodId (e.g., CY2025Q1-demo-1772853894642).
`);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    printUsage();
    process.exit(0);
  }

  const command = args[0];

  // Handle register command
  if (command === "register") {
    let uri: string | null = null;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--uri") {
        uri = args[i + 1];
        i++;
      }
    }
    if (!uri) {
      console.error("Missing --uri for register command");
      console.error("Usage: sabaki register --uri <metadata-url>");
      process.exit(1);
    }
    console.log(`Registering agent with URI: ${uri}`);
    const result = await registerAgent(uri);
    if (result.dryRun) {
      console.log("Dry run (no PRIVATE_KEY set):", JSON.stringify(result, null, 2));
    } else {
      console.log("Agent registered successfully!");
      console.log(`  txHash: ${result.txHash}`);
      console.log(`  blockNumber: ${result.blockNumber}`);
      console.log(`  tokenId: ${result.agentId}`);
      if (result.agentId) {
        const agentIdBytes32 = "0x" + BigInt(result.agentId).toString(16).padStart(64, "0");
        console.log(`  agentId (bytes32): ${agentIdBytes32}`);
        console.log("");
        console.log("To use this agent for attestations:");
        console.log(`  1. Set AGENT_ID=${agentIdBytes32} in demo/.env`);
        console.log(`  2. Set agentId to "${agentIdBytes32}" in sabaki-cre/sabaki-attest/config.staging.json`);
        console.log(`  3. Deposit bond: sabaki deposit-bond --agent-id ${agentIdBytes32} --amount 0.1`);
      }
    }
    return;
  }

  // Handle deposit-bond command
  if (command === "deposit-bond") {
    let agentId: string | null = null;
    let amount: string | null = null;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--agent-id") {
        agentId = args[i + 1];
        i++;
      } else if (args[i] === "--amount") {
        amount = args[i + 1];
        i++;
      }
    }
    if (!agentId || !amount) {
      console.error("Missing --agent-id or --amount for deposit-bond command");
      console.error("Usage: sabaki deposit-bond --agent-id <bytes32> --amount <avax>");
      process.exit(1);
    }
    if (!/^0x[0-9a-fA-F]{64}$/.test(agentId)) {
      console.error("Invalid agent-id format. Expected 0x followed by 64 hex characters (bytes32).");
      process.exit(1);
    }
    console.log(`Depositing ${amount} AVAX bond for agent ${agentId.slice(0, 10)}...`);
    const result = await depositBond(agentId as Hex, amount);
    if (result.dryRun) {
      console.log("Dry run (no PRIVATE_KEY set):", JSON.stringify(result, null, 2));
    } else {
      const balanceAvax = Number(result.bondBalanceWei) / 1e18;
      console.log("Bond deposited successfully!");
      console.log(`  txHash: ${result.txHash}`);
      console.log(`  blockNumber: ${result.blockNumber}`);
      console.log(`  bondBalance: ${balanceAvax.toFixed(4)} AVAX`);
    }
    return;
  }

  if (command !== "fetch" && command !== "get") {
    console.error(`Unknown command: ${command}`);
    printUsage();
    process.exit(1);
  }

  let namespace: string | null = null;
  let claimHashArg: string | null = null;
  let tickerArg: string | null = null;
  let outputJson = false;
  let requestIfMissing = false;
  let evidenceUrl: string | null = null;
  let verifyHashes = false;

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];

    if (arg === "--namespace" || arg === "-n") {
      namespace = next;
      i++;
    } else if (arg === "--claim-hash" || arg === "-c") {
      claimHashArg = next;
      i++;
    } else if (arg === "--ticker" || arg === "-t") {
      tickerArg = next?.toUpperCase();
      i++;
    } else if (arg === "--json") {
      outputJson = true;
    } else if (arg === "--request-if-missing") {
      requestIfMissing = true;
    } else if (arg === "--evidence-url") {
      evidenceUrl = next;
      i++;
    } else if (arg === "--verify") {
      verifyHashes = true;
    } else if (!arg.startsWith("-") && !namespace) {
      namespace = arg;
    }
  }

  let claimHash: Hex | null = null;
  let nsString: string;
  let domain: string | null = null;
  let period: string | null = null;
  let metric: string | null = null;
  let isWildcard = false;
  let isTickerSearch = false;

  if (tickerArg) {
    // Ticker search mode - find all facts for a ticker
    isTickerSearch = true;
    nsString = `ticker:${tickerArg}`;
  } else if (claimHashArg) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(claimHashArg)) {
      console.error("Invalid claim hash format. Expected 0x followed by 64 hex characters.");
      process.exit(1);
    }
    claimHash = claimHashArg as Hex;
    nsString = `(from claimHash ${claimHashArg.slice(0, 10)}...)`;
  } else if (namespace) {
    const parsed = parseNamespace(namespace);
    if (!parsed) {
      console.error("Invalid namespace format.");
      console.error("Examples:");
      console.error("  earnings/CY2025Q1-demo-123456/non-gaap:EPS     (specific metric)");
      console.error("  earnings/equity:AAPL/CY2025Q1-demo-123456/non-gaap:EPS  (with subject)");
      console.error("  earnings/CY2025Q1-demo-123456                  (wildcard: all metrics)");
      process.exit(1);
    }
    domain = parsed.domain;
    period = parsed.period;
    metric = parsed.metric;
    isWildcard = parsed.isWildcard;
    nsString = namespace;
    if (!isWildcard && metric) {
      claimHash = computeClaimHash(domain, period, metric);
    }
  } else {
    console.error("Must provide a namespace, --ticker, or --claim-hash");
    printUsage();
    process.exit(1);
  }

  console.error(`Querying: ${nsString}`);
  if (claimHash) {
    console.error(`ClaimHash: ${claimHash}`);
  } else if (isTickerSearch) {
    console.error(`Mode: Ticker search (all facts for ${tickerArg})`);
  } else {
    console.error(`Mode: Wildcard (all metrics for ${domain}/${period})`);
  }
  console.error(`Registry: ${REGISTRY_ADDRESS}`);
  console.error("");

  // Ticker search mode
  if (isTickerSearch && tickerArg) {
    const facts = await findAllFactsForTicker(tickerArg);
    
    if (facts.length === 0) {
      const output: NotFoundResult = {
        status: "NOT_FOUND",
        namespace: nsString,
        claimHash: "N/A (ticker search)",
        message: `No finalized attestations found for ticker ${tickerArg}`,
      };
      if (outputJson) {
        console.log(JSON.stringify(output, null, 2));
      } else {
        console.log(toYaml(output));
      }
      return;
    }

    console.error(`Found ${facts.length} finalized attestation(s) for ${tickerArg}\n`);

    if (outputJson) {
      console.log(JSON.stringify({ ticker: tickerArg, facts }, null, 2));
    } else {
      console.log(`# Sabaki Fact Bundle for ${tickerArg}`);
      console.log(`# Total facts: ${facts.length}`);
      console.log(`# Exported: ${new Date().toISOString()}`);
      console.log("");
      console.log("facts:");
      for (const fact of facts) {
        console.log(`  - namespace: "${fact.namespace}"`);
        console.log(`    status: ${fact.status}`);
        console.log(`    value: "${fact.value}"`);
        console.log(`    humanValue: "${fact.humanValue}"`);
        console.log(`    claimHash: "${fact.claimHash}"`);
        console.log(`    attestationId: "${fact.attestationId}"`);
        console.log(`    agentId: "${fact.agentId}"`);
        console.log(`    bond: "${fact.bond}"`);
        console.log(`    attestedAt: "${fact.attestedAt}"`);
        if (fact.evidenceUrl) console.log(`    evidenceUrl: "${fact.evidenceUrl}"`);
        console.log("");
      }
    }
    return;
  }

  if (isWildcard && domain && period) {
    const allMetrics = await findAllMetricsForPeriod(domain, period);

    if (allMetrics.length === 0) {
      const output: NotFoundResult = {
        status: "NOT_FOUND",
        namespace: nsString,
        claimHash: "N/A (wildcard query)",
        message: `No finalized attestations found for ${domain}/${period}`,
      };
      if (outputJson) {
        console.log(JSON.stringify(output, null, 2));
      } else {
        console.log(toYaml(output));
      }
      return;
    }

    console.error(`Found ${allMetrics.length} finalized attestation(s) for ${domain}/${period}\n`);

    if (outputJson) {
      console.log(JSON.stringify({ facts: allMetrics }, null, 2));
    } else {
      console.log(`# Sabaki Fact Bundle (${allMetrics.length} metrics)`);
      console.log(`# Domain: ${domain}`);
      console.log(`# Period: ${period}`);
      console.log(`# Exported: ${new Date().toISOString()}`);
      console.log("");
      console.log("facts:");
      for (const fact of allMetrics) {
        console.log(`  - namespace: "${fact.namespace}"`);
        console.log(`    status: ${fact.status}`);
        console.log(`    value: "${fact.value}"`);
        console.log(`    humanValue: "${fact.humanValue}"`);
        console.log(`    claimHash: "${fact.claimHash}"`);
        console.log(`    attestationId: "${fact.attestationId}"`);
        console.log(`    agentId: "${fact.agentId}"`);
        console.log(`    bond: "${fact.bond}"`);
        console.log(`    attestedAt: "${fact.attestedAt}"`);
        if (fact.evidenceUrl) console.log(`    evidenceUrl: "${fact.evidenceUrl}"`);
        console.log("");
      }
    }
    return;
  }

  if (!claimHash) {
    console.error("Could not compute claimHash. Provide a complete namespace (domain/period/metric).");
    process.exit(1);
  }

  const result = await checkClaimStatus(claimHash, nsString);

  let output: FetchResult;

  if (result.status === "finalized" && result.data) {
    output = result.data;
    console.error("Status: FINALIZED - Canonical fact available.");
  } else if (result.status === "pending" && result.pendingData) {
    output = {
      status: "PENDING",
      namespace: nsString,
      claimHash,
      attestationId: result.pendingData.attestationId,
      countdown: result.pendingData.countdown,
      message: `Attestation pending. Challenge window: ${result.pendingData.countdown}s remaining.`,
    };
    console.error(`Status: PENDING - ${result.pendingData.countdown}s until finalization.`);
  } else {
    if (requestIfMissing) {
      // First, check if there's already an existing RFA for this namespace
      const { listSubmoltPosts, getPost } = await import("./lib/moltbook.js");
      const moltbookApiKey = process.env.MOLTBOOK_AGENT_A_API_KEY;
      let existingPostId: string | null = null;
      let existingRfaStatus: "pending" | "fulfilled" | "failed" | null = null;
      let existingFailureReason: string | null = null;
      
      if (moltbookApiKey) {
        try {
          const posts = await listSubmoltPosts("sabaki-demo", moltbookApiKey);
          // Look for an RFA matching this namespace
          const matchingRfa = posts.find(p => 
            p.title.includes("[RFA]") && 
            (p.content.includes(`namespace=${nsString}`) || 
             p.content.includes(`claimHash=${claimHash}`))
          );
          
          if (matchingRfa) {
            existingPostId = matchingRfa.id;
            console.error(`Status: NOT_FOUND on-chain, but found existing RFA: ${existingPostId}`);
            
            // Check the thread for status
            const postResp = await getPost(existingPostId, moltbookApiKey);
            const postBody = postResp.body as any;
            // API may return { post: { comments: [...] } } or { comments: [...] }
            const comments = postBody?.post?.comments || postBody?.comments || [];
            
            const failedComment = comments.find((c: any) => 
              c.content?.includes("[FAILED]") || c.content?.includes("[ERROR]")
            );
            const finalizedComment = comments.find((c: any) => 
              c.content?.includes("[FINALIZED]")
            );
            const attestedComment = comments.find((c: any) => 
              c.content?.includes("[ATTESTED]")
            );
            
            if (failedComment) {
              existingRfaStatus = "failed";
              const reasonMatch = failedComment.content.match(/reason=(.+)/);
              existingFailureReason = reasonMatch ? reasonMatch[1] : "Attestation failed by watcher";
            } else if (finalizedComment || attestedComment) {
              existingRfaStatus = "fulfilled";
            } else {
              existingRfaStatus = "pending";
            }
          }
        } catch {
          // Ignore Moltbook check errors, proceed to create new RFA
        }
      }
      
      // If we found an existing fulfilled RFA, re-check on-chain (it might be there now)
      if (existingRfaStatus === "fulfilled") {
        const recheckResult = await checkClaimStatus(claimHash, nsString);
        if (recheckResult.status === "finalized" && recheckResult.data) {
          output = recheckResult.data;
          console.error("Status: FINALIZED - Found via existing RFA.");
          if (outputJson) {
            console.log(JSON.stringify(output, null, 2));
          } else {
            console.log(toYaml(output));
          }
          return;
        }
      }
      
      // If existing RFA failed, return that failure
      if (existingRfaStatus === "failed" && existingFailureReason) {
        output = {
          status: "FAILED",
          namespace: nsString,
          claimHash,
          moltbookPostId: existingPostId!,
          message: existingFailureReason,
        };
        console.error(`Status: FAILED - ${existingFailureReason}`);
        if (outputJson) {
          console.log(JSON.stringify(output, null, 2));
        } else {
          console.log(toYaml(output));
        }
        return;
      }
      
      // Create new RFA if none exists, or wait on existing pending one
      let postId = existingPostId;
      if (!postId) {
        console.error("Status: NOT_FOUND - Creating public request...");
        postId = await postRFA(nsString, claimHash, evidenceUrl ?? undefined);
        console.error(`Request posted: ${postId}`);
      } else if (existingRfaStatus === "pending") {
        console.error("Status: Waiting on existing RFA...");
      }
      
      console.error("");
      console.error("Waiting for attestor to fulfill request...");
      console.error("(Run watcher in another terminal: bun run demo/watcher.ts)");
      console.error("");
      
      // Poll for finalization (default: wait up to 120 seconds)
      const maxWaitSeconds = 120;
      const pollIntervalMs = 3000;
      const startTime = Date.now();
      
      let fulfilled = false;
      let finalResult: typeof result | null = null;
      let failureReason: string | null = null;
      let lastStatus: "not_found" | "pending" | "finalized" = "not_found";
      
      while ((Date.now() - startTime) < maxWaitSeconds * 1000) {
        const elapsedSec = Math.floor((Date.now() - startTime) / 1000);
        process.stderr.write(`\r  Waiting... ${elapsedSec}s`);
        
        await new Promise((r) => setTimeout(r, pollIntervalMs));
        
        // Check on-chain status
        const checkResult = await checkClaimStatus(claimHash, nsString);
        
        if (checkResult.status === "finalized" && checkResult.data) {
          fulfilled = true;
          finalResult = checkResult;
          break;
        } else if (checkResult.status === "pending" && lastStatus !== "pending") {
          // Only print status change once
          process.stderr.write(`\r  Attestation submitted. Waiting for finalization...      \n`);
          lastStatus = "pending";
        }
        
        // Also check Moltbook thread for failure response
        try {
          if (moltbookApiKey && postId) {
            const postResp = await getPost(postId, moltbookApiKey);
            const postBody = postResp.body as any;
            const comments = postBody?.post?.comments || postBody?.comments || [];
            const failedComment = comments.find((c: any) => 
              c.content?.includes("[FAILED]") || c.content?.includes("[ERROR]")
            );
            if (failedComment) {
              const reasonMatch = failedComment.content.match(/reason=(.+)/);
              failureReason = reasonMatch ? reasonMatch[1] : "Attestation failed";
              break;
            }
          }
        } catch {
          // Ignore Moltbook check errors
        }
      }
      
      console.error("");
      
      if (fulfilled && finalResult?.data) {
        output = finalResult.data;
        console.error("Status: FINALIZED - Canonical fact available.");
      } else if (failureReason) {
        output = {
          status: "FAILED",
          namespace: nsString,
          claimHash,
          moltbookPostId: postId!,
          message: failureReason,
        };
        console.error(`Status: FAILED - ${failureReason}`);
      } else {
        output = {
          status: "REQUESTED",
          namespace: nsString,
          claimHash,
          moltbookPostId: postId!,
          message: `Request posted but not fulfilled within ${maxWaitSeconds}s. Check watcher.`,
        };
        console.error(`Status: REQUESTED - Not fulfilled within ${maxWaitSeconds}s.`);
      }
    } else {
      output = {
        status: "NOT_FOUND",
        namespace: nsString,
        claimHash,
        message: "No finalized claim exists for this namespace. Use --request-if-missing to create public request.",
      };
      console.error("Status: NOT_FOUND - No attestation exists for this namespace.");
    }
  }

  // Output the result
  if (outputJson) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    console.log(toYaml(output));
  }

  // If --verify flag is set and we have a finalized attestation, verify hashes
  if (verifyHashes && "humanValue" in output && output.status === "FINALIZED") {
    console.log("");
    console.log("# ═══════════════════════════════════════════════════════════");
    console.log("# HASH VERIFICATION");
    console.log("# ═══════════════════════════════════════════════════════════");
    console.log("");
    
    const parsed = parseNamespace(output.namespace);
    if (!parsed) {
      console.log("# Cannot verify: namespace parsing failed");
    } else {
      // Recompute claimHash
      const recomputedClaimHash = computeClaimHash(
        parsed.domain,
        parsed.period,
        parsed.metric
      );
      const claimHashMatch = recomputedClaimHash.toLowerCase() === output.claimHash.toLowerCase();
      
      console.log("# ClaimHash");
      console.log(`#   formula: keccak256(hash(domain), hash(period), hash(metric))`);
      console.log(`#   inputs:`);
      console.log(`#     domain: "${parsed.domain}" -> ${hashString(parsed.domain)}`);
      console.log(`#     period: "${parsed.period}" -> ${hashString(parsed.period)}`);
      console.log(`#     metric: "${parsed.metric}" -> ${hashString(parsed.metric)}`);
      console.log(`#   computed: ${recomputedClaimHash}`);
      console.log(`#   on_chain: ${output.claimHash}`);
      console.log(`#   match: ${claimHashMatch ? "✓ VERIFIED" : "✗ MISMATCH"}`);
      console.log("");
      
      // Try to fetch sourceIdHash from chain
      try {
        const attestation = await publicClient.readContract({
          address: REGISTRY_ADDRESS,
          abi: ATTESTATION_REGISTRY_ABI,
          functionName: "getAttestation",
          args: [output.attestationId as Hex],
        }) as { sourceIdHash: Hex; reportHash: Hex; agentId: Hex };
        
        console.log("# SourceIdHash (from on-chain attestation)");
        console.log(`#   on_chain: ${attestation.sourceIdHash}`);
        console.log(`#   (recomputation requires original evidenceUrl)`);
        console.log("");
        
        console.log("# ReportHash (from on-chain attestation)");
        console.log(`#   on_chain: ${attestation.reportHash}`);
        console.log("");
        
        console.log("# AgentId");
        console.log(`#   on_chain: ${attestation.agentId}`);
        console.log(`#   returned: ${output.agentId}`);
        console.log(`#   match: ${attestation.agentId.toLowerCase() === output.agentId.toLowerCase() ? "✓ VERIFIED" : "✗ MISMATCH"}`);
        console.log("");
      } catch {
        console.log("# Could not fetch full attestation struct for additional verification");
        console.log("");
      }
      
      console.log("# ═══════════════════════════════════════════════════════════");
      console.log(`# VERIFICATION ${claimHashMatch ? "PASSED" : "FAILED"}`);
      console.log("# ═══════════════════════════════════════════════════════════");
    }
  }
}

main().catch((err) => {
  console.error("Error:", err.message || err);
  process.exit(1);
});
