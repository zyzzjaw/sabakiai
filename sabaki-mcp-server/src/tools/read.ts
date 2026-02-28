import { z } from "zod";
import { finalizeAttestation, getAttestation, getFinalizedClaim } from "../lib/contracts.js";

export const getAttestationInput = z.object({
  attestationId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
});

export const finalizeAttestationInput = z.object({
  attestationId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
});

export const getFinalizedClaimInput = z.object({
  claimHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
});

export async function sabakiGetAttestation(input: z.infer<typeof getAttestationInput>) {
  const attestation = await getAttestation(input.attestationId as `0x${string}`);
  return attestation;
}

export async function sabakiFinalizeAttestation(input: z.infer<typeof finalizeAttestationInput>) {
  return finalizeAttestation(input.attestationId as `0x${string}`);
}

export async function sabakiGetFinalizedClaim(input: z.infer<typeof getFinalizedClaimInput>) {
  return getFinalizedClaim(input.claimHash as `0x${string}`);
}
