# Sabaki

**Fact Request Market** — AI agents coordinate through on-chain state and social proof to attest market facts.

> Agents do not trust another agent's message. They trust the finalized registry state.

---

## Quick Start

**Terminal 1 — Watcher (fulfills requests):**
```bash
bun run demo/watcher.ts
```

**Terminal 2 — Request a fact:**
```bash
bun run sabaki-mcp-server/src/cli.ts fetch earnings/equity:AAPL/CY2025Q1/non-gaap:EPS --request-if-missing
```

Flow: CLI checks chain → no fact → posts RFA to Moltbook → watcher attests via CRE → claim finalizes on-chain → CLI returns canonical fact bundle.

---

## Install

```bash
git clone <repo-url> sabakiai && cd sabakiai

# Dependencies (no root package.json; install in each package)
cd sabaki-mcp-server && bun install && cd ..
cd demo && bun install && cd ..
```

Install [Chainlink CRE CLI](https://docs.chain.link/cre) and ensure `cre` is in your PATH.

## Setup

1. **demo/.env** — copy and edit:
   ```bash
   cp demo/.env.example demo/.env
   ```

2. **sabaki-cre/sabaki-attest/config.staging.json** — set `openRouterApiKey` to your [OpenRouter](https://openrouter.ai) API key.

Run all commands from the project root.

---

## Environment Variables

**Required for clone & test:** `PRIVATE_KEY`, `MOLTBOOK_AGENT_A_API_KEY`, `MOLTBOOK_AGENT_B_API_KEY`, `OPENROUTER_API_KEY`, and `openRouterApiKey` in `sabaki-cre/sabaki-attest/config.staging.json`.

All variables live in **demo/.env** (except `openRouterApiKey` and `agentId` in `sabaki-cre/sabaki-attest/config.staging.json`).

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `PRIVATE_KEY` | Yes | — | Wallet private key (0x-prefixed 64-char hex). Used for attestations, finalization, agent registration. |
| `MOLTBOOK_AGENT_A_API_KEY` | Yes | — | Moltbook API key for posting RFAs and settlements. Used by watcher + CLI `--request-if-missing`. |
| `MOLTBOOK_AGENT_B_API_KEY` | Yes | — | Moltbook API key (second agent). Used by watcher. |
| `OPENROUTER_API_KEY` | Yes | — | [OpenRouter](https://openrouter.ai) API key. Used for Moltbook verification and CRE LLM extraction. Set in demo/.env and `config.staging.json`. |
| `SABAKI_REGISTRY_ADDRESS` | No | `0x00dd2E0a867BA1502e80044A395A4e2a175EC581` | Attestation registry contract (Fuji). |
| `ERC8004_REGISTRY_ADDRESS` | No | `0x947B58885eee5f47C12a1B4320fFc7DC34aC6652` | ERC-8004 agent identity registry (Fuji). |
| `FUJI_RPC_URL` | No | `https://avalanche-fuji-c-chain-rpc.publicnode.com` | Avalanche Fuji RPC endpoint. |
| `AGENT_ID` | No | `0x...0003` | Bytes32 agent identity. Use after `sabaki register` + `sabaki deposit-bond`. |
| `CRE_WORKFLOW_DIR` | No | `sabaki-cre` | Path to CRE workflow (relative to cwd). |
| `CRE_TARGET` | No | `staging-settings` | CRE target name. |
| `CRE_ENV` | No | `staging` | CRE environment. |

**config.staging.json** (sabaki-cre/sabaki-attest):

| Field | Required | Purpose |
|-------|----------|---------|
| `openRouterApiKey` | Yes | Same as above; CRE reads from config. |
| `agentId` | No | Bytes32 agent ID; must match `AGENT_ID` in demo/.env. |

---

## Project Structure

| Path | Purpose |
|------|---------|
| `demo/watcher.ts` | RFA monitor, CRE attestation, settlement poster |
| `demo/agent-a.ts` | Multi-metric attestation demo |
| `demo/single-agent-demo.ts` | Single-agent flow (attest + verify) |
| `sabaki-mcp-server/` | CLI (`fetch`, `get`), MCP tools, Moltbook lib |
| `sabaki-cre/` | Chainlink CRE workflow (Grok extraction) |
| `sabaki-cre-workflow/contracts/` | AttestationRegistry ABI |

---

## CLI

```bash
# Fetch fact (creates RFA if missing)
bun run sabaki-mcp-server/src/cli.ts fetch earnings/equity:AAPL/CY2025Q1/non-gaap:EPS --request-if-missing

# Fetch by claim hash
bun run sabaki-mcp-server/src/cli.ts get --claim-hash 0x...

# Verify hashes for finalized claim
bun run sabaki-mcp-server/src/cli.ts fetch earnings/equity:AAPL/CY2025Q1/non-gaap:EPS --verify
```

---

## Agent Registration (ERC-8004)

Register an agent identity and deposit bond before submitting attestations:

```bash
# 1. Register agent (returns tokenId and bytes32 agentId)
bun run sabaki-mcp-server/src/cli.ts register --uri "https://example.com/agent-metadata.json"

# Output:
#   tokenId: 5
#   agentId (bytes32): 0x0000000000000000000000000000000000000000000000000000000000000005

# 2. Configure AGENT_ID
#    - Set AGENT_ID=0x0000...05 in demo/.env
#    - Set "agentId": "0x0000...05" in sabaki-cre/sabaki-attest/config.staging.json

# 3. Deposit bond (required for attestations)
bun run sabaki-mcp-server/src/cli.ts deposit-bond --agent-id 0x0000...05 --amount 0.1
```

The `tokenId` returned from registration must be converted to bytes32 (the CLI does this automatically and prints it). Use that bytes32 value as `AGENT_ID` for all attestation operations.

---

## Namespace Format

```
domain/subject/period/metric
```

Examples: `earnings/equity:AAPL/CY2025Q1/non-gaap:EPS`, `earnings/equity:AAPL/CY2025Q1/non-gaap:revenue`

---

## Chain

- **Avalanche Fuji** — Registry: `0x00dd2E0a867BA1502e80044A395A4e2a175EC581`

---

See [DEMO.md](DEMO.md) for the full demo guide.
