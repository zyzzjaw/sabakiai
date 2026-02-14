# Sabaki Engineering PRD

Sabaki is a decentralized fact verification layer where ERC-8004 registered agents produce, verify, and challenge on-chain attestations. This PRD defines the complete implementation path from current state through production deployment.

---

## Section 0: Current State

### 0.1 What Works Today

```
SEC Atom Feed → bot_oracle.py → LLM Council → attestations.jsonl → SP500Oracle.sol (Fuji)
                                     │
                                     └──→ serve-feed.js → sabaki-ui
```

| Component | Status | File |
|-----------|--------|------|
| SEC 8-K detection | ✅ | `bot_oracle.py` |
| Exhibit 99.1 ingestion | ✅ | `attest_sec_companyfacts.py` |
| Multi-model extraction (2-of-3) | ✅ | `attest_sec_companyfacts.py` |
| Period labeling heuristic | ✅ | `bot_oracle.py::infer_quarter_year_from_iso` |
| Evidence + URL hashing | ✅ | `attest_sec_companyfacts.py::compute_evidence_artifacts` |
| On-chain posting | ✅ | `attest_onchain.py` → `SP500Oracle.sol` |
| Polymarket tracking | ✅ | `pm_watcher.py`, `pm_scrape_resolver.py` |
| Feed server | ✅ | `serve-feed.js` |
| Production UI | ✅ | `sabaki-ui/`, S3 + CloudFront |
| x402 payment rails | ✅ | `x402-starter-kit/` |

### 0.2 What Does Not Work Yet

| Component | Status | Blocker |
|-----------|--------|---------|
| Prover identity (ERC-8004) | 🚧 | Registration exists, not wired to attestations |
| Prompt template logging | ❌ | Prompts not versioned or hashed |
| Model response logging | ❌ | Full responses not stored |
| Content snapshotting | ❌ | No frozen evidence bytes |
| Challenge window | ❌ | Attestations finalize immediately |
| Staking / bonds | ❌ | No economic skin in game |
| Dispute resolution | ❌ | No challenge mechanism |
| Jury | ❌ | No human fallback |

### 0.3 Existing Codebase Map

```
/home/dude/oracle/
├── bot_oracle.py                 # Main extraction bot
├── attest_sec_companyfacts.py    # LLM extraction logic
├── attest_onchain.py             # Posts to SP500Oracle.sol
├── verify_attestation.py         # Basic hash verification
├── pm_watcher.py                 # Polymarket target tracking
├── pm_scrape_resolver.py         # Polymarket outcome scraper
├── serve-feed.js                 # Feed API server
├── attestations.jsonl            # Append-only ledger
├── pm_targets.json               # Polymarket target cache
├── bot_config.json               # Ticker list
├── sabaki-ui/                    # React frontend
├── x402-starter-kit/             # x402 payment integration
│   └── scripts/register_agent.mjs  # ERC-8004 registration helper
└── contracts/                    # (to be created)
```

---

## Section 1: Prover Agent Architecture

### 1.1 ERC-8004 Prover Identity Model

Every attestation is attributable to an on-chain prover identity. The prover is an ERC-8004 registered agent.

```
┌─────────────────────────────────────────────────────────────────┐
│                     ERC-8004 Registry                            │
│                                                                  │
│  tokenId: 42                                                     │
│  owner: 0xProverWallet                                           │
│  tokenURI: ipfs://QmProverMetadata                               │
│      │                                                           │
│      ├── name: "Sabaki SEC Prover"                               │
│      ├── description: "Autonomous EPS attestation agent"         │
│      ├── capabilities: ["sec-8k", "earnings", "non-gaap-eps"]    │
│      ├── version: "1.0.0"                                        │
│      └── operator: "0xOperatorMultisig"                          │
└─────────────────────────────────────────────────────────────────┘
```

The prover wallet signs attestation proposals. The `proverAgentId` (token ID) is recorded on-chain with every attestation, creating an immutable link between the claim and the identity that made it.

