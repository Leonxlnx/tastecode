import { describe, expect, it } from 'vitest'
import { webAddress } from './tools'

describe('webAddress', () => {
  it('takes https anywhere', () => {
    expect(webAddress('https://example.com/a?b=1&c=2')).toBe('https://example.com/a?b=1&c=2')
  })

  it('takes plain http only on this machine', () => {
    for (const url of [
      'http://localhost:5173/',
      'http://127.0.0.1:3000/app',
      'http://[::1]:8080/',
      'http://myapp.localhost/',
    ])
      expect(webAddress(url), url).toBe(new URL(url).href)
    for (const url of [
      'http://example.com/',
      'http://192.168.0.10:5173/',
      'http://169.254.169.254/',
      'http://localhost.example.com/',
    ])
      expect(webAddress(url), url).toBeNull()
  })

  it('refuses everything that is not a web page', () => {
    for (const url of ['file:///C:/secret.txt', 'javascript:alert(1)', 'ftp://example.com', 'nope'])
      expect(webAddress(url), url).toBeNull()
  })
})
