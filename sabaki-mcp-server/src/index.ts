import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getEnv } from "./lib/config.js";
import { sabakiAttestMarketFact, attestInput } from "./tools/attest.js";
import { sabakiDepositBond, depositBondInput } from "./tools/bond.js";
import {
  sabakiFinalizeAttestation,
  sabakiGetAttestation,
  sabakiGetFinalizedClaim,
  finalizeAttestationInput,
  getAttestationInput,
  getFinalizedClaimInput,
} from "./tools/read.js";
import { sabakiRegisterAgent, registerAgentInput } from "./tools/register.js";
import { sabakiVerifyAttestation, verifyInput } from "./tools/verify.js";

function toToolResult(payload: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
  };
}

async function main() {
  const env = getEnv();
  const server = new McpServer({
    name: "sabaki-mcp-server",
    version: "0.1.0",
  });

  server.tool(
    "sabaki_register_agent",
    "Register ERC-8004 agent identity",
    registerAgentInput.shape,
    async (input) => toToolResult(await sabakiRegisterAgent(input)),
  );

  server.tool(
    "sabaki_deposit_bond",
    "Deposit bond for an ERC-8004 agent",
    depositBondInput.shape,
    async (input) => toToolResult(await sabakiDepositBond(input)),
  );

  server.tool(
    "sabaki_attest_market_fact",
    "Trigger CRE simulate --broadcast and emit metadata",
    attestInput.shape,
    async (input) => toToolResult(await sabakiAttestMarketFact(input)),
  );

  server.tool(
    "sabaki_get_attestation",
    "Read attestation struct by attestationId",
    getAttestationInput.shape,
    async (input) => toToolResult(await sabakiGetAttestation(input)),
  );

  server.tool(
    "sabaki_finalize_attestation",
    "Finalize a pending attestation after challenge window",
    finalizeAttestationInput.shape,
    async (input) => toToolResult(await sabakiFinalizeAttestation(input)),
  );

  server.tool(
    "sabaki_get_finalized_claim",
    "Read canonical finalized value by claimHash",
    getFinalizedClaimInput.shape,
    async (input) => toToolResult(await sabakiGetFinalizedClaim(input)),
  );

  server.tool(
    "sabaki_verify_attestation",
    "Verify attestation derivation and optional hash inputs",
    verifyInput.shape,
    async (input) => toToolResult(await sabakiVerifyAttestation(input)),
  );

  server.tool(
    "sabaki_health",
    "Check server configuration",
    { ping: z.string().optional() },
    async () =>
      toToolResult({
        ok: true,
        chain: "avalanche-fuji",
        rpc: env.FUJI_RPC_URL,
        registry: env.SABAKI_REGISTRY_ADDRESS,
        erc8004Registry: env.ERC8004_REGISTRY_ADDRESS,
        walletConfigured: Boolean(env.PRIVATE_KEY),
      }),
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("Failed to start sabaki MCP server:", error);
  process.exit(1);
});