### 1.2 Prover Runtime Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                     Prover Agent Runtime                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  ┌──────────────┐   ┌──────────────┐   ┌──────────────┐         │
│  │  Scheduler   │   │  Watcher     │   │  Keystore    │         │
│  │  (cron)      │   │  (SEC Atom)  │   │  (env/KMS)   │         │
│  └──────┬───────┘   └──────┬───────┘   └──────┬───────┘         │
│         │                  │                  │                  │
│         ▼                  ▼                  ▼                  │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │                    Prover Core                            │   │
│  │                                                           │   │
│  │  1. Fetch + Snapshot                                      │   │
│  │     └── Store raw bytes → logs/snapshots/                 │   │
│  │     └── Compute contentSnapshotHash                       │   │
│  │                                                           │   │
│  │  2. Normalize + Extract                                   │   │
│  │     └── Frozen normalization algorithm                    │   │
│  │     └── Compute normalizedContentHash                     │   │
│  │     └── Extract excerpt with byte offsets                 │   │
│  │                                                           │   │
│  │  3. LLM Council                                           │   │
│  │     └── Load versioned prompt template                    │   │
│  │     └── Query 3 models (temperature=0)                    │   │
│  │     └── Require 2-of-3 agreement                          │   │
│  │     └── Store full responses → logs/responses/            │   │
│  │                                                           │   │
│  │  4. Hash Assembly                                         │   │
│  │     └── claimHash = f(ticker, period, metric, value)      │   │
│  │     └── evidenceHash = f(url, snapshot, excerpt)          │   │
│  │     └── attestationId = f(claim, evidence, prompt, resp)  │   │
│  │                                                           │   │
│  │  5. Artifact Upload                                       │   │
│  │     └── Snapshot → S3/IPFS                                │   │
│  │     └── Response logs → S3/IPFS                           │   │
│  │                                                           │   │
│  │  6. On-Chain Proposal                                     │   │
│  │     └── Sign with prover wallet                           │   │
│  │     └── AttestationRegistry.propose(..., proverAgentId)   │   │
│  │     └── Deposit bond (Phase 2+)                           │   │
│  └───────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌──────────────┐   ┌──────────────┐   ┌──────────────┐         │
│  │  Ledger      │   │  Artifact    │   │  Monitor     │         │
│  │  (JSONL)     │   │  Store       │   │  (health)    │         │
│  └──────────────┘   └──────────────┘   └──────────────┘         │
└─────────────────────────────────────────────────────────────────┘
```

### 1.3 Key Management

| Mode | Description | Use Case |
|------|-------------|----------|
| Direct custody | Private key in environment variable | Dev/testnet |
| Delegated signing | Controller key authorized by owner | Production |
| Session keys | Ephemeral keys with time/scope limits | High-security |

For Phase 1, direct custody is acceptable. Phase 2+ should use delegated signing with operator multisig as fallback.

---

## Section 2: Attestation Object Schema

### 2.1 Full Attestation Schema (v1)

```json
{
  "version": "1.0.0",
  "status": "proposed | finalized | challenged | rejected",
  
  "claim": {
    "ticker": "AAPL",
    "periodId": "CY2025Q1",
    "metricId": "non-gaap:EPS",
    "value": "1.520000",
    "unit": "USD/share"
  },
  
  "prover": {
    "agentId": "42",
    "agentAddress": "0x...",
    "proverVersion": "sabaki-prover/1.0.0"
  },
  
  "evidence": {
    "sourceUrl": "https://sec.gov/...",
    "contentSnapshotHash": "0x...",
    "normalizedContentHash": "0x...",
    "excerpt": { "start": 1234, "end": 1567 },
    "excerptHash": "0x...",
    "observedAt": "2025-01-15T12:00:00Z"
  },
  
  "extraction": {
    "promptTemplateHash": "0x...",
    "responseHash": "0x...",
    "modelId": "google/gemini-2.5-flash-preview-09-2025",
    "modelAgreement": { "agreed": 2, "total": 3 }
  },
  
  "pointers": {
    "snapshotUri": "s3://sabaki-evidence/snapshots/abc123",
    "responseUri": "s3://sabaki-evidence/responses/abc123",
    "promptTemplateUri": "ipfs://QmPromptTemplate"
  },
  
  "timing": {
    "proposedAt": "2025-01-15T12:05:00Z",
    "challengeDeadline": "2025-01-15T18:05:00Z",
    "finalizedAt": null
  },
  
  "hashes": {
    "attestationId": "0x...",
    "claimHash": "0x...",
    "evidenceHash": "0x..."
  }
}
```

### 2.2 Hash Derivations

**Claim hash (canonical, frozen):**
```
claimHash = keccak256(abi.encode(
  keccak256(bytes(ticker)),
  keccak256(bytes(periodId)),
  keccak256(bytes(metricId)),
  keccak256(bytes(valueFixed6)),
  keccak256(bytes(unit))
))
```

Rules:
```
ticker: uppercase, no whitespace
periodId: CY{YYYY}Q{N} format
metricId: lowercase with colons (non-gaap:EPS)
valueFixed6: 6 decimal places, no trailing zeros except required
unit: lowercase
```

**Evidence hash:**
```
evidenceHash = keccak256(abi.encode(
  keccak256(bytes(sourceUrl)),
  contentSnapshotHash,
  normalizedContentHash,
  excerptHash
))
```

**Attestation ID:**
```
attestationId = keccak256(abi.encode(
  claimHash,
  evidenceHash,
  promptTemplateHash,
  responseHash
))
```

### 2.3 Snapshot Specification

**Definition:** Snapshot = final HTTP response body bytes after decompression, with no mutation.

| Include | Exclude |
|---------|---------|
| Response body after gzip/deflate decompression | HTTP headers |
| Full assembled body (not chunked) | Redirect responses (follow; store final) |
| Exact bytes post-decompression | No byte-level stripping |

**Hash:**
```
contentSnapshotHash = keccak256(bodyBytes)
```

**Metadata stored separately (not hashed):**
```
finalUrl, statusCode, contentType, fetchedAt, redirectChain
```

### 2.4 Normalization Specification

**Byte → text decoding:**
1. Use charset from Content-Type header if present
2. Else detect BOM
3. Else UTF-8 with replacement

**HTML parse engine (frozen):** BeautifulSoup + lxml

**Extraction algorithm:**
1. Parse HTML using frozen engine
2. Remove `<script>` and `<style>` tags
3. Extract text via `get_text(separator=' ', strip=True)`
4. Unicode NFC normalize
5. Remove null characters
6. Collapse whitespace to single space
7. Trim leading/trailing whitespace

**Hash:**
```
normalizedContentHash = keccak256(normalizedText.encode('utf-8'))
```

### 2.5 Excerpt Specification

**Definition:** Excerpt = slice of normalizedText by character offsets `[start, end)`.

```
excerptHash = keccak256(excerptText.encode('utf-8'))
```

The parser must output offsets relative to normalizedText produced by the frozen normalization algorithm.

---

## Section 3: Milestone 1 — Make Attestations Verifiable

**Timeline:** January 6 – March 14, 2026 (10 weeks)
**Budget:** $18,000

### 3.1 Prompt Template Registry

**Objective:** Publish and hash prompt templates so extraction is verifiable.

**Tasks:**

3.1.1 Create `prompts/` directory structure
```
prompts/
├── non_gaap_eps_v1.json
├── consensus_eps_v1.json
└── manifest.json
```

3.1.2 Define template schema
```json
{
  "id": "non_gaap_eps_v1",
  "version": "1.0.0",
  "system": "You are extracting financial data...",
  "user_template": "Document:\n{{document_excerpt}}\n\nExtract..."
}
```

3.1.3 Implement `lib/prompts.py`
```
load_template(template_id) -> dict
hash_template(template_json) -> bytes32
render_prompt(template, variables) -> str
```

3.1.4 Modify `attest_sec_companyfacts.py` to use template registry

3.1.5 Store `promptTemplateHash` in attestation record

3.1.6 Publish templates to IPFS with pinning

**Output:** Prompts are versioned, hashed, and publicly verifiable.

---

### 3.2 Content Snapshotting

**Objective:** Store raw evidence bytes so extraction can be replayed.

**Tasks:**

3.2.1 Create `logs/snapshots/` directory structure

3.2.2 Modify evidence fetching in `attest_sec_companyfacts.py`
```
snapshot_id = uuid4()
snapshot_path = logs/snapshots/{snapshot_id}.bin
write(snapshot_path, response_body_bytes)
contentSnapshotHash = keccak256(response_body_bytes)
```

3.2.3 Store snapshot metadata
```json
{
  "snapshotId": "abc123",
  "finalUrl": "https://...",
  "statusCode": 200,
  "contentType": "text/html; charset=utf-8",
  "fetchedAt": "2025-01-15T12:00:00Z",
  "redirectChain": [],
  "contentSnapshotHash": "0x...",
  "sizeBytes": 45678
}
```

3.2.4 Implement upload to S3 (production) or local storage (dev)

3.2.5 Add `snapshotUri` to attestation record

**Output:** Every attestation has frozen evidence bytes that can be retrieved and verified.

---

### 3.3 Full Response Logging

**Objective:** Log raw model responses so parsing is verifiable.

**Tasks:**

3.3.1 Create `logs/responses/` directory structure

3.3.2 Modify `openrouter_json()` to return full response
```python
def openrouter_json(prompt, model_id):
    response = requests.post(...)
    full_response = response.json()
    return {
        "raw_output": full_response["choices"][0]["message"]["content"],
        "model_id": model_id,
        "model_version": full_response.get("model_version"),
        "usage": full_response.get("usage"),
        "timestamp": datetime.utcnow().isoformat()
    }
