/**
 * Tests for SEC EDGAR utilities
 */

import {
  parseEarningsRelease,
  inferPeriodFromContent,
  inferQuarterYearFromIso,
  findExhibit991Url,
  buildEdgarFeedUrl,
} from "./sec-edgar.js"

describe("inferPeriodFromContent", () => {
  it("parses Q4 2025 format", () => {
    const text = "Apple Reports Q4 2025 Results"
    expect(inferPeriodFromContent(text)).toBe("CY2025Q4")
  })

  it("parses 2025 Q4 format", () => {
    const text = "Results for 2025 Q4"
    expect(inferPeriodFromContent(text)).toBe("CY2025Q4")
  })

  it("parses Fourth Quarter 2025 format", () => {
    const text = "Fourth Quarter 2025 Earnings"
    expect(inferPeriodFromContent(text)).toBe("CY2025Q4")
  })

  it("parses First Quarter format", () => {
    const text = "First Quarter of 2025"
    expect(inferPeriodFromContent(text)).toBe("CY2025Q1")
  })

  it("parses FY2025Q1 format", () => {
    const text = "FY2025Q1 results"
    expect(inferPeriodFromContent(text)).toBe("CY2025Q1")
  })

  it("parses CY2025Q3 format", () => {
    const text = "CY2025Q3 earnings"
    expect(inferPeriodFromContent(text)).toBe("CY2025Q3")
  })

  it("parses fiscal year format", () => {
    const text = "Fiscal Year 2025 Annual Report"
    expect(inferPeriodFromContent(text)).toBe("FY2025")
  })

  it("returns current quarter as fallback", () => {
    const text = "Some random text without quarter info"
    const result = inferPeriodFromContent(text)
    expect(result).toMatch(/^CY\d{4}Q[1-4]$/)
  })
})

describe("inferQuarterYearFromIso", () => {
  it("maps January filing to Q4 of prior year", () => {
    expect(inferQuarterYearFromIso("2025-01-30T14:32:00Z")).toBe("CY2024Q4")
  })

  it("maps February filing to Q4 of prior year", () => {
    expect(inferQuarterYearFromIso("2025-02-15T10:00:00Z")).toBe("CY2024Q4")
  })

  it("maps April filing to Q1", () => {
    expect(inferQuarterYearFromIso("2025-04-20T10:00:00Z")).toBe("CY2025Q1")
  })

  it("maps July filing to Q2", () => {
    expect(inferQuarterYearFromIso("2025-07-25T10:00:00Z")).toBe("CY2025Q2")
  })

  it("maps October filing to Q3", () => {
    expect(inferQuarterYearFromIso("2025-10-28T10:00:00Z")).toBe("CY2025Q3")
  })

  it("maps December filing to Q4", () => {
    expect(inferQuarterYearFromIso("2025-12-15T10:00:00Z")).toBe("CY2025Q4")
  })
})

describe("parseEarningsRelease", () => {
  const sampleText = `
    Apple Reports Fourth Quarter 2025 Results
    Revenue of $94.9 billion, up 6 percent year over year
    Adjusted diluted EPS of $1.52
    GAAP diluted EPS of $1.48
  `.replace(/\s+/g, " ").trim()

  it("extracts ticker", () => {
    const result = parseEarningsRelease(sampleText, "AAPL")
    expect(result.ticker).toBe("AAPL")
  })

  it("infers period", () => {
    const result = parseEarningsRelease(sampleText, "AAPL")
    expect(result.periodId).toBe("CY2025Q4")
  })

  it("extracts excerpt containing EPS", () => {
    const result = parseEarningsRelease(sampleText, "AAPL")
    expect(result.excerpt).toContain("1.52")
    expect(result.excerpt).toContain("Adjusted")
  })

  it("computes excerpt hash", () => {
    const result = parseEarningsRelease(sampleText, "AAPL")
    expect(result.excerptHash).toMatch(/^0x[a-f0-9]{64}$/)
  })

  it("produces deterministic hash", () => {
    const result1 = parseEarningsRelease(sampleText, "AAPL")
    const result2 = parseEarningsRelease(sampleText, "AAPL")
    expect(result1.excerptHash).toBe(result2.excerptHash)
  })
})

describe("findExhibit991Url", () => {
  const baseUrl = "https://www.sec.gov/Archives/edgar/data/320193/000032019324000001/aapl-20241231.htm"

  it("finds ex99-1.htm pattern", () => {
    const html = '<a href="ex99-1.htm">Exhibit 99.1</a>'
    const result = findExhibit991Url(html, baseUrl)
    expect(result).toContain("ex99-1.htm")
  })

  it("finds exhibit99_1.htm pattern", () => {
    const html = '<a href="exhibit99_1.htm">Press Release</a>'
    const result = findExhibit991Url(html, baseUrl)
    expect(result).toContain("exhibit99_1.htm")
  })

  it("finds ex991.htm pattern", () => {
    const html = '<a href="ex991.htm">Earnings</a>'
    const result = findExhibit991Url(html, baseUrl)
    expect(result).toContain("ex991.htm")
  })

  it("handles absolute URL", () => {
    const html = '<a href="https://example.com/ex99-1.htm">Link</a>'
    const result = findExhibit991Url(html, baseUrl)
    expect(result).toBe("https://example.com/ex99-1.htm")
  })

  it("returns null when not found", () => {
    const html = '<a href="other-doc.htm">Other</a>'
    const result = findExhibit991Url(html, baseUrl)
    expect(result).toBeNull()
  })
})

describe("buildEdgarFeedUrl", () => {
  it("builds URL with padded CIK", () => {
    const url = buildEdgarFeedUrl("320193")
    expect(url).toContain("CIK=0000320193")
    expect(url).toContain("type=8-K")
    expect(url).toContain("output=atom")
  })

  it("handles already padded CIK", () => {
    const url = buildEdgarFeedUrl("0000320193")
    expect(url).toContain("CIK=0000320193")
  })
})
