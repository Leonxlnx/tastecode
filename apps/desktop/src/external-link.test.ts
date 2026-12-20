import { describe, expect, it } from 'vitest'
import { externalLinkUrl } from './external-link.js'

describe('externalLinkUrl', () => {
  it('lets http, https and mailto through', () => {
    expect(externalLinkUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
    expect(externalLinkUrl('http://example.com/')).toBe('http://example.com/')
    expect(externalLinkUrl('http://127.0.0.1:5173')).toBe('http://127.0.0.1:5173/')
    expect(externalLinkUrl('mailto:someone@example.com')).toBe('mailto:someone@example.com')
  })

  it('refuses every other scheme and anything that is not an address', () => {
    for (const value of [
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      'ms-settings:privacy',
      'vscode://file/C:/a.ts',
      'data:text/html,hi',
      'C:\\Windows\\notepad.exe',
      '/etc/passwd',
      '',
      'x'.repeat(9_000),
      42,
      undefined,
    ])
      expect(() => externalLinkUrl(value)).toThrow('Invalid link')
  })
})
