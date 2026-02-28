import { getEnv } from "./config.js";

type CreAttestResult = {
  ticker: string;
  claimHash: `0x${string}`;
  value: number;
  attestationId: `0x${string}`;
  txHash: `0x${string}` | "unknown";
};

export async function runCreAttest(payload: {
  ticker: string;
  filingUrl: string;
  periodId: string;
}): Promise<CreAttestResult> {
  const env = getEnv();
  const args = [
    "workflow",
    "simulate",
    "sabaki-attest",
    "--target",
    env.CRE_TARGET,
    "--env",
    env.CRE_ENV,
    "--non-interactive",
    "--trigger-index",
    "0",
    "--http-payload",
    JSON.stringify(payload),
    "--broadcast",
  ];

  const proc = Bun.spawn(["cre", ...args], {
    cwd: env.CRE_WORKFLOW_DIR,
    stdout: "pipe",
    stderr: "pipe",
  });

  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;

  if (exitCode !== 0) {
    throw new Error(`CRE simulate failed (${exitCode}): ${stderr || stdout}`);
  }

  const jsonMatch = stdout.match(/Workflow Simulation Result:\s*\n\s*"(\{.*\})"/s);
  if (!jsonMatch) {
    throw new Error(`Could not parse CRE output. stdout:\n${stdout}`);
  }

  const rawJsonEscaped = jsonMatch[1];
  const rawJson = rawJsonEscaped.replace(/\\"/g, '"');
  return JSON.parse(rawJson) as CreAttestResult;
}
