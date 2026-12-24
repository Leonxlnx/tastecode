import { describe, expect, it } from 'vitest'
import { SubagentPace, askedTooMuch } from './subagent-pace.js'
import { subagentSlots } from './subagent-limits.js'

describe('the pace of an account that is asked too much', () => {
  it('holds starts, halves what runs there, and recovers with every run that ends well', () => {
    const pace = new SubagentPace()
    expect(pace.mayStart('a', 100, 0)).toBe(true)
    pace.refused('a', 6, 0)
    // The others of the six are refused in the same breath: that is one refusal.
    pace.refused('a', 5, 100)
    expect(pace.heldUntil('a', 100)).toBe(5_000)
    expect(pace.mayStart('a', 0, 4_999)).toBe(false)
    expect(pace.mayStart('a', 2, 5_000)).toBe(true)
    expect(pace.mayStart('a', 3, 5_000)).toBe(false)
    expect(pace.mayStart('b', 3, 100)).toBe(true)
    pace.refused('a', 3, 6_000)
    expect(pace.heldUntil('a', 6_000)).toBe(16_000)
    expect(pace.mayStart('a', 0, 16_000)).toBe(true)
    expect(pace.mayStart('a', 1, 16_000)).toBe(false)
    for (let index = 0; index < 8; index += 1) pace.succeeded('a')
    expect(pace.mayStart('a', 100, 16_000)).toBe(true)
  })

  it('is told by the words every provider passes on, and by no plan of its own', () => {
    for (const text of [
      'API Error: 429 {"type":"error"}',
      'Too many requests',
      "Claude's rate limit was reached. Try again in a few minutes.",
      'overloaded_error: Overloaded',
      'rate_limit_exceeded',
    ])
      expect(askedTooMuch(text)).toBe(true)
    for (const text of [undefined, '', 'API Error: 500', 'Test 4290 failed', 'unlimited rates'])
      expect(askedTooMuch(text)).toBe(false)
  })
})

describe('how many sub-agents work at once', () => {
  it('follows the memory of the computer', () => {
    const gigabyte = 1024 ** 3
    expect(subagentSlots(2 * gigabyte)).toBe(4)
    expect(subagentSlots(16 * gigabyte)).toBe(16)
    expect(subagentSlots(256 * gigabyte)).toBe(32)
  })
})
