/**
 * SEC EDGAR Utilities
 * 
 * Helpers for parsing SEC filings and extracting earnings data.
 * Handles Exhibit 99.1 detection and period inference.
 */

import { keccak256, toBytes } from "viem"

export type EarningsData = {
  ticker: string
  periodId: string
  excerpt: string
  excerptHash: `0x${string}`
  excerptStart: number
  excerptEnd: number
}

/**
 * Parse an earnings release document to find the relevant EPS section.
 * 
 * Strategy:
 * 1. Look for common earnings release patterns
 * 2. Extract a context window around EPS mentions
 * 3. Hash the excerpt for the attestation chain
 * 
 * @param normalizedText - Normalized document text
 * @param ticker - Company ticker symbol
 * @returns Parsed earnings data with excerpt
 */
export function parseEarningsRelease(
  normalizedText: string,
  ticker: string
): EarningsData {
  // Find EPS-related keywords
  const epsPatterns = [
    /adjusted\s+(?:diluted\s+)?(?:earnings|EPS)/gi,
    /non[- ]?GAAP\s+(?:diluted\s+)?(?:earnings|EPS)/gi,
    /(?:diluted\s+)?earnings\s+per\s+(?:diluted\s+)?share/gi,
    /(?:diluted\s+)?EPS/gi,
  ]
  
  let bestMatch: { start: number; end: number } | null = null
  let bestPattern = ""
  
  for (const pattern of epsPatterns) {
    const match = pattern.exec(normalizedText)
    if (match && (!bestMatch || match.index < bestMatch.start)) {
      bestMatch = { start: match.index, end: match.index + match[0].length }
      bestPattern = match[0]
    }
    pattern.lastIndex = 0 // Reset regex
  }
  
  // Extract context window (500 chars before and after)
  const contextBefore = 500
  const contextAfter = 500
  
  let excerptStart: number
  let excerptEnd: number
  
  if (bestMatch) {
    excerptStart = Math.max(0, bestMatch.start - contextBefore)
    excerptEnd = Math.min(normalizedText.length, bestMatch.end + contextAfter)
  } else {
    // Fallback: use first 2000 chars if no EPS mention found
    excerptStart = 0
    excerptEnd = Math.min(normalizedText.length, 2000)
  }
  
  const excerpt = normalizedText.slice(excerptStart, excerptEnd)
  const excerptHash = keccak256(toBytes(excerpt)) as `0x${string}`
  
  // Infer period from document content
  const periodId = inferPeriodFromContent(normalizedText)
  
  return {
    ticker,
    periodId,
    excerpt,
    excerptHash,
    excerptStart,
    excerptEnd,
  }
}

/**
 * Infer the reporting period from document content.
 * 
 * Looks for patterns like:
 * - "Q4 2025", "Fourth Quarter 2025"
 * - "FY2025", "Fiscal Year 2025"
 * - "Three months ended December 31, 2025"
 * 
 * @param text - Document text to analyze
 * @returns Period ID in format "CY2025Q4" or "FY2025"
 */
export function inferPeriodFromContent(text: string): string {
  // Quarter patterns
  const quarterPatterns = [
    /(?:Q|Quarter\s*)([1-4])\s*(?:FY|CY|of\s*)?(\d{4})/i,
    /(\d{4})\s*(?:Q|Quarter\s*)([1-4])/i,
    /(First|Second|Third|Fourth)\s+Quarter\s+(?:of\s+)?(?:FY|CY)?(\d{4})/i,
    /(?:FY|CY)(\d{4})\s*Q([1-4])/i,
  ]
  
  for (const pattern of quarterPatterns) {
    const match = pattern.exec(text)
    if (match) {
      let quarter: string
      let year: string
      
      if (/First|Second|Third|Fourth/i.test(match[1])) {
        const quarterMap: Record<string, string> = {
          first: "1", second: "2", third: "3", fourth: "4"
        }
        quarter = quarterMap[match[1].toLowerCase()]
        year = match[2]
      } else if (match[1].length === 4) {
        // Year first: "2025 Q4"
        year = match[1]
        quarter = match[2]
      } else {
        // Quarter first: "Q4 2025"
        quarter = match[1]
        year = match[2]
      }
      
      return `CY${year}Q${quarter}`
    }
  }
  
  // Fiscal year pattern
  const fyPattern = /(?:FY|Fiscal\s+Year)\s*(\d{4})/i
  const fyMatch = fyPattern.exec(text)
  if (fyMatch) {
    return `FY${fyMatch[1]}`
  }
  
  // Fallback: current quarter
  const now = new Date()
  const quarter = Math.ceil((now.getMonth() + 1) / 3)
  return `CY${now.getFullYear()}Q${quarter}`
}

/**
 * Infer quarter/year from ISO date string.
 * 
 * @param isoDate - ISO date string (e.g., "2025-01-30T14:32:00Z")
 * @returns Period ID in format "CY2025Q4"
 */
export function inferQuarterYearFromIso(isoDate: string): string {
  const date = new Date(isoDate)
  const year = date.getFullYear()
  const month = date.getMonth() + 1
  
  // Map filing month to reported quarter (earnings are usually reported ~1 month after quarter end)
  // Jan-Feb -> Q4 of prior year
  // Mar-May -> Q1
  // Jun-Aug -> Q2
  // Sep-Nov -> Q3
  // Dec -> Q4
  
  let quarter: number
  let reportYear = year
  
  if (month <= 2) {
    quarter = 4
    reportYear = year - 1
  } else if (month <= 5) {
    quarter = 1
  } else if (month <= 8) {
    quarter = 2
  } else if (month <= 11) {
    quarter = 3
  } else {
    quarter = 4
  }
  
  return `CY${reportYear}Q${quarter}`
}

/**
 * Build SEC EDGAR Atom feed URL for a CIK.
 */
export function buildEdgarFeedUrl(cik: string): string {
  const paddedCik = cik.padStart(10, "0")
  return `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${paddedCik}&type=8-K&dateb=&owner=include&count=10&output=atom`
}

/**
 * Extract exhibit 99.1 URL from filing HTML.
 * 
 * SEC filings link to exhibits in various formats:
 * - ex99-1.htm
 * - exhibit99_1.htm
 * - ex991.htm
 * 
 * @param filingHtml - HTML content of filing index page
 * @param baseUrl - Base URL for resolving relative links
 * @returns URL to exhibit 99.1 or null if not found
 */
export function findExhibit991Url(filingHtml: string, baseUrl: string): string | null {
  // Pattern matches common exhibit 99.1 naming conventions
  const pattern = /href=["']([^"']*(?:ex(?:hibit)?[-_\s]?99[\._-]?1)[^"']*\.htm[l]?)["']/gi
  
  const matches = filingHtml.matchAll(pattern)
  
  for (const match of matches) {
    const href = match[1]
    
    // Resolve relative URL
    if (href.startsWith("http")) {
      return href
    } else if (href.startsWith("/")) {
      const url = new URL(baseUrl)
      return `${url.origin}${href}`
    } else {
      // Relative to current path
      const url = new URL(baseUrl)
      const pathParts = url.pathname.split("/")
      pathParts.pop() // Remove filename
      return `${url.origin}${pathParts.join("/")}/${href}`
    }
  }
  
  return null
}
