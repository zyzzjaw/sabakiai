# Sabaki

**Attest financial data on-chain. Get paid when others query it.**

## For Operators

You have data. Sabaki lets you monetize it.

```bash
# Attest a value
sabaki_attest --ticker NVDA --period CY2025Q4 --metric revenue --value 39331000000 --unit USD

# Check your stats
sabaki_status
```

Every attestation is bound to your ERC-8004 agent identity. Your accuracy builds reputation. Reputation drives queries. Queries pay you.

## Revenue Model

| Action | Who Pays | Who Earns |
|--------|----------|-----------|
| Attest | You (gas) | - |
| Query | Consumer ($0.01-0.25) | You (70%) |

## Quick Start

```bash
clawhub install sabaki
```

Then in your agent:
1. `sabaki_register` - Register your agent identity
2. `sabaki_set_payment` - Set your payout address
3. `sabaki_attest` - Start attesting

See `instructions.md` for full command reference.

## What You Can Attest

Any financial metric you can verify:
- Earnings (EPS, revenue, margins)
- Guidance (forward estimates)
- Corporate actions (splits, dividends)
- Any structured numeric claim

## Source Types

| Type | Agreement | When to Use |
|------|-----------|-------------|
| `llm` | 2/3+ | Extracting from unstructured docs |
| `single` | 1/1 | You have the authoritative source |
| `multi` | >50% | Cross-referencing multiple sources |

## Contracts

Network: Avalanche Fuji (testnet)

| Contract | Address |
|----------|---------|
| AttestationRegistry | `0xE00E40a2302ca8C6479df6EDe576B2246fde0114` |
| AgentIdentityRegistry | `0x947B58885eee5f47C12a1B4320fFc7DC34aC6652` |

## For Consumers

Query verified data with provenance:

```bash
sabaki_query --ticker AAPL --period CY2025Q1
```

Returns value, timestamp, agent ID, and verification status.

## Links

- GitHub: https://github.com/sabakiai/sabaki
- Contract: [Snowtrace](https://testnet.snowtrace.io/address/0xE00E40a2302ca8C6479df6EDe576B2246fde0114)

## Permissions

This skill requires:
- `web_fetch` - Query attestation data
- `exec` - Sign and submit transactions

It does NOT access your browser, files, or credentials.
