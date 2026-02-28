#!/usr/bin/env npx tsx
/**
 * Sabaki attestation verifier for the current hash-only contract.
 *
 * Verifies:
 * 1) Attestation exists on-chain
 * 2) attestationId = keccak256(reportHash, agentId)
 * 3) Optional claimHash recomputation from (domain, periodId, metricId)
 * 4) Optional source identity hash recomputation from (evidenceUrl, domain, periodId, metricId)
 */

import {
  createPublicClient,
  encodeAbiParameters,
  http,
  keccak256,
  parseAbiParameters,
  toBytes,
} from "viem";
import { avalancheFuji } from "viem/chains";
import { AttestationRegistryABI } from "./contracts/abi.js";

type Hex = `0x${string}`;

const ATTESTATION_REGISTRY_ADDRESS = (
  process.env.ATTESTATION_REGISTRY_ADDRESS ||
  "0x0000000000000000000000000000000000000000"
) as Hex;
const RPC_URL = process.env.FUJI_RPC_URL || "https://api.avax-test.network/ext/bc/C/rpc";

type VerifyInput = {
  attestationId: Hex;
  domain?: string;
  periodId?: string;
  metricId?: string;
  evidenceUrl?: string;
};

type VerifyResult = {
  pass: boolean;
  details: Record<string, unknown>;
};

function argValue(args: string[], key: string): string | undefined {
  const idx = args.indexOf(key);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function computeClaimHash(domain: string, periodId: string, metricId: string): Hex {
  const domainHash = keccak256(toBytes(domain)) as Hex;
  const periodHash = keccak256(toBytes(periodId)) as Hex;
  const metricHash = keccak256(toBytes(metricId)) as Hex;
  return keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, bytes32, bytes32"), [
      domainHash,
      periodHash,
      metricHash,
    ]),
  ) as Hex;
}

function computeSourceIdHash(
  evidenceUrl: string,
  domain: string,
  periodId: string,
  metricId: string,
): Hex {
  const canonical = `${evidenceUrl}|${domain}|${periodId}|${metricId}`;
  return keccak256(toBytes(canonical)) as Hex;
}

export async function verifyAttestation(input: VerifyInput): Promise<VerifyResult> {
  const client = createPublicClient({
    chain: avalancheFuji,
    transport: http(RPC_URL),
  });

  const att = (await client.readContract({
    address: ATTESTATION_REGISTRY_ADDRESS,
    abi: AttestationRegistryABI,
    functionName: "getAttestation",
    args: [input.attestationId],
  })) as {
    attestationId: Hex;
    claimHash: Hex;
    evidenceHash: Hex;
    reportHash: Hex;
    agentId: Hex;
    value: bigint;
    attestedAt: bigint;
    bond: bigint;
    status: number;
  };

  if (att.attestedAt === 0n) {
    return { pass: false, details: { reason: "attestation_not_found" } };
  }

  const derivedAttestationId = keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, bytes32"), [att.reportHash, att.agentId]),
  ) as Hex;
  const attestationIdMatch = derivedAttestationId.toLowerCase() === input.attestationId.toLowerCase();

  let claimHashMatch: boolean | null = null;
  let sourceIdHashMatch: boolean | null = null;
  if (input.domain && input.periodId && input.metricId) {
    const computedClaimHash = computeClaimHash(input.domain, input.periodId, input.metricId);
    claimHashMatch = computedClaimHash.toLowerCase() === att.claimHash.toLowerCase();

    if (input.evidenceUrl) {
      const computedSourceHash = computeSourceIdHash(
        input.evidenceUrl,
        input.domain,
        input.periodId,
        input.metricId,
      );
      sourceIdHashMatch = computedSourceHash.toLowerCase() === att.evidenceHash.toLowerCase();
    }
  }

  const pass =
    attestationIdMatch &&
    (claimHashMatch === null || claimHashMatch === true) &&
    (sourceIdHashMatch === null || sourceIdHashMatch === true);

  return {
    pass,
    details: {
      registry: ATTESTATION_REGISTRY_ADDRESS,
      attestationId: input.attestationId,
      onChain: {
        claimHash: att.claimHash,
        evidenceHash: att.evidenceHash,
        reportHash: att.reportHash,
        agentId: att.agentId,
        value: att.value.toString(),
        status: att.status,
        attestedAt: att.attestedAt.toString(),
        bondWei: att.bond.toString(),
      },
      checks: {
        attestationIdMatch,
        claimHashMatch,
        sourceIdHashMatch,
      },
    },
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    console.log(`
Sabaki Attestation Verification CLI

Usage:
  npx tsx verify-attestation.ts --attestation-id 0x...
  npx tsx verify-attestation.ts --attestation-id 0x... --domain earnings --period-id CY2025Q1 --metric-id non-gaap:EPS --evidence-url https://...

Required:
  --attestation-id <0x...>

Optional:
  --domain <string>
  --period-id <string>
  --metric-id <string>
  --evidence-url <url>

Env:
  ATTESTATION_REGISTRY_ADDRESS
  FUJI_RPC_URL
`);
    process.exit(0);
  }

  if (ATTESTATION_REGISTRY_ADDRESS === "0x0000000000000000000000000000000000000000") {
    console.error("ATTESTATION_REGISTRY_ADDRESS is not set.");
    process.exit(2);
  }

  const attestationId = argValue(args, "--attestation-id") as Hex | undefined;
  if (!attestationId || !attestationId.startsWith("0x") || attestationId.length !== 66) {
    console.error("Invalid or missing --attestation-id");
    process.exit(2);
  }

  const result = await verifyAttestation({
    attestationId,
    domain: argValue(args, "--domain"),
    periodId: argValue(args, "--period-id"),
    metricId: argValue(args, "--metric-id"),
    evidenceUrl: argValue(args, "--evidence-url"),
  });

  console.log(JSON.stringify(result, null, 2));
  process.exit(result.pass ? 0 : 1);
}

const isMainModule = import.meta.url === `file://${process.argv[1]}`;
if (isMainModule) {
  main().catch((error) => {
    console.error(error);
    process.exit(2);
  });
}
