import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  encodeAbiParameters,
  http,
  parseAbiParameters,
  parseEther,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { avalancheFuji } from "viem/chains";
import {
  ATTESTATION_REGISTRY_ABI,
  ERC8004_AGENT_REGISTRY_ABI,
} from "../../../sabaki-cre-workflow/contracts/abi.js";
import { getEnv } from "./config.js";

export type AttestationStatus = 0 | 1 | 2;

export function createClients() {
  const env = getEnv();
  const publicClient = createPublicClient({
    chain: avalancheFuji,
    transport: http(env.FUJI_RPC_URL),
  });

  if (!env.PRIVATE_KEY) {
    return { publicClient, walletClient: null };
  }

  const account = privateKeyToAccount(env.PRIVATE_KEY as `0x${string}`);
  const walletClient = createWalletClient({
    account,
    chain: avalancheFuji,
    transport: http(env.FUJI_RPC_URL),
  });

  return { publicClient, walletClient };
}

export function getAddresses() {
  const env = getEnv();
  return {
    registry: env.SABAKI_REGISTRY_ADDRESS as Address,
    erc8004: env.ERC8004_REGISTRY_ADDRESS as Address,
  };
}

export async function registerAgent(tokenUri: string) {
  const { publicClient, walletClient } = createClients();
  const { erc8004 } = getAddresses();

  if (!walletClient) {
    return { dryRun: true, tokenUri, note: "No PRIVATE_KEY set; registration skipped." };
  }

  const hash = await walletClient.writeContract({
    address: erc8004,
    abi: ERC8004_AGENT_REGISTRY_ABI,
    functionName: "register",
    args: [tokenUri],
    chain: avalancheFuji,
    account: walletClient.account,
  });

  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  let agentId: bigint | null = null;

  for (const log of receipt.logs) {
    try {
      const decoded = decodeEventLog({
        abi: ERC8004_AGENT_REGISTRY_ABI,
        data: log.data,
        topics: log.topics,
      });
      if (decoded.eventName === "Transfer") {
        const tokenId = decoded.args.tokenId;
        if (typeof tokenId === "bigint") {
          agentId = tokenId;
          break;
        }
      }
    } catch {
      // ignore unrelated logs
    }
  }

  return {
    dryRun: false,
    txHash: hash,
    blockNumber: receipt.blockNumber.toString(),
    agentId: agentId?.toString() ?? null,
  };
}

export async function depositBond(agentId: Hex, amountAvax: string) {
  const { publicClient, walletClient } = createClients();
  const { registry } = getAddresses();
  const value = parseEther(amountAvax);

  if (!walletClient) {
    return {
      dryRun: true,
      agentId,
      amountAvax,
      note: "No PRIVATE_KEY set; bond deposit simulated.",
    };
  }

  const hash = await walletClient.writeContract({
    address: registry,
    abi: ATTESTATION_REGISTRY_ABI,
    functionName: "depositBond",
    args: [agentId],
    value,
    chain: avalancheFuji,
    account: walletClient.account,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const bondBalance = await publicClient.readContract({
    address: registry,
    abi: ATTESTATION_REGISTRY_ABI,
    functionName: "agentBonds",
    args: [agentId],
  });

  return {
    dryRun: false,
    txHash: hash,
    blockNumber: receipt.blockNumber.toString(),
    bondBalanceWei: bondBalance.toString(),
  };
}

export async function getAttestation(attestationId: Hex) {
  const { publicClient } = createClients();
  const { registry } = getAddresses();
  return publicClient.readContract({
    address: registry,
    abi: ATTESTATION_REGISTRY_ABI,
    functionName: "getAttestation",
    args: [attestationId],
  });
}

export async function finalizeAttestation(attestationId: Hex) {
  const { publicClient, walletClient } = createClients();
  const { registry } = getAddresses();
  if (!walletClient) {
    return {
      dryRun: true,
      attestationId,
      note: "No PRIVATE_KEY set; finalize simulated.",
    };
  }
  const hash = await walletClient.writeContract({
    address: registry,
    abi: ATTESTATION_REGISTRY_ABI,
    functionName: "finalizeAttestation",
    args: [attestationId],
    chain: avalancheFuji,
    account: walletClient.account,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  return { dryRun: false, txHash: hash, blockNumber: receipt.blockNumber.toString() };
}

export async function getFinalizedClaim(claimHash: Hex) {
  const { publicClient } = createClients();
  const { registry } = getAddresses();
  return publicClient.readContract({
    address: registry,
    abi: ATTESTATION_REGISTRY_ABI,
    functionName: "getFinalizedClaim",
    args: [claimHash],
  });
}

export async function emitMetadata(params: {
  attestationId: Hex;
  domain: string;
  periodId: string;
  metricId: string;
  unit: string;
  evidenceUrl: string;
}) {
  const { publicClient, walletClient } = createClients();
  const { registry } = getAddresses();
  if (!walletClient) {
    return {
      dryRun: true,
      ...params,
      note: "No PRIVATE_KEY set; metadata emission simulated.",
    };
  }
  const hash = await walletClient.writeContract({
    address: registry,
    abi: ATTESTATION_REGISTRY_ABI,
    functionName: "emitMetadata",
    args: [
      params.attestationId,
      params.domain,
      params.periodId,
      params.metricId,
      params.unit,
      params.evidenceUrl,
    ],
    chain: avalancheFuji,
    account: walletClient.account,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  return { dryRun: false, txHash: hash, blockNumber: receipt.blockNumber.toString() };
}

/** Call onReport directly (deployer-as-forwarder path). */
export async function onReportDirect(params: {
  claimHash: Hex;
  sourceIdHash: Hex;
  reportHash: Hex;
  agentId: Hex;
  value: bigint;
}) {
  const { publicClient, walletClient } = createClients();
  const { registry } = getAddresses();
  if (!walletClient) return { dryRun: true, note: "No PRIVATE_KEY" };

  const report = encodeAbiParameters(
    parseAbiParameters("bytes32, bytes32, bytes32, bytes32, int256"),
    [params.claimHash, params.sourceIdHash, params.reportHash, params.agentId, params.value],
  );
  const metadata = encodeAbiParameters(
    parseAbiParameters("bytes32, bytes32, address, bytes32"),
    [
      "0x0000000000000000000000000000000000000000000000000000000000000000",
      "0x0000000000000000000000000000000000000000000000000000000000000000",
      walletClient.account.address,
      params.reportHash,
    ],
  );
  const hash = await walletClient.writeContract({
    address: registry,
    abi: ATTESTATION_REGISTRY_ABI,
    functionName: "onReport",
    args: [metadata, report],
    chain: avalancheFuji,
    account: walletClient.account,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  return { dryRun: false, txHash: hash, blockNumber: receipt.blockNumber.toString() };
}
