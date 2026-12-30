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

  it('carries the last line the agent wrote, as a sentence of its own', () => {
    const exit = Object.assign(new Error('Claude Code process exited with code 1'), {
      startExitCode: 1,
      startExitDetail: 'Invalid API key · Please run /login',
    })
    expect((agentStartFailure(exit, 'Claude Code') as Error).message).toBe(
      "Claude Code couldn't start (it exited with code 1): Invalid API key · Please run /login. Check it in Settings › Agents.",
    )
    // Its own full stop stays the only one.
    const stopped = Object.assign(new Error('x'), {
      startExitCode: 2,
      startExitDetail: 'Bad flag.',
    })
    expect((agentStartFailure(stopped, 'Codex') as Error).message).toBe(
      "Codex couldn't start (it exited with code 2): Bad flag. Check it in Settings › Agents.",
    )
  })

  it('takes one line of a longer tail, and cuts a very long one', () => {
    const tail = Object.assign(new Error('x'), {
      startExitCode: 1,
      startExitDetail: 'first line\n\n  at main (cli.js:1)\r\n  the last one  \n\n',
    })
    expect((agentStartFailure(tail, 'Claude Code') as Error).message).toBe(
      "Claude Code couldn't start (it exited with code 1): the last one. Check it in Settings › Agents.",
    )
    const long = Object.assign(new Error('x'), {
      startExitCode: 1,
      startExitDetail: `${'word '.repeat(80)}end`,
    })
    const said = (agentStartFailure(long, 'Claude Code') as Error).message
    const line = said.slice(said.indexOf('): ') + 3, said.indexOf(' Check it in'))
    expect(line.length).toBeLessThanOrEqual(201)
    // cut with an ellipsis, which ends the sentence
    expect(line.endsWith('…')).toBe(true)
    // Nothing but blanks is nothing written.
    const blank = Object.assign(new Error('x'), { startExitCode: 1, startExitDetail: ' \n\t' })
    expect((agentStartFailure(blank, 'Codex') as Error).message).toBe(
      "Codex couldn't start (it exited with code 1). Check it in Settings › Agents.",
    )
  })

  it('says that the program is not there, also when a cause or only the text tells it', () => {
    const missing = Object.assign(new Error('spawn /usr/bin/codex ENOENT'), {
      code: 'ENOENT',
      syscall: 'spawn /usr/bin/codex',
    })
    const said =
      "Codex isn't installed on this computer, or can't be found. Check it in Settings › Agents."
    const failure = agentStartFailure(missing, 'Codex') as Error
    expect(failure.message).toBe(said)
    expect(failure.cause).toBe(missing)
    const wrapped = new Error('Codex could not start', { cause: missing })
    expect((agentStartFailure(wrapped, 'Codex') as Error).message).toBe(said)
    const worded = new Error('Failed to spawn Codex: spawn codex ENOENT')
    expect((agentStartFailure(worded, 'Codex') as Error).message).toBe(said)
  })

  it('keeps every other error as it is', () => {
    // A file the agent did not find is not the agent missing.
    const file = Object.assign(new Error("ENOENT: no such file, open 'config.toml'"), {
      code: 'ENOENT',
      syscall: 'open',
    })
    expect(agentStartFailure(file, 'Codex')).toBe(file)
    const plain = new Error('Claude Code process exited with code 1')
    expect(agentStartFailure(plain, 'Claude Code')).toBe(plain)
    const reason = new Error('Codex exited (code 1): CODEX_HOME points to "x"')
    expect(agentStartFailure(reason, 'Codex')).toBe(reason)
    expect(agentStartFailure('text', 'Codex')).toBe('text')
    expect(startExitCode(Object.assign(new Error('x'), { startExitCode: 'one' }))).toBeUndefined()
  })
})
