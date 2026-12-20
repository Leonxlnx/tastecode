import { describe, expect, it } from 'vitest'
import { RESET_REREAD, resetRereadDue } from './reset-reread'

const S = 1_000
const M = 60 * S

describe('reading an open limit-reset dialog’s limits again', () => {
  const at = (openedFor: number, sinceRead: number, sinceOutput = 0) => {
    const now = 1_000_000_000
    return resetRereadDue(
      { openedAt: now - openedFor, readAt: now - sinceRead, outputAt: now - sinceOutput },
      now,
    )
  }

  it('every 15 s for the first two minutes', () => {
    expect(RESET_REREAD).toEqual({
      firstMs: 15 * S,
      firstForMs: 2 * M,
      laterMs: M,
      quietMs: 10 * M,
    })
    expect(at(20 * S, 14 * S)).toBe(false)
    expect(at(20 * S, 15 * S)).toBe(true)
    expect(at(119 * S, 15 * S)).toBe(true)
  })

  it('then once a minute', () => {
    expect(at(2 * M, 15 * S)).toBe(false)
    expect(at(5 * M, 59 * S)).toBe(false)
    expect(at(5 * M, 60 * S)).toBe(true)
  })

  it('not at all once it has printed nothing for ten minutes', () => {
    expect(at(30 * M, 5 * M, 9 * M)).toBe(true)
    expect(at(30 * M, 5 * M, 10 * M)).toBe(false)
    expect(at(3 * 60 * M, 2 * 60 * M, 2 * 60 * M)).toBe(false)
  })
})
