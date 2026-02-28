import { z } from "zod";
import { depositBond } from "../lib/contracts.js";

export const depositBondInput = z.object({
  agentId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  amountAvax: z.string().default("0.05"),
});

export async function sabakiDepositBond(input: z.infer<typeof depositBondInput>) {
  return depositBond(input.agentId as `0x${string}`, input.amountAvax);
}
