/**
 * Document Normalization Module
 * 
 * CRITICAL: This module MUST produce identical output across:
 * - All CRE DON nodes (for consensus)
 * - The verification CLI (for hash reproduction)
 * - Any future verifier implementation
 * 
 * DO NOT CHANGE THIS LOGIC without updating all consumers.
 * Hash mismatches = verification failures.
 * 
 * Algorithm (must match attest_sec_companyfacts.py):
 * 1. Decode as UTF-8 (with replacement for invalid bytes)
 * 2. Remove <script> and <style> blocks
 * 3. Strip HTML tags (replace with space)
 * 4. Collapse whitespace
 * 5. Trim
 * 6. NFC normalize
 */

import { keccak256, toBytes } from "viem"

export type NormalizedDocument = {
  text: string
  hash: `0x${string}`
}

/**
 * Normalize raw document bytes to canonical text form.
 * 
 * @param rawBytes - Raw bytes from HTTP fetch
 * @returns Normalized text and its keccak256 hash
 */
export function normalizeDocument(rawBytes: Uint8Array): NormalizedDocument {
  // Step 1: UTF-8 decode with replacement for invalid bytes
  const decoder = new TextDecoder("utf-8", { fatal: false })
  let text = decoder.decode(rawBytes)
  
  // Step 2: Remove script blocks (case-insensitive, non-greedy)
  text = text.replace(/<script[\s\S]*?<\/script>/gi, "")
  
  // Step 3: Remove style blocks (case-insensitive, non-greedy)
  text = text.replace(/<style[\s\S]*?<\/style>/gi, "")
  
  // Step 4: Strip HTML tags (replace with space to preserve word boundaries)
  text = text.replace(/<[^>]+>/g, " ")
  
  // Step 5: Collapse whitespace (spaces, tabs, newlines -> single space)
  text = text.replace(/\s+/g, " ")
  
  // Step 6: Trim leading/trailing whitespace
  text = text.trim()
  
  // Step 7: NFC normalize (canonical Unicode composition)
  text = text.normalize("NFC")
  
  // Step 8: Compute keccak256 hash of normalized UTF-8 bytes
  const hash = keccak256(toBytes(text)) as `0x${string}`
  
  return { text, hash }
}

/**
 * Normalize and hash just the text (for testing/verification)
 */
export function hashNormalizedText(text: string): `0x${string}` {
  const normalized = text.normalize("NFC")
  return keccak256(toBytes(normalized)) as `0x${string}`
}
