import { describe, expect, it } from 'vitest'
import { desktopMessage } from './desktop-message.js'

describe('desktop messages', () => {
  it('reads shutdown, and nothing else', () => {
    expect(desktopMessage({ type: 'harness:shutdown' })).toBe('shutdown')
    expect(desktopMessage({ type: 'harness:shutdown', now: true })).toBeUndefined()
    expect(desktopMessage({ type: 'other' })).toBeUndefined()
    expect(desktopMessage(['harness:shutdown'])).toBeUndefined()
    expect(desktopMessage(null)).toBeUndefined()
    expect(desktopMessage('harness:shutdown')).toBeUndefined()
  })
})
