# Chainlink Usage in Sabaki

Sabaki uses **Chainlink Runtime Environment (CRE)** for decentralized LLM consensus and on-chain attestations. This document points to the specific code and explains how Chainlink is integrated.

## Repo Link to Chainlink Code

**Primary file:** [`sabaki-cre/sabaki-attest/main.ts`](sabaki-attest/main.ts)

**Invoked from:** [`sabaki-mcp-server/src/lib/cre.ts`](../sabaki-mcp-server/src/lib/cre.ts) (runs `cre workflow simulate` for attestations)

---

## How We Use Chainlink

### 1. CRE SDK

We use `@chainlink/cre-sdk` for the full workflow lifecycle:

```typescript
import {
  consensusMedianAggregation,
  handler,
  CronCapability,
  EVMClient,
  HTTPClient,
  HTTPCapability,
  getNetwork,
  type NodeRuntime,
  hexToBase64,
  Runner,
  type Runtime,
  TxStatus,
} from '@chainlink/cre-sdk'
```

- **`runInNodeMode`** — Each CRE node independently fetches the SEC filing, extracts an excerpt, runs an LLM council (3 models via OpenRouter), and returns a scalar `bigint` value.
- **`consensusMedianAggregation<bigint>()`** — Cross-node consensus: only the median scalar participates in the hash chain. LLM and HTTP outputs are never hashed directly.
- **`runtime.report()`** — CRE signs the attestation payload before chain write.
- **`EVMClient.writeReport()`** — Writes the signed report to our `AttestationRegistry` on Avalanche Fuji.

### 2. Pipeline Architecture

| Phase | Where | Chainlink usage |
|-------|-------|-----------------|
| **Per-node** | `extractValueFromFiling()` | `HTTPClient` fetches SEC filing; LLM calls return scalar; only scalar leaves node mode |
| **Cross-node** | `runInNodeMode(...).result()` | `consensusMedianAggregation<bigint>()` aggregates per-node outputs |
| **DON mode** | `buildPayloadAndWrite()` | All hashes derived from agreed value + static inputs (no nondeterministic data) |
| **Chain write** | `writeToChain()` | `EVMClient.writeReport()` sends CRE-signed payload to contract |

### 3. Key Code Locations

| Lines (approx) | File | What |
|----------------|------|------|
| 17–34 | `sabaki-attest/main.ts` | CRE SDK imports |
| 381–451 | `sabaki-attest/main.ts` | `extractValueFromFiling()` — per-node fetch + LLM council |
| 620–626 | `sabaki-attest/main.ts` | `runInNodeMode` + `consensusMedianAggregation` for cron trigger |
| 650–663 | `sabaki-attest/main.ts` | `runInNodeMode` + `consensusMedianAggregation` for HTTP trigger |
| 547–595 | `sabaki-attest/main.ts` | `writeToChain()` — `EVMClient.writeReport()` to Avalanche Fuji |
| 32–44 | `sabaki-mcp-server/src/lib/cre.ts` | Invokes `cre workflow simulate` with `--broadcast` for on-chain attestation |

### 4. Config

Workflow config lives in `sabaki-attest/config.staging.json` (models, agentId, attestationRegistryAddress, chain selector). CRE loads this when running with `--env staging`.

---

## Run Locally

```bash
# From project root
cd sabaki-cre
cre workflow simulate sabaki-attest \
  --target staging-settings \
  --env staging \
  --non-interactive \
  --trigger-index 0 \
  --http-payload '{"ticker":"AAPL","filingUrl":"https://www.sec.gov/Archives/edgar/data/320193/000032019325000007/a8-kex991q1202512282024.htm","periodId":"CY2025Q1","metricId":"non-gaap:revenue"}' \
  --broadcast
```

This runs the CRE workflow and, with `--broadcast`, submits the attestation to the AttestationRegistry on Avalanche Fuji.