```

3.3.3 Store response log
```
response_id = uuid4()
response_path = logs/responses/{response_id}.json
write(response_path, response_log)
responseHash = keccak256(raw_output.encode('utf-8'))
```

3.3.4 Extend attestation record with:
```
responseHash, modelId, modelVersion, responseUri
```

3.3.5 Implement upload to S3

**Output:** Full model responses are stored and hashable for verification.

---

### 3.4 Attestation Schema Implementation

**Objective:** Implement the v1 attestation schema in code.

**Tasks:**

3.4.1 Create `lib/schema.py`
```python
@dataclass
class ClaimV1:
    ticker: str
    periodId: str
    metricId: str
    value: str  # Fixed-point 6 decimals
    unit: str

@dataclass
class ProverV1:
    agentId: str
    agentAddress: str
    proverVersion: str

@dataclass
class EvidenceV1:
    sourceUrl: str
    contentSnapshotHash: bytes
    normalizedContentHash: bytes
    excerpt: Tuple[int, int]
    excerptHash: bytes
    observedAt: str

@dataclass
class ExtractionV1:
    promptTemplateHash: bytes
    responseHash: bytes
    modelId: str
    modelAgreement: Tuple[int, int]

@dataclass
class AttestationV1:
    version: str
    status: str
    claim: ClaimV1
    prover: ProverV1
    evidence: EvidenceV1
    extraction: ExtractionV1
    pointers: dict
    timing: dict
    hashes: dict
```

3.4.2 Implement hash functions
```python
def compute_claim_hash(claim: ClaimV1) -> bytes:
    ...

def compute_evidence_hash(evidence: EvidenceV1) -> bytes:
    ...

def compute_attestation_id(claim_hash, evidence_hash, prompt_hash, response_hash) -> bytes:
    ...
```

3.4.3 Add JSON serialization/deserialization

3.4.4 Migrate `bot_oracle.py` to emit v1 schema

3.4.5 Update `attestations.jsonl` format

**Output:** Attestation schema is formalized and consistent between off-chain and on-chain.

---

### 3.5 AttestationRegistry Contract

**Objective:** On-chain state machine for propose → challenge → finalize.

**Contract:** `contracts/AttestationRegistry.sol`

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

enum Status { None, Proposed, Challenged, Finalized, Rejected }

struct Attestation {
    bytes32 attestationId;
    bytes32 claimHash;
    bytes32 evidenceHash;
    bytes32 promptTemplateHash;
    bytes32 responseHash;
    address proposer;
    uint256 proverAgentId;
    uint256 proposedAt;
    uint256 challengeDeadline;
    Status status;
}

struct Challenge {
    address challenger;
    uint256 bond;
    bytes32 reasonHash;
    uint8 code;
    uint256 challengedAt;
}

contract AttestationRegistry {
    uint256 public constant CHALLENGE_WINDOW = 6 hours;
    uint256 public minChallengeBond = 0.1 ether;  // AVAX
    
    address public erc8004Registry;
    
    mapping(bytes32 => Attestation) public attestations;
    mapping(bytes32 => Challenge) public challenges;
    
    event AttestationProposed(
        bytes32 indexed claimHash,
        bytes32 attestationId,
        address proposer,
        uint256 proverAgentId,
        uint256 challengeDeadline
    );
    event AttestationChallenged(bytes32 indexed claimHash, address challenger, bytes32 reasonHash, uint8 code);
    event AttestationFinalized(bytes32 indexed claimHash, bytes32 attestationId);
    event AttestationRejected(bytes32 indexed claimHash, bytes32 attestationId);
    
    function propose(
        bytes32 claimHash,
        bytes32 evidenceHash,
        bytes32 promptTemplateHash,
        bytes32 responseHash,
        uint256 proverAgentId
    ) external {
        require(attestations[claimHash].status == Status.None, "exists");
        require(isAuthorizedProver(msg.sender, proverAgentId), "unauthorized");
        
        bytes32 attestationId = keccak256(abi.encode(
            claimHash, evidenceHash, promptTemplateHash, responseHash
        ));
        
        attestations[claimHash] = Attestation({
            attestationId: attestationId,
            claimHash: claimHash,
            evidenceHash: evidenceHash,
            promptTemplateHash: promptTemplateHash,
            responseHash: responseHash,
            proposer: msg.sender,
            proverAgentId: proverAgentId,
            proposedAt: block.timestamp,
            challengeDeadline: block.timestamp + CHALLENGE_WINDOW,
            status: Status.Proposed
        });
        
        emit AttestationProposed(claimHash, attestationId, msg.sender, proverAgentId, block.timestamp + CHALLENGE_WINDOW);
    }
    
    function challenge(bytes32 claimHash, bytes32 reasonHash, uint8 code) external payable {
        require(msg.value >= minChallengeBond, "insufficient bond");
        require(attestations[claimHash].status == Status.Proposed, "not proposed");
        require(block.timestamp < attestations[claimHash].challengeDeadline, "window closed");
        
        challenges[claimHash] = Challenge({
            challenger: msg.sender,
            bond: msg.value,
            reasonHash: reasonHash,
            code: code,
            challengedAt: block.timestamp
        });
        
        attestations[claimHash].status = Status.Challenged;
        emit AttestationChallenged(claimHash, msg.sender, reasonHash, code);
    }
    
    function finalize(bytes32 claimHash) external {
        Attestation storage att = attestations[claimHash];
        require(att.status == Status.Proposed, "not proposed");
        require(block.timestamp >= att.challengeDeadline, "window open");
        
        att.status = Status.Finalized;
        emit AttestationFinalized(claimHash, att.attestationId);
    }
    
    // Phase 1: admin-only resolution
    function resolveChallenge(bytes32 claimHash, bool upheld) external onlyOwner {
        Attestation storage att = attestations[claimHash];
        require(att.status == Status.Challenged, "not challenged");
        
        Challenge storage ch = challenges[claimHash];
        
        if (upheld) {
            att.status = Status.Rejected;
            payable(ch.challenger).transfer(ch.bond);
            emit AttestationRejected(claimHash, att.attestationId);
        } else {
            att.status = Status.Finalized;
            // Bond forfeited to treasury
            emit AttestationFinalized(claimHash, att.attestationId);
        }
    }
    
    function isAuthorizedProver(address caller, uint256 agentId) internal view returns (bool) {
        // Check ERC-8004 registry: caller is owner or controller of agentId
        // Implementation depends on ERC-8004 interface
        return true; // Placeholder
    }
}
```

