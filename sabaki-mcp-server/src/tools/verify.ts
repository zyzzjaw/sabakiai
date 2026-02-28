import { z } from "zod";
import { getAttestation } from "../lib/contracts.js";
import { computeAttestationId, computeClaimHash, computeSourceIdHash } from "../lib/hashes.js";

export const verifyInput = z.object({
  attestationId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  domain: z.string().default("earnings"),
  periodId: z.string().optional(),
  metricId: z.string().default("non-gaap:EPS"),
  evidenceUrl: z.string().url().optional(),
});

export async function sabakiVerifyAttestation(input: z.infer<typeof verifyInput>) {
  const onChain = (await getAttestation(input.attestationId as `0x${string}`)) as {
    claimHash: `0x${string}`;
    evidenceHash: `0x${string}`;
    reportHash: `0x${string}`;
    agentId: `0x${string}`;
    value: bigint;
    status: number;
    attestedAt: bigint;
    bond: bigint;
  };

  const derivedAttestationId = computeAttestationId(onChain.reportHash, onChain.agentId);
  const checks: Record<string, boolean | null> = {
    attestationIdMatches: derivedAttestationId.toLowerCase() === input.attestationId.toLowerCase(),
    claimHashMatches: null,
    sourceIdHashMatches: null,
  };

  if (input.periodId) {
    const claimHash = computeClaimHash(input.domain, input.periodId, input.metricId);
    checks.claimHashMatches = claimHash.toLowerCase() === onChain.claimHash.toLowerCase();
    if (input.evidenceUrl) {
      const sourceHash = computeSourceIdHash(
        input.evidenceUrl,
        input.domain,
        input.periodId,
        input.metricId,
      );
      checks.sourceIdHashMatches = sourceHash.toLowerCase() === onChain.evidenceHash.toLowerCase();
    }
  }

  const pass =
    checks.attestationIdMatches === true &&
    (checks.claimHashMatches === null || checks.claimHashMatches === true) &&
    (checks.sourceIdHashMatches === null || checks.sourceIdHashMatches === true);

  return {
    pass,
    checks,
    onChain: {
      claimHash: onChain.claimHash,
      evidenceHash: onChain.evidenceHash,
      reportHash: onChain.reportHash,
      value: onChain.value.toString(),
      status: onChain.status,
      attestedAt: onChain.attestedAt.toString(),
      bondWei: onChain.bond.toString(),
    },
  };
}
