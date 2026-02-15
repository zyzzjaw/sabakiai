/**
 * Document Snapshot Module
 * 
 * Handles fetching documents and computing content hashes.
 * For CRE execution, the fetch happens inside runInNodeMode with consensus.
 * For verification, fetch happens directly.
 */

import { keccak256 } from "viem"
import { normalizeDocument, type NormalizedDocument } from "./normalize.js"

export type Snapshot = {
  rawBytes: Uint8Array
  contentHash: `0x${string}`
  url: string
  fetchedAt: string
}

export type SnapshotWithNormalized = Snapshot & {
  normalized: NormalizedDocument
}

/**
 * Fetch a document and compute its content hash.
 * 
 * @param url - URL to fetch
 * @param userAgent - User-Agent header for SEC compliance
 * @returns Snapshot with raw bytes and hash
 */
export async function fetchAndSnapshot(
  url: string,
  userAgent: string = "SabakiBot/1.0 (+https://sabaki.ai)"
): Promise<Snapshot> {
  const response = await fetch(url, {
    headers: {
      "User-Agent": userAgent,
      "Accept": "text/html,application/xhtml+xml,*/*",
    },
  })
  
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`)
  }
  
  const buffer = await response.arrayBuffer()
  const rawBytes = new Uint8Array(buffer)
  
  // Content hash is keccak256 of raw bytes (before normalization)
  const contentHash = keccak256(rawBytes) as `0x${string}`
  
  return {
    rawBytes,
    contentHash,
    url,
    fetchedAt: new Date().toISOString(),
  }
}

/**
 * Fetch and normalize a document.
 * 
 * @param url - URL to fetch
 * @param userAgent - User-Agent header
 * @returns Snapshot with both raw and normalized content
 */
export async function fetchAndNormalize(
  url: string,
  userAgent?: string
): Promise<SnapshotWithNormalized> {
  const snapshot = await fetchAndSnapshot(url, userAgent)
  const normalized = normalizeDocument(snapshot.rawBytes)
  
  return {
    ...snapshot,
    normalized,
  }
}

/**
 * Compute hashes from existing bytes (for verification).
 * 
 * @param rawBytes - Raw document bytes
 * @param url - Original URL (for reference)
 * @returns Snapshot with hashes computed
 */
export function snapshotFromBytes(
  rawBytes: Uint8Array,
  url: string
): SnapshotWithNormalized {
  const contentHash = keccak256(rawBytes) as `0x${string}`
  const normalized = normalizeDocument(rawBytes)
  
  return {
    rawBytes,
    contentHash,
    url,
    fetchedAt: new Date().toISOString(),
    normalized,
  }
}

// Re-export normalizeDocument for convenience
export { normalizeDocument, type NormalizedDocument } from "./normalize.js"
