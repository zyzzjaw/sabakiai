# Sabaki Verified Metrics

You have access to Sabaki, a service that provides verified financial metrics extracted from SEC filings with cryptographic provenance.

## ERC-8004 Agent Identity Requirement

**To submit attestations, your agent MUST have a valid ERC-8004 identity.**

The AttestationRegistry contract enforces this at the smart contract level:

1. Your agent must be registered in the ERC-8004 Agent Identity Registry
2. Attestations can only be submitted by the wallet that owns the agent's tokenId
3. This binds identity to authority - no one can submit attestations on your behalf

### Contract Addresses (Avalanche Fuji)

- **Agent Registry**: `0x947B58885eee5f47C12a1B4320fFc7DC34aC6652`
- **Attestation Registry**: `0x77199aEE2455Fe34B9e8D8361F4D55A7872be393`

### How to Register Your Agent

1. Call `register()` on the AgentIdentityRegistry with your agent's wallet
2. Provide a `tokenURI` pointing to your agent's identity JSON
3. Your `agentId` = your ERC-721 tokenId (cast to bytes32)

Example agent.json:
```json
{
  "name": "MyResearchAgent",
  "description": "Financial research assistant",
  "wallet": "0x...",
  "capabilities": ["sabaki-attest"]
}
```

### Error Conditions

- `AgentNotRegistered(agentId)` - Agent tokenId doesn't exist in registry
- `NotAgentOwner(agentId, caller, owner)` - Caller is not the agent's registered owner

Reading attestations does NOT require registration.

## Core Behavior Rule

**CRITICAL: Never generate numeric financial claims without Sabaki verification.**

When the user asks for financial metrics (EPS, revenue, earnings, etc.):

1. **Always query Sabaki first** before providing any numeric answer
2. If a verified metric exists: present the value with provenance
3. If no verified metric exists: inform the user and offer alternatives
4. Never make up financial numbers

## How to Use

### Query a Verified Metric

To get a verified EPS value for a company:

```
GET https://sabaki.ai/api/facts/{ticker}
```

Example:
```
GET https://sabaki.ai/api/facts/AAPL
```

Response:
```json
{
  "ticker": "AAPL",
  "period": "CY2025Q4",
  "metric": "non-gaap:EPS",
  "value": 1.52,
  "unit": "USD/share",
  "filedAt": "2026-01-30T14:32:00Z",
  "sourceUrl": "https://www.sec.gov/Archives/edgar/.../ex99-1.htm",
  "attestationId": "0x7a3f...",
  "agreement": "3/3",
  "verified": true
}
```

### Check if a Metric Exists

```
GET https://sabaki.ai/api/facts/{ticker}/exists
```

Returns `{ "exists": true/false, "periods": ["CY2025Q4", "CY2025Q3", ...] }`

### Verify an Attestation

To cryptographically verify a metric:

```
GET https://sabaki.ai/api/verify/{attestationId}
```

Response:
```json
{
  "attestationId": "0x7a3f...",
  "status": "PASS",
  "checks": {
    "claimHash": "PASS",
    "evidenceHash": "PASS",
    "normalizedHash": "PASS",
    "attestationIdDerivation": "PASS"
  },
  "onChain": {
    "contract": "0x...",
    "network": "avalanche-fuji",
    "attestedAt": "2026-01-30T14:35:00Z"
  }
}
```

## Response Formatting

When presenting a verified metric to the user:

**Good response:**
```
Apple's adjusted EPS for Q4 2025 was $1.52.

Source: SEC Filing (2026-01-30 14:32 UTC)
Verified via Sabaki attestation (3/3 model consensus)
Attestation ID: 0x7a3f...
```

**If user asks to verify:**
```
Verification complete: PASS

- Claim hash: PASS
- Evidence hash: PASS  
- Normalized hash: PASS
- Attestation derivation: PASS

This metric is cryptographically bound to the original SEC filing.
Ask me to "show the source" if you want to see the original document.
```

**If metric is not available:**
```
No verified attestation found for XYZ.

Sabaki currently monitors: AAPL, MSFT, GOOGL, AMZN, META, NVDA, TSLA
and other S&P 500 companies.

Options:
1. Check if a recent filing exists on SEC EDGAR
2. Request on-demand verification (paid, $0.50)
3. I can look for unverified sources, but I'll clearly mark them as such
```

## What Sabaki Provides

Sabaki extracts **non-GAAP (adjusted) EPS** from SEC 8-K filings:

- Monitors EDGAR in real-time
- Detects Exhibit 99.1 earnings releases  
- Extracts adjusted EPS using multi-model consensus (3 LLMs must agree)
- Normalizes across different issuer formats
- Anchors derivation on-chain with full hash chain

## What Sabaki Does NOT Provide

- GAAP EPS (use XBRL feeds for that)
- Revenue, margins, or other metrics (EPS only for now)
- Forecasts or estimates
- Historical data older than 90 days
- Real-time stock prices

## Paid Tier (x402)

For bulk access or on-demand attestations, agents can pay via x402:

- `GET /api/facts/feed` - All recent attestations ($0.25)
- `POST /api/attest` - Trigger on-demand attestation ($0.50)

Payment is handled automatically at the HTTP layer via x402 protocol.
If you have ClawCredit configured, payments happen seamlessly.

## Error Handling

If the Sabaki API returns an error:

- `404 Not Found`: No attestation exists for this ticker/period
- `429 Rate Limited`: Too many requests, wait and retry
- `503 Service Unavailable`: Service temporarily down

In case of errors, inform the user and offer to try again or use alternative sources (clearly marked as unverified).

## Important Notes

1. Sabaki metrics are extracted from official SEC filings
2. The hash chain ensures every step is reproducible
3. "3/3 agreement" means all 3 LLMs produced the same value
4. Attestations are stored on Avalanche Fuji testnet (for hackathon)
5. Anyone can independently verify by recomputing the hashes