**Tasks:**

3.5.1 Write `AttestationRegistry.sol` with propose/challenge/finalize

3.5.2 Add ERC-8004 registry integration for prover authorization

3.5.3 Implement challenge window (6 hours default)

3.5.4 Add admin resolveChallenge for Phase 1

3.5.5 Write Foundry unit tests for all state transitions

3.5.6 Deploy to Fuji

**Output:** Attestations enter challenge window before finalization, with ERC-8004 prover attribution.

---

### 3.6 ERC-8004 Prover Integration

**Objective:** Wire prover identity into attestation flow.

**Tasks:**

3.6.1 Add ERC-8004 registry address to contract constructor

3.6.2 Implement `isAuthorizedProver()` lookup
```solidity
function isAuthorizedProver(address caller, uint256 agentId) internal view returns (bool) {
    IERC8004 registry = IERC8004(erc8004Registry);
    address owner = registry.ownerOf(agentId);
    address controller = registry.controllerOf(agentId);
    return caller == owner || caller == controller;
}
```

3.6.3 Extend `register_agent.mjs` with utility functions
```javascript
async function getAgentId(address) { ... }
async function isAuthorized(address, agentId) { ... }
```

3.6.4 Modify `attest_onchain.py` to include proverAgentId in proposal

3.6.5 Add prover fields to attestation schema

**Output:** Every attestation is attributable to a registered agent identity.

---

### 3.7 Update Posting Pipeline

**Objective:** Post attestations to new registry with full audit data.

**Tasks:**

3.7.1 Modify `attest_onchain.py`
```python
def post_attestation(attestation: AttestationV1, prover_agent_id: int):
    claim_hash = compute_claim_hash(attestation.claim)
    evidence_hash = compute_evidence_hash(attestation.evidence)
    
    tx = registry.propose(
        claim_hash,
        evidence_hash,
        attestation.extraction.promptTemplateHash,
        attestation.extraction.responseHash,
        prover_agent_id
    )
    
    return tx.hash
```

3.7.2 Update `attestations.jsonl` to record:
```
proposedAt, challengeDeadline, proverAgentId, txHash
```

3.7.3 Create `finalize_attestations.py` script
```python
def finalize_pending():
    for att in get_pending_attestations():
        if now() >= att.challengeDeadline:
            registry.finalize(att.claimHash)
```

3.7.4 Add finalization to bot cron loop

**Output:** Full pipeline posts to new registry with all hashes and prover identity.

---

### 3.8 Verification CLI

**Objective:** Anyone can verify an attestation independently.

**Script:** `verify_full.py`

```python
def verify_attestation(attestation_id: str) -> VerificationResult:
    # 1. Load attestation from ledger or chain
    att = load_attestation(attestation_id)
    
    # 2. Load snapshot from storage
    snapshot_bytes = load_snapshot(att.pointers.snapshotUri)
    
    # 3. Verify contentSnapshotHash
    computed_snapshot_hash = keccak256(snapshot_bytes)
    assert computed_snapshot_hash == att.evidence.contentSnapshotHash
    
    # 4. Normalize and verify normalizedContentHash
    normalized_text = normalize(snapshot_bytes)
    computed_normalized_hash = keccak256(normalized_text.encode('utf-8'))
    assert computed_normalized_hash == att.evidence.normalizedContentHash
    
    # 5. Verify excerptHash
    excerpt = normalized_text[att.evidence.excerpt.start:att.evidence.excerpt.end]
    computed_excerpt_hash = keccak256(excerpt.encode('utf-8'))
    assert computed_excerpt_hash == att.evidence.excerptHash
    
    # 6. Load and verify prompt template
    template = load_template(att.pointers.promptTemplateUri)
    computed_prompt_hash = hash_template(template)
    assert computed_prompt_hash == att.extraction.promptTemplateHash
    
    # 7. Load and verify response
    response = load_response(att.pointers.responseUri)
    computed_response_hash = keccak256(response.raw_output.encode('utf-8'))
    assert computed_response_hash == att.extraction.responseHash
    
    # 8. Re-run parsing on logged response (not model)
    parsed_value = parse_eps(response.raw_output)
    assert parsed_value == att.claim.value
    
    # 9. Verify on-chain state
    chain_att = registry.attestations(att.hashes.claimHash)
    assert chain_att.attestationId == att.hashes.attestationId
    assert chain_att.evidenceHash == att.hashes.evidenceHash
    
    return VerificationResult(passed=True, ...)
```

**Tasks:**

3.8.1 Implement snapshot loading (local + S3)

3.8.2 Implement normalization verification

3.8.3 Implement prompt template verification

3.8.4 Implement response verification

3.8.5 Implement parsing replay

3.8.6 Implement on-chain state verification

3.8.7 Add detailed PASS/FAIL output with diagnostics

