/**
 * Terminal narrator utilities for visible agent intent.
 * Makes MCP tool invocations visible in demo recordings.
 */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Simulates agent "thinking" with animated output.
 */
export async function think(message: string, delayMs = 1500): Promise<void> {
  process.stdout.write(`\n[Agent] 💭 ${message}`);
  await sleep(delayMs);
  console.log();
}

/**
 * Logs an MCP tool call visibly in the terminal.
 */
export function toolCall(name: string, args: Record<string, unknown>): void {
  const argsJson = JSON.stringify(args, null, 2)
    .split("\n")
    .map((line, i) => (i === 0 ? line : `│       ${line}`))
    .join("\n");

  console.log();
  console.log("┌─ MCP Tool Call ────────────────────────┐");
  console.log(`│ tool: ${name}`);
  console.log(`│ args: ${argsJson}`);
  console.log("└────────────────────────────────────────┘");
  console.log();
}

/**
 * Logs an MCP tool result visibly in the terminal.
 */
export function toolResult(name: string, result: unknown): void {
  const resultStr = JSON.stringify(
    result,
    (key, value) => (typeof value === "bigint" ? value.toString() : value),
    2
  );
  const truncated = resultStr.length > 400 ? resultStr.slice(0, 400) + "..." : resultStr;
  const lines = truncated
    .split("\n")
    .map((line) => `│ ${line}`)
    .join("\n");

  console.log("┌─ MCP Tool Result ──────────────────────┐");
  console.log(`│ ${name} returned:`);
  console.log(lines);
  console.log("└────────────────────────────────────────┘");
  console.log();
}

/**
 * Logs a step marker for demo clarity.
 */
export function step(num: number, description: string): void {
  console.log();
  console.log(`═══════════════════════════════════════════════════════`);
  console.log(`  STEP ${num}: ${description}`);
  console.log(`═══════════════════════════════════════════════════════`);
  console.log();
}
