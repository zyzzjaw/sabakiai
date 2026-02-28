# Sabaki MCP Server

Minimal MCP server exposing Sabaki protocol actions for hackathon demo.

## Tools

- `sabaki_register_agent`
- `sabaki_deposit_bond`
- `sabaki_attest_market_fact`
- `sabaki_get_attestation`
- `sabaki_finalize_attestation`
- `sabaki_get_finalized_claim`
- `sabaki_verify_attestation`

## Run

```bash
cd sabaki-mcp-server
bun install
bun run src/index.ts
```

## Required Environment

- `SABAKI_REGISTRY_ADDRESS`
- `PRIVATE_KEY` (optional for dry-run simulation)
- `FUJI_RPC_URL` (optional; defaults to Fuji public RPC)
- `ERC8004_REGISTRY_ADDRESS` (optional; defaults to deployed Fuji registry)
- `CRE_WORKFLOW_DIR` (optional; default `../sabaki-cre/sabaki-attest`)
- `CRE_TARGET` (optional; default `staging-settings`)
- `CRE_ENV` (optional; default `staging`)
- `MOLTBOOK_BASE_URL` (optional; default `https://www.moltbook.com/api/v1`)
- `MOLTBOOK_AGENT_A_API_KEY` / `MOLTBOOK_AGENT_B_API_KEY` for demo scripts
