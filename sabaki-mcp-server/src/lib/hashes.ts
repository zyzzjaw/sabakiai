import { encodeAbiParameters, keccak256, parseAbiParameters, toBytes, type Hex } from "viem";

export function hashString(input: string): Hex {
  return keccak256(toBytes(input)) as Hex;
}

export function computeClaimHash(domain: string, periodId: string, metricId: string): Hex {
  const domainHash = hashString(domain);
  const periodHash = hashString(periodId);
  const metricHash = hashString(metricId);
  return keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, bytes32, bytes32"), [
      domainHash,
      periodHash,
      metricHash,
    ]),
  ) as Hex;
}

export function computeSourceIdHash(
  evidenceUrl: string,
  domain: string,
  periodId: string,
  metricId: string,
): Hex {
  return hashString(`${evidenceUrl}|${domain}|${periodId}|${metricId}`);
}

export function computeAttestationId(reportHash: Hex, agentId: Hex): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters("bytes32, bytes32"), [reportHash, agentId]),
  ) as Hex;
}
