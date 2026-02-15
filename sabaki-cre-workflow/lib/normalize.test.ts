/**
 * Tests for document normalization
 * 
 * These tests verify:
 * 1. Deterministic output (same input -> same hash)
 * 2. HTML stripping works correctly
 * 3. Whitespace normalization is consistent
 * 4. Unicode NFC normalization is applied
 */

import { normalizeDocument, hashNormalizedText } from "./normalize.js"

describe("normalizeDocument", () => {
  
  it("produces deterministic hash for same input", () => {
    const input = new TextEncoder().encode("<html><body>Hello World</body></html>")
    
    const result1 = normalizeDocument(input)
    const result2 = normalizeDocument(input)
    
    expect(result1.hash).toBe(result2.hash)
    expect(result1.text).toBe(result2.text)
  })
  
  it("strips HTML tags", () => {
    const input = new TextEncoder().encode("<div><p>Test <b>bold</b> text</p></div>")
    const result = normalizeDocument(input)
    
    expect(result.text).toBe("Test bold text")
  })
  
  it("removes script blocks", () => {
    const input = new TextEncoder().encode(
      "<html><script>alert('evil')</script><body>Content</body></html>"
    )
    const result = normalizeDocument(input)
    
    expect(result.text).not.toContain("alert")
    expect(result.text).not.toContain("evil")
    expect(result.text).toBe("Content")
  })
  
  it("removes style blocks", () => {
    const input = new TextEncoder().encode(
      "<html><style>.foo { color: red; }</style><body>Content</body></html>"
    )
    const result = normalizeDocument(input)
    
    expect(result.text).not.toContain("color")
    expect(result.text).not.toContain("red")
    expect(result.text).toBe("Content")
  })
  
  it("collapses whitespace", () => {
    const input = new TextEncoder().encode("Hello    World\n\n\tTest")
    const result = normalizeDocument(input)
    
    expect(result.text).toBe("Hello World Test")
  })
  
  it("trims leading and trailing whitespace", () => {
    const input = new TextEncoder().encode("   Hello World   ")
    const result = normalizeDocument(input)
    
    expect(result.text).toBe("Hello World")
  })
  
  it("applies NFC Unicode normalization", () => {
    // é can be represented as single char (U+00E9) or e + combining accent (U+0065 U+0301)
    // NFC should convert both to the single char form
    const decomposed = "cafe\u0301" // e + combining acute
    const composed = "café"         // precomposed é
    
    const input1 = new TextEncoder().encode(decomposed)
    const input2 = new TextEncoder().encode(composed)
    
    const result1 = normalizeDocument(input1)
    const result2 = normalizeDocument(input2)
    
    // After NFC, both should be identical
    expect(result1.text).toBe(result2.text)
    expect(result1.hash).toBe(result2.hash)
  })
  
  it("handles empty input", () => {
    const input = new TextEncoder().encode("")
    const result = normalizeDocument(input)
    
    expect(result.text).toBe("")
    // Empty string still has a hash
    expect(result.hash).toMatch(/^0x[a-f0-9]{64}$/)
  })
  
  it("handles malformed HTML gracefully", () => {
    const input = new TextEncoder().encode("<div>Unclosed <span>tags")
    const result = normalizeDocument(input)
    
    // Should still extract text content
    expect(result.text).toBe("Unclosed tags")
  })
  
  it("preserves numeric content accurately", () => {
    // This is critical for financial data
    const input = new TextEncoder().encode(
      "<p>Adjusted EPS: $1.52</p><p>Revenue: $94.9B</p>"
    )
    const result = normalizeDocument(input)
    
    expect(result.text).toContain("1.52")
    expect(result.text).toContain("94.9B")
  })
  
  it("handles real SEC exhibit-like content", () => {
    const secContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>body { font-family: Arial; }</style>
        <script>console.log('tracking')</script>
      </head>
      <body>
        <h1>Q4 2025 Earnings Release</h1>
        <table>
          <tr><td>Adjusted EPS</td><td>$1.52</td></tr>
          <tr><td>GAAP EPS</td><td>$1.48</td></tr>
        </table>
      </body>
      </html>
    `
    const input = new TextEncoder().encode(secContent)
    const result = normalizeDocument(input)
    
    // Should have clean text with numbers preserved
    expect(result.text).toContain("Q4 2025 Earnings Release")
    expect(result.text).toContain("Adjusted EPS")
    expect(result.text).toContain("$1.52")
    expect(result.text).toContain("GAAP EPS")
    expect(result.text).toContain("$1.48")
    
    // Should NOT contain script/style content
    expect(result.text).not.toContain("tracking")
    expect(result.text).not.toContain("Arial")
    
    // Should be single line with collapsed whitespace
    expect(result.text).not.toContain("\n")
  })
})

describe("hashNormalizedText", () => {
  it("produces consistent hash for same text", () => {
    const hash1 = hashNormalizedText("Hello World")
    const hash2 = hashNormalizedText("Hello World")
    
    expect(hash1).toBe(hash2)
  })
  
  it("produces different hash for different text", () => {
    const hash1 = hashNormalizedText("Hello World")
    const hash2 = hashNormalizedText("Hello World!")
    
    expect(hash1).not.toBe(hash2)
  })
  
  it("returns valid hex string", () => {
    const hash = hashNormalizedText("test")
    
    expect(hash).toMatch(/^0x[a-f0-9]{64}$/)
  })
})
