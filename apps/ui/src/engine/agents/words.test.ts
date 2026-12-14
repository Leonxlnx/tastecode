import { describe, expect, it } from 'vitest'
import { blankLabel, givenLabel } from './words'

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
})
