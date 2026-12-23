import { describe, expect, it } from 'vitest'
import { blankLabel, freeAccountLabel, givenLabel } from './words'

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

  it('makes a further account with a label no account of the agent has', () => {
    expect(freeAccountLabel(['Default'])).toBe('Account 2')
    // Account 2 was removed: the next is Account 2 again, not a second Account 3.
    expect(freeAccountLabel(['Default', 'Account 3'])).toBe('Account 2')
    expect(freeAccountLabel(['Default', 'Account 2', 'account 3', 'Work'])).toBe('Account 4')
    expect(freeAccountLabel([undefined])).toBe('Account 2')
  })

  it('gives a name taken away a label that goes uncounted', () => {
    expect(blankLabel('default', ['Work'])).toBe('Default')
    expect(blankLabel('acc-2', ['Default'])).toBe('Account 2')
    // The label an account added later took is not asked for a second time.
    expect(blankLabel('acc-2', ['Default', 'Account 2'])).toBe('Account 3')
    expect(givenLabel('acc-9', blankLabel('acc-9', []))).toBeUndefined()
  })
})
