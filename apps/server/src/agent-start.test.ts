import { describe, expect, it } from 'vitest'

import { agentStartFailure, startExitCode } from './agent-start.js'

describe('agent start failures', () => {
  it('names the agent and where to check it when its program exited before it started', () => {
    const exit = Object.assign(new Error('Claude Code process exited with code 1'), {
      startExitCode: 1,
    })
    const failure = agentStartFailure(exit, 'Claude Code')
    expect(failure).toEqual(
      new Error(
        "Claude Code couldn't start (it exited with code 1). Check it in Settings › Agents.",
      ),
    )
    expect((failure as Error).cause).toBe(exit)
  })

  it('finds the code on a cause, as a wrapped start error carries it', () => {
    const exit = Object.assign(new Error('exited'), { startExitCode: 2 })
    expect(startExitCode(new Error('wrapped', { cause: exit }))).toBe(2)
    expect(
      (agentStartFailure(new Error('wrapped', { cause: exit }), 'Codex') as Error).message,
    ).toBe("Codex couldn't start (it exited with code 2). Check it in Settings › Agents.")
  })

  it('keeps every other error as it is', () => {
    const plain = new Error('Claude Code process exited with code 1')
    expect(agentStartFailure(plain, 'Claude Code')).toBe(plain)
    const reason = new Error('Codex exited (code 1): CODEX_HOME points to "x"')
    expect(agentStartFailure(reason, 'Codex')).toBe(reason)
    expect(agentStartFailure('text', 'Codex')).toBe('text')
    expect(startExitCode(Object.assign(new Error('x'), { startExitCode: 'one' }))).toBeUndefined()
  })
})