**Output:** CLI produces clear verification report for any attestation.

---

### 3.9 Feed & UI Updates

**Objective:** Surface attestation status and prover identity in UI.

**Tasks:**

3.9.1 Update `serve-feed.js`
```javascript
// Add to /feed response
{
  status: "proposed" | "finalized" | "challenged" | "rejected",
  challengeDeadline: "2025-01-15T18:05:00Z",
  prover: {
    agentId: "42",
    agentAddress: "0x..."
  }
}
```

3.9.2 Update `sabaki-ui` Dashboard
```
- Add status badge: "Proposed (5h 32m)" / "Finalized" / "Challenged"
- Add countdown timer for challenge deadline
- Add prover link: "Prover: Agent #42"
```

3.9.3 Add "Verify" button that links to verification endpoint

3.9.4 Add prover info tooltip showing agent metadata

**Output:** UI displays attestation status, prover identity, and verification links.

---

### 3.10 Milestone 1 Success Criteria

```
[ ] Attestation schema v1 implemented with all hash fields
[ ] Prompt templates versioned, hashed, published to IPFS
[ ] Content snapshots stored and retrievable
[ ] Model responses logged with full audit data
[ ] AttestationRegistry.sol deployed on Fuji
[ ] Prover authorization via ERC-8004 working
[ ] Verification CLI produces PASS/FAIL for any attestation
[ ] UI shows status, countdown, prover identity
[ ] 100+ attestations proposed on Fuji with full audit data
[ ] 50+ attestations finalized through challenge window
```

---

## Section 4: Milestone 2 — Track Prover Reputation

**Timeline:** March 17 – May 2, 2026 (7 weeks)
**Budget:** $17,000

### 4.1 Staked Proposals

**Objective:** Proposers deposit bond when submitting attestations.

**STRETCH: Token Economics**

The specific token (SBK vs AVAX), bond amounts, and slash percentages require deeper analysis based on:
- Expected attestation volume
- Cost of false attestation (market impact)
- Barrier to entry for new provers
- Relationship to juror stake ratios

For Phase 2, use simple AVAX bonds with configurable amounts. Token design is Phase 3+.

**Tasks:**

4.1.1 Add proposer bond to `AttestationRegistry.propose()`
```solidity
uint256 public proposerBondAmount = 0.5 ether;

function propose(...) external payable {
    require(msg.value >= proposerBondAmount, "insufficient bond");
    // Store bond with attestation
}
```

4.1.2 Implement bond refund on finalization
```solidity
function finalize(bytes32 claimHash) external {
    // ... existing logic ...
    payable(att.proposer).transfer(proposerBondAmount);
}
```

4.1.3 Implement bond slash on rejection
```solidity
function resolveChallenge(bytes32 claimHash, bool upheld) external onlyOwner {
    if (upheld) {
        // Slash proposer bond to treasury or challenger
    }
}
```

4.1.4 Update `attest_onchain.py` to send bond with proposal

4.1.5 Write Foundry tests for bond lifecycle

**Output:** Proposers stake AVAX when proposing; bond returned on finalization, slashed on rejection.

---

### 4.2 Track Record Indexer

**Objective:** Compute reliability metrics from on-chain events.

**Metrics per proverAgentId:**
```
reliability: finalized / proposed
rejection_rate: rejected / proposed
challenge_rate: challenged / proposed
procedural_uphold_rate: procedural_upheld / procedural_challenged
throughput: proposals per day
coverage: distinct (ticker, metric) pairs
```

**Tasks:**

4.2.1 Create `indexer/` directory
```
indexer/
├── src/
│   ├── events.ts      # Event parsing
│   ├── metrics.ts     # Metric computation
│   ├── store.ts       # Database layer
│   └── api.ts         # REST endpoints
├── schema.sql         # SQLite/Postgres schema
└── package.json
```

4.2.2 Implement event listener for AttestationRegistry
```typescript
registry.on("AttestationProposed", (claimHash, attestationId, proposer, proverAgentId, deadline) => {
    store.recordProposal(proverAgentId, claimHash, attestationId);
});

registry.on("AttestationFinalized", (claimHash, attestationId) => {
    store.recordFinalization(claimHash);
});

registry.on("AttestationChallenged", (claimHash, challenger, reasonHash, code) => {
    store.recordChallenge(claimHash, code);
});

registry.on("AttestationRejected", (claimHash, attestationId) => {
    store.recordRejection(claimHash);
});
```

4.2.3 Implement metric computation
```typescript
function computeMetrics(proverAgentId: number): ProverMetrics {
    const proposals = store.getProposals(proverAgentId);
    const finalized = proposals.filter(p => p.status === "finalized");
    const rejected = proposals.filter(p => p.status === "rejected");
    const challenged = proposals.filter(p => p.wasChallenge);
    
    return {
        reliability: finalized.length / proposals.length,
        rejectionRate: rejected.length / proposals.length,
        challengeRate: challenged.length / proposals.length,
        throughput: proposals.length / daysSinceFirst(proposals),
        coverage: countDistinct(proposals, p => `${p.ticker}:${p.metricId}`)
    };
}
```

4.2.4 Expose REST API
```
GET /api/provers/:agentId/metrics
GET /api/provers/leaderboard?sortBy=reliability&limit=20
GET /api/provers/:agentId/history?limit=50
```

4.2.5 Deploy indexer service

**Output:** Per-agent reliability metrics computed from on-chain events, exposed via API.

---

### 4.3 Agent Profile UI

**Objective:** Display prover track record in UI.

**Tasks:**

4.3.1 Create `/agents/[id]` page
```
┌─────────────────────────────────────────────────────────────────┐
│  Agent #42: Sabaki SEC Prover                                    │
│  Address: 0x1234...5678                                          │
│  Registered: 2025-01-15                                          │
├─────────────────────────────────────────────────────────────────┤
│  Reliability: 98.5%   |   Proposals: 147   |   Challenges: 2    │
│  Coverage: 45 tickers  |   Throughput: 3.2/day                  │
├─────────────────────────────────────────────────────────────────┤
│  Recent Attestations:                                            │
│  ┌────────┬──────────┬─────────┬────────────┬─────────┐         │
│  │ Ticker │ Period   │ Value   │ Status     │ Date    │         │
│  ├────────┼──────────┼─────────┼────────────┼─────────┤         │
│  │ AAPL   │ CY2025Q1 │ 1.52    │ Finalized  │ Jan 15  │         │
│  │ MSFT   │ CY2025Q1 │ 2.94    │ Proposed   │ Jan 14  │         │
│  └────────┴──────────┴─────────┴────────────┴─────────┘         │
└─────────────────────────────────────────────────────────────────┘
```

