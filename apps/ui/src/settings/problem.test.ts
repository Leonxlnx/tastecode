import { describe, expect, it } from 'vitest'
import { CHECK_FAILED, plainProblem } from './problem'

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
})
