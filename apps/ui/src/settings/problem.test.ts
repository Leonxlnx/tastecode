import { describe, expect, it } from 'vitest'
import {
  CHECK_FAILED,
  isExternalKeyProblem,
  isSignInProblem,
  plainProblem,
  whyItFailed,
} from './problem'

describe('plainProblem', () => {
  it('turns a raw command failure into one sentence', () => {
    for (const raw of [
      'opencode auth list exited with code 1',
      'agy models exited with code 2',
      'auth.status failed',
      'spawn claude ENOENT',
      'Codex exited (code 1)',
      'Codex exited (code 1): CODEX_HOME points to "x", but that path does not exist',
    ])
      expect(plainProblem(raw)).toBe(CHECK_FAILED)
  })

  it('leaves a sentence the server already wrote alone', () => {
    expect(plainProblem('The browser window was closed')).toBe('The browser window was closed')
  })

  it('says why a check failed in the agent’s own words, where it said some', () => {
    const why = (problem: string) => whyItFailed('goose', problem)
    expect(why('goose exited (code 1): config is broken')).toBe('goose says: config is broken')
    for (const bare of ['goose exited (code 1)', 'opencode auth list exited with code 1'])
      expect(why(bare)).toBe('goose closed right after it started. Installing it again may help.')
    expect(why('spawn goose ENOENT')).toBe('goose did not answer.')
    expect(why('goose did not open a session in time')).toBe('goose did not open a session in time')
  })

  it('distinguishes sign-in refusals from external API key errors (S086)', () => {
    expect(isSignInProblem('Sign-in expired. Sign in again.')).toBe(true)
    expect(isSignInProblem('Claude Code is signed out.')).toBe(true)
    expect(isSignInProblem('No limit was full, so no reset was spent')).toBe(false)

    const ext =
      'Claude Code could not authenticate with its external API key. Check ANTHROPIC_API_KEY.'
    expect(isExternalKeyProblem(ext)).toBe(true)
    expect(isSignInProblem(ext)).toBe(false)
  })
})