4.3.2 Create leaderboard page
```
┌─────────────────────────────────────────────────────────────────┐
│  Prover Leaderboard                                              │
│  Sort by: [Reliability ▾]  [Proposals ▾]  [Coverage ▾]          │
├─────────────────────────────────────────────────────────────────┤
│  #1  Agent #42   98.5% reliability   147 proposals   45 tickers │
│  #2  Agent #77   95.2% reliability   89 proposals    32 tickers │
│  #3  Agent #103  87.1% reliability   23 proposals    12 tickers │
└─────────────────────────────────────────────────────────────────┘
```

4.3.3 Add prover link to attestation cards

4.3.4 Add prover filter to attestation list

**Output:** UI shows agent profiles with track record and leaderboard.

---

### 4.4 Multi-Prover Testing

**Objective:** Deploy and run multiple independent prover agents.

**Tasks:**

4.4.1 Register 3 distinct ERC-8004 agents

4.4.2 Configure separate wallets and keys for each

4.4.3 Run parallel prover instances with different configs

4.4.4 Verify independent proposal streams

4.4.5 Verify track record differentiation

**Output:** Multiple independent provers posting attestations with separate track records.

---

### 4.5 Milestone 2 Success Criteria

```
[ ] Proposer bonds required for attestation submission
[ ] Bond refunded on finalization, slashed on rejection
[ ] Track record indexer computing per-agent metrics
[ ] REST API exposing prover metrics and history
[ ] Agent profile pages in UI
[ ] Leaderboard page ranking provers
[ ] 3+ distinct prover agents posting attestations
[ ] 10+ bonded proposals processed
[ ] 5+ challenges processed end-to-end
```

---

## Section 5: Milestone 3 — Handle Disputes Fairly

**Timeline:** May 5 – June 20, 2026 (7 weeks)
**Budget:** $18,000

### 5.1 Procedural vs Semantic Challenge Routing

**Objective:** Auto-resolve procedural disputes; escalate semantic disputes.

**Procedural challenges (auto-resolvable):**
```
CODE_HASH_MISMATCH = 0      // contentSnapshotHash doesn't match stored snapshot
CODE_PARSE_MISMATCH = 1     // Parsed value doesn't match logged response
CODE_SCHEMA_VIOLATION = 2   // Missing required fields
CODE_EXCERPT_MISMATCH = 3   // excerptHash doesn't match excerpt slice
```

**Semantic challenges (jury-required):**
```
CODE_SEMANTIC = 255         // "The excerpt implies X not Y"
```

**Tasks:**

5.1.1 Add challenge code enum to contract

5.1.2 Implement procedural verification on-chain
```solidity
function verifyProcedural(bytes32 claimHash, bytes calldata proof) external returns (bool) {
    Challenge storage ch = challenges[claimHash];
    
    if (ch.code == CODE_HASH_MISMATCH) {
        // Verify contentSnapshotHash against provided snapshot
        bytes32 computedHash = keccak256(proof);
        return computedHash != attestations[claimHash].evidenceHash;
    }
    // ... other codes
}
```

5.1.3 Implement auto-resolution for procedural challenges
```solidity
function resolveProcedural(bytes32 claimHash, bytes calldata proof) external {
    require(challenges[claimHash].code < CODE_SEMANTIC, "not procedural");
    
    bool valid = verifyProcedural(claimHash, proof);
    if (valid) {
        // Challenge upheld
        attestations[claimHash].status = Status.Rejected;
        payable(challenges[claimHash].challenger).transfer(challenges[claimHash].bond);
    } else {
        // Challenge rejected
        attestations[claimHash].status = Status.Finalized;
        // Bond forfeited
    }
}
```

5.1.4 Route semantic challenges to pending jury queue

**Output:** Procedural challenges resolve automatically; semantic challenges queue for jury.

---

### 5.2 Grief-Resistance Rules

**Objective:** Prevent spam challenges that delay finality.

**STRETCH: Grief-Resistance Parameter Tuning**

Optimal values for escalating bonds, concurrent limits, and cooldowns depend on:
- Observed challenge patterns
- Attack cost analysis
- Market conditions for time-sensitive attestations

Initial conservative values; tune based on testnet data.

**Rules:**

| Rule | Implementation |
|------|----------------|
| Escalating bonds | Challenge bond doubles for each active challenge by same address |
| Max concurrent | Address limited to 5 active challenges |
| Per-claim single | Only first challenge locks claim; others emit events only |
| Repeat offender | Addresses with >3 rejected challenges in 30 days require 2x bond |

**Tasks:**

5.2.1 Add challenger state tracking
```solidity
struct ChallengerState {
    uint256 activeChallenges;
    uint256 rejectedChallenges30d;
    uint256 lastRejectedAt;
}

mapping(address => ChallengerState) public challengerStates;
```

5.2.2 Implement escalating bond calculation
```solidity
function requiredBond(address challenger) public view returns (uint256) {
    ChallengerState storage state = challengerStates[challenger];
    uint256 base = minChallengeBond;
    
    // Escalate for active challenges
    base = base * (2 ** state.activeChallenges);
    
    // Penalty for repeat offenders
    if (state.rejectedChallenges30d > 3) {
        base = base * 2;
    }
    
    return base;
}
```

5.2.3 Implement concurrent limit check
```solidity
function challenge(...) external payable {
    require(challengerStates[msg.sender].activeChallenges < 5, "too many active");
    // ...
}
```

5.2.4 Implement supporting flag events
```solidity
event ProceduralFlagged(bytes32 claimHash, address flagger, bytes32 reasonHash, uint8 code);

function flagProcedural(bytes32 claimHash, bytes32 reasonHash, uint8 code) external {
    require(attestations[claimHash].status == Status.Challenged, "must be challenged");
    require(code < CODE_SEMANTIC, "must be procedural");
    emit ProceduralFlagged(claimHash, msg.sender, reasonHash, code);
}
```

