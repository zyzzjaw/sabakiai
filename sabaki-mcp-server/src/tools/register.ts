import { z } from "zod";
import { registerAgent } from "../lib/contracts.js";

export const registerAgentInput = z.object({
  tokenUri: z.string().url(),
});

export async function sabakiRegisterAgent(input: z.infer<typeof registerAgentInput>) {
  return registerAgent(input.tokenUri);
}
