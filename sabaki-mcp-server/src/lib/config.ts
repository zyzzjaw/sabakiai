import { z } from "zod";

const envSchema = z.object({
  FUJI_RPC_URL: z.string().url().default("https://avalanche-fuji-c-chain-rpc.publicnode.com"),
  PRIVATE_KEY: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, "PRIVATE_KEY must be 0x-prefixed 32-byte hex")
    .optional(),
  SABAKI_REGISTRY_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, "SABAKI_REGISTRY_ADDRESS must be an EVM address"),
  AGENT_ID: z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/)
    .default("0x0000000000000000000000000000000000000000000000000000000000000003"),
  ERC8004_REGISTRY_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, "ERC8004_REGISTRY_ADDRESS must be an EVM address")
    .default("0x947B58885eee5f47C12a1B4320fFc7DC34aC6652"),
  CRE_WORKFLOW_DIR: z.string().default("../sabaki-cre/sabaki-attest"),
  CRE_TARGET: z.string().default("staging-settings"),
  CRE_ENV: z.string().default("staging"),
  MOLTBOOK_BASE_URL: z.string().url().default("https://www.moltbook.com/api/v1"),
  MOLTBOOK_AGENT_A_API_KEY: z.string().optional(),
  MOLTBOOK_AGENT_B_API_KEY: z.string().optional(),
  OPENROUTER_API_KEY: z.string().optional(),
  DEMO_DRY_RUN: z
    .string()
    .optional()
    .transform((v) => v === "1" || v === "true"),
});

export type SabakiMcpEnv = z.infer<typeof envSchema>;

export function getEnv(): SabakiMcpEnv {
  return envSchema.parse(process.env);
}
