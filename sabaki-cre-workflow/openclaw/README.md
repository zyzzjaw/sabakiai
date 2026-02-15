# Sabaki Verified Metrics

**Verified financial metrics with cryptographic provenance. Prevent hallucinated numbers.**

## The Problem

AI agents frequently hallucinate financial metrics. When your agent says "Apple's EPS was $1.52", how do you know it's real?

Traditional sources:
- Yahoo Finance: No provenance, could be cached/stale
- Web scraping: Unreliable, format changes break it
- LLM memory: Often outdated or fabricated

## The Solution

Sabaki monitors SEC filings in real-time, extracts non-GAAP earnings using multi-model consensus, and anchors every derivation step on-chain.

When an agent uses Sabaki:

```
User: What's Apple's latest EPS?

Agent: Apple's adjusted EPS for Q4 2025 was $1.52.
       
       Source: SEC Filing (2026-01-30 14:32 UTC)
       Verified via Sabaki attestation (3/3 model consensus)
       Attestation ID: 0x7a3f...
```

Every number comes with proof.

## What Makes Sabaki Different

| Feature | Sabaki | Others |
|---------|--------|--------|
| Source | Official SEC filings | Scraped websites |
| Extraction | 3 LLMs must agree | Single model |
| Provenance | Full hash chain | None |
| Verification | Anyone can reproduce | Trust the provider |
| Latency | Minutes after filing | Hours/days |

## How It Works

1. **Monitor**: Sabaki watches SEC EDGAR for new 8-K filings
2. **Detect**: Identifies Exhibit 99.1 (earnings releases)
3. **Extract**: 3 LLMs independently extract adjusted EPS
4. **Verify**: Requires 2/3 agreement (usually 3/3)
5. **Attest**: Hash chain anchored on-chain
6. **Serve**: API returns verified values with provenance

## Installation

```bash
clawhub install sabaki-verified-metrics
```

## Usage

The skill automatically activates when you ask for financial metrics.

**Query metrics:**
> "What was Microsoft's EPS last quarter?"

**Verify attestation:**
> "Verify that Apple EPS number"

**Check coverage:**
> "Which companies does Sabaki cover?"

## Pricing

- **Tier 1 (Free)**: Query existing verified metrics
- **Tier 2 (Paid)**: On-demand attestations, bulk feeds

Paid features use x402 protocol. If you have ClawCredit, payments happen automatically.

## Coverage

Currently monitoring S&P 500 companies including:
AAPL, MSFT, GOOGL, AMZN, META, NVDA, TSLA, and more.

## Links

- Website: https://sabaki.ai
- Documentation: https://docs.sabaki.ai
- GitHub: https://github.com/sabakiai/sabaki-cre-workflow
- Contract (Fuji): [AttestationRegistry](https://testnet.snowtrace.io/address/0x...)

## Security

This skill only requires `web_fetch` permission. It does not:
- Execute shell commands
- Write files
- Access your browser
- Store credentials

## Support

Questions? Issues? 
- GitHub Issues: https://github.com/sabakiai/sabaki-cre-workflow/issues
- Twitter: @sabaki_ai
