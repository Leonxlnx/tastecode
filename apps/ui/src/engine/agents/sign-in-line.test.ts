import { describe, expect, it } from 'vitest'
import { signInFailureLine } from './sign-in-line'

describe("a failed sign-in's last line", () => {
  it('is never a tool’s raw JSON, whole or cut off', () => {
    expect(signInFailureLine('{"loggedIn":false,"authMethod":"none"}')).toBeUndefined()
    expect(signInFailureLine('  {"loggedIn":false,')).toBeUndefined()
    expect(signInFailureLine('[{"account":null}]')).toBeUndefined()
  })

  it('is nothing when the tool said nothing', () => {
    expect(signInFailureLine('')).toBeUndefined()
    expect(signInFailureLine('   ')).toBeUndefined()
  })

  it('stays as the tool wrote it when it is a sentence', () => {
    expect(signInFailureLine('The browser window was closed. ')).toBe(
      'The browser window was closed.',
    )
    expect(signInFailureLine('Login timed out')).toBe('Login timed out')
  })
})