5.2.5 Write Foundry tests for edge cases

**Output:** Grief-resistance rules prevent spam while allowing legitimate challenges.

---

### 5.3 Challenge Resolution Flow

**Objective:** Complete the procedural dispute resolution path.

**Tasks:**

5.3.1 Implement verification proof format
```solidity
struct ProceduralProof {
    bytes snapshot;           // For hash verification
    bytes response;           // For parse verification
    bytes parsedValue;        // Expected parsed output
}
```

5.3.2 Implement on-chain verification for each code

5.3.3 Add resolution events
```solidity
event ChallengeResolved(bytes32 indexed claimHash, bool upheld, uint8 code);
```

5.3.4 Implement bond distribution
```
Upheld: challenger gets own bond + proposer bond
Rejected: proposer gets own bond + challenger bond
```

5.3.5 Update challenger state tracking on resolution

5.3.6 Write integration tests for full flow

**Output:** Procedural challenges resolve automatically with correct bond distribution.

---

### 5.4 Milestone 3 Success Criteria

```
[ ] Challenge code enum implemented
[ ] Procedural verification on-chain
[ ] Auto-resolution for procedural challenges
[ ] Semantic challenges routed to jury queue
[ ] Escalating bond calculation working
[ ] Concurrent challenge limits enforced
[ ] Supporting flag events for secondary challenges
[ ] 10+ procedural disputes resolved automatically
[ ] 3+ semantic disputes flagged for jury
[ ] Full test coverage of proposal-to-resolution flow
```

---

## Section 6: Milestone 4 — Jury + Ship to Production

**Timeline:** June 23 – August 8, 2026 (7 weeks)
**Budget:** $12,000

### 6.1 Jury Contract

**Objective:** Human resolution for semantic disputes.

**STRETCH: Jury Economics**

Juror stake amounts, slash percentages, and reward distribution require:
- Game-theoretic analysis of voting incentives
- Attack cost modeling (bribery, collusion)
- Comparison to existing systems (Kleros, UMA)

Phase 4 uses conservative parameters with small juror cohort. Full analysis for mainnet.

**Contract:** `contracts/JuryContract.sol`

```solidity
enum DisputeStatus { None, Assigned, Voting, Revealing, Resolved }

struct Dispute {
    bytes32 claimHash;
    address[] candidates;
    address[] acceptedJurors;
    mapping(address => bytes32) commits;
    mapping(address => bool) revealed;
    mapping(address => bool) votes;
    uint256 voteDeadline;
    uint256 revealDeadline;
    DisputeStatus status;
    bool outcome;
}

contract JuryContract {
    uint256 public jurorStake = 1 ether;
    uint256 public jurySize = 5;
    uint256 public voteWindow = 24 hours;
    uint256 public revealWindow = 12 hours;
    uint256 public acceptWindow = 6 hours;
    uint256 public maxDisputeDuration = 72 hours;
    
    mapping(address => bool) public registeredJurors;
    mapping(bytes32 => Dispute) public disputes;
    
    function registerJuror() external payable {
        require(msg.value >= jurorStake, "insufficient stake");
        registeredJurors[msg.sender] = true;
    }
    
    function startDispute(bytes32 claimHash) external {
        // Select random candidates from registered jurors
        // Assign to dispute
        // Start accept window
    }
    
    function acceptAssignment(bytes32 claimHash) external {
        // Juror accepts assignment
        // Lock stake
    }
    
    function commitVote(bytes32 claimHash, bytes32 commitment) external {
        // Store keccak256(vote || salt)
    }
    
    function revealVote(bytes32 claimHash, bool vote, bytes32 salt) external {
        require(keccak256(abi.encode(vote, salt)) == disputes[claimHash].commits[msg.sender]);
        disputes[claimHash].votes[msg.sender] = vote;
        disputes[claimHash].revealed[msg.sender] = true;
    }
    
    function finalizeDispute(bytes32 claimHash) external {
        // Count votes
        // Determine outcome
        // Slash losers, reward winners
        // Emit Merkle root of (juror, vote) pairs
        // Call AttestationRegistry.resolveFromJury()
    }
}
```

**Tasks:**

6.1.1 Implement juror registration with stake

6.1.2 Implement random candidate selection

6.1.3 Implement acceptance window

6.1.4 Implement commit-reveal voting

6.1.5 Implement vote counting and outcome determination

6.1.6 Implement slash/reward distribution
```
Non-participation (accepted, no reveal): 25% slash
Minority vote: 10% slash
Majority vote: Share of slash pool
```

6.1.7 Emit Merkle root for audit trail

6.1.8 Implement timeout with proposer refund

6.1.9 Write Foundry tests for all paths

6.1.10 Integration test with AttestationRegistry

**Output:** Jury contract resolves semantic disputes with commit-reveal voting and slashing.

---

### 6.2 Redundant Evidence Storage

**Objective:** Ensure evidence survives for verification.

**Tasks:**

6.2.1 Implement dual storage for snapshots
```python
def store_snapshot(snapshot_bytes, metadata):
    # Primary: S3
    s3_uri = upload_s3(snapshot_bytes, metadata)
    
    # Secondary: IPFS
    ipfs_cid = upload_ipfs(snapshot_bytes)
    
    return {
        "s3Uri": s3_uri,
        "ipfsCid": ipfs_cid
    }
```

6.2.2 Implement IPFS pinning service integration

6.2.3 Add storage verification to prover pipeline
```python
def verify_storage(snapshot_id):
    s3_ok = verify_s3(snapshot_id)
    ipfs_ok = verify_ipfs(snapshot_id)
    return s3_ok and ipfs_ok
```

6.2.4 Add storage status to attestation metadata

**Output:** Evidence stored redundantly in S3 and IPFS.

---

### 6.3 x402 Finalized Bundles

**Objective:** Serve only finalized attestations with full provenance.

**Tasks:**

