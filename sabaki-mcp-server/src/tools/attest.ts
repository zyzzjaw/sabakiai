import { z } from "zod";
import { emitMetadata } from "../lib/contracts.js";
import { runCreAttest } from "../lib/cre.js";

export const attestInput = z.object({
  ticker: z.string().min(1),
  filingUrl: z.string().url(),
  periodId: z.string().min(3),
  domain: z.string().default("earnings"),
  metricId: z.string().default("non-gaap:EPS"),
  unit: z.string().default("USD/share"),
});

export async function sabakiAttestMarketFact(input: z.infer<typeof attestInput>) {
  const creResult = await runCreAttest({
    ticker: input.ticker,
    filingUrl: input.filingUrl,
    periodId: input.periodId,
    metricId: input.metricId,
    unit: input.unit,
    domain: input.domain,
  });

  const metadata = await emitMetadata({
    attestationId: creResult.attestationId,
    domain: input.domain,
    periodId: input.periodId,
    metricId: input.metricId,
    unit: input.unit,
    evidenceUrl: input.filingUrl,
  });

  return {
    request: input,
    ...creResult,
    metadata,
  };
}
