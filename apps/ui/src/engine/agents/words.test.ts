import { describe, expect, it } from 'vitest'
import { blankLabel, givenLabel, limitsReadAt } from './words'

describe('account names', () => {
  it('counts a label the user gave, not the ones the server and the window make up', () => {
    expect(givenLabel('acc-2', 'Work')).toBe('Work')
    expect(givenLabel('acc-3', '  Ultra2 ')).toBe('Ultra2')
    expect(givenLabel('default', 'Personal')).toBe('Personal')
    expect(givenLabel('default', 'Default')).toBeUndefined()
    expect(givenLabel('acc-2', 'Account 2')).toBeUndefined()
    expect(givenLabel('acc-2', undefined)).toBeUndefined()
    expect(givenLabel('acc-2', ' ')).toBeUndefined()
    // Only the default account's "Default" is the server's own.
    expect(givenLabel('acc-2', 'Default')).toBe('Default')
  })

  it('gives a name taken away a label that goes uncounted', () => {
    expect(blankLabel('default', 0)).toBe('Default')
    expect(blankLabel('acc-2', 1)).toBe('Account 2')
    expect(blankLabel('acc-9', 4)).toBe('Account 5')
    // Not in the list (yet): still a label of the server's kind.
    expect(givenLabel('acc-9', blankLabel('acc-9', -1))).toBeUndefined()
  })

  it('says how long ago an account’s limits were read', () => {
    const now = 10 * 24 * 3_600_000
    expect(limitsReadAt(now - 20_000, now)).toBe('Read just now')
    expect(limitsReadAt(now - 5 * 60_000, now)).toBe('Read 5 min ago')
    expect(limitsReadAt(now - 3 * 3_600_000, now)).toBe('Read 3 h ago')
    expect(limitsReadAt(now - 26 * 3_600_000, now)).toBe('Read 1 day ago')
    // A clock that went back reads as just now, never as minus.
    expect(limitsReadAt(now + 60_000, now)).toBe('Read just now')
  })
})