6.3.1 Modify `/api/facts/[ticker]` to filter finalized only
```typescript
export async function GET(request: Request, { params }) {
    const attestation = await getAttestation(params.ticker, period);
    
    if (attestation.status !== "finalized") {
        return new Response("Attestation not finalized", { status: 404 });
    }
    
    // Include full provenance
    return Response.json({
        claim: attestation.claim,
        prover: attestation.prover,
        evidence: {
            sourceUrl: attestation.evidence.sourceUrl,
            contentSnapshotHash: attestation.evidence.contentSnapshotHash,
            snapshotUri: attestation.pointers.snapshotUri
        },
        extraction: {
            promptTemplateHash: attestation.extraction.promptTemplateHash,
            responseHash: attestation.extraction.responseHash,
            promptTemplateUri: attestation.pointers.promptTemplateUri
        },
        verification: {
            attestationId: attestation.hashes.attestationId,
            claimHash: attestation.hashes.claimHash,
            txHash: attestation.txHash,
            finalizedAt: attestation.timing.finalizedAt
        },
        signature: sign(attestation),
        signer: FACT_BUNDLE_ADDRESS
    });
}
```

6.3.2 Add `x-attestation-status: finalized` header

6.3.3 Add verification instructions to response

6.3.4 Update CLI to verify finalization status

**Output:** x402 endpoints serve only finalized attestations with complete audit trail.

---

### 6.4 Mainnet Deployment Prep

**Objective:** Complete production readiness checklist.

**Tasks:**

6.4.1 Gas benchmarking
```
| Function | Estimated Gas | Cost @ 25 gwei |
|----------|---------------|----------------|
| propose() | ~150,000 | ~0.00375 AVAX |
| challenge() | ~120,000 | ~0.003 AVAX |
| finalize() | ~80,000 | ~0.002 AVAX |
| commitVote() | ~60,000 | ~0.0015 AVAX |
| revealVote() | ~90,000 | ~0.00225 AVAX |
| finalizeDispute() | ~250,000 | ~0.00625 AVAX |
```

6.4.2 Create deployment scripts
```
scripts/
├── deploy_attestation_registry.ts
├── deploy_jury_contract.ts
├── configure_contracts.ts
└── verify_deployment.ts
```

6.4.3 Set up monitoring
```
- Contract event indexing
- Prover uptime monitoring
- Challenge deadline alerts
- Jury voting deadline alerts
```

6.4.4 Create operational runbook
```
- How to pause contracts
- How to upgrade contracts
- How to handle stuck disputes
- Emergency procedures
```

6.4.5 Security review checklist
```
[ ] Reentrancy guards on all external calls
[ ] Access control on admin functions
[ ] Bond amount validation
[ ] Deadline overflow checks
[ ] Event emission for all state changes
```

6.4.6 Prepare multisig handoff for admin functions

**Output:** Complete mainnet deployment plan with gas benchmarks and operational procedures.

---

### 6.5 Milestone 4 Success Criteria

```
[ ] Jury contract deployed on Fuji
[ ] Juror registration working with stake
[ ] Commit-reveal voting operational
[ ] Slash/reward distribution correct
[ ] At least 1 dispute resolved by jury vote
[ ] Evidence stored redundantly (S3 + IPFS)
[ ] x402 endpoints serve finalized-only facts
[ ] Gas benchmarks documented
[ ] Deployment scripts tested
[ ] Monitoring configured
[ ] Mainnet deployment plan complete
```

---

## Section 7: File Locations

### Current Codebase

| Component | Path |
|-----------|------|
| Extraction bot | `bot_oracle.py` |
| LLM extraction | `attest_sec_companyfacts.py` |
| On-chain posting | `attest_onchain.py` |
| Basic verification | `verify_attestation.py` |
| PM watcher | `pm_watcher.py` |
| PM scraper | `pm_scrape_resolver.py` |
| Feed server | `serve-feed.js` |
| Ledger | `attestations.jsonl` |
| PM targets | `pm_targets.json` |
| UI | `sabaki-ui/` |
| x402 | `x402-starter-kit/` |
| Agent registration | `x402-starter-kit/scripts/register_agent.mjs` |

### New Components (To Be Created)

| Component | Path |
|-----------|------|
| Schema library | `lib/schema.py` |
| Prompt utilities | `lib/prompts.py` |
| Hash utilities | `lib/hashing.py` |
| Prompt templates | `prompts/*.json` |
| Content snapshots | `logs/snapshots/` |
| Response logs | `logs/responses/` |
| Verification CLI | `verify_full.py` |
| Finalization script | `finalize_attestations.py` |
| Track record indexer | `indexer/` |

### Contracts

| Contract | Path |
|----------|------|
| AttestationRegistry | `contracts/AttestationRegistry.sol` |
| JuryContract | `contracts/JuryContract.sol` |

---

## Section 8: Operations Runbook

### Start Prover Agent

```bash
# Set environment
export PRIVATE_KEY=0x...
export PROVER_AGENT_ID=42
export FUJI_RPC_URL=https://api.avax-test.network/ext/bc/C/rpc
export SEC_USER_AGENT="contact@domain"
export S3_BUCKET=sabaki-evidence

# Run prover
python bot_oracle.py --verbose --prover-agent-id $PROVER_AGENT_ID
```

### Finalize Pending Attestations

```bash
python finalize_attestations.py --dry-run
python finalize_attestations.py --execute
```

### Verify Attestation

```bash
python verify_full.py --attestation-id 0x1234...
python verify_full.py --claim-hash 0x5678...
```

### Run Track Record Indexer

```bash
cd indexer
npm run start
# API available at http://localhost:4000
```

### Deploy Contracts

```bash
cd contracts
forge script script/Deploy.s.sol --rpc-url $FUJI_RPC_URL --broadcast
```

---

## Section 9: STRETCH Items Summary

These sections require deeper analysis before implementation:

| Item | Section | Reason |
|------|---------|--------|
| Token Economics | 4.1 | Bond amounts, slash ratios, token choice |
| Grief-Resistance Tuning | 5.2 | Optimal parameters depend on observed patterns |
| Jury Economics | 6.1 | Game-theoretic voting incentive analysis |
| Mainnet Security Audit | 6.4 | External review required before production |

---

## Section 10: Success Metrics (Full Grant)

| Metric | Target |
|--------|--------|
| Attestations proposed | 500+ |
| Attestations finalized | 400+ |
| Independent prover agents | 5+ |
| Challenges processed | 20+ |
| Disputes resolved by jury | 3+ |
| Verification CLI accuracy | 100% |
| x402 finalized bundle uptime | 99.5% |
