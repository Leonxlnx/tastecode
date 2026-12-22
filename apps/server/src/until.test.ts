import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import type { ThreadUntil } from '@harness/contracts'
import {
  commandMissing,
  endedByRestart,
  outputTail,
  runUntilCheck,
  untilPrompt,
  UntilRuns,
  type UntilCheck,
} from './until.js'

const settle = () => new Promise<void>((resolve) => setTimeout(resolve))
const FAILED: UntilCheck = { kind: 'failed', code: 1, output: '1 test failed' }

/** `answers`: how each run of the command goes, in order; one held back is a promise. */
function fixture(...answers: Array<UntilCheck | Promise<UntilCheck>>) {
  const state = {
    stands: 'rests' as 'rests' | 'busy' | 'held',
    refuse: undefined as Error | undefined,
  }
  const ran: string[] = []
  const signals: AbortSignal[] = []
  const prompts: string[] = []
  const said: string[] = []
  const kept: unknown[] = []
  const views: Array<ThreadUntil | null> = []
  const runs = new UntilRuns({
    stands: async () => state.stands,
    run: async (threadId, command, signal) => {
      ran.push(`${threadId}: ${command}`)
      signals.push(signal)
      return answers.shift() ?? FAILED
    },
    prompt: async (_threadId, text) => {
      if (state.refuse) throw state.refuse
      prompts.push(text)
    },
    say: (_threadId, text) => said.push(text),
    changed: (_threadId, until) => views.push(until),
    keep: (list) => kept.push(list),
    now: () => 7,
  })
  /** The agent works on what it was sent and finishes. */
  const turn = async (well = true) => {
    runs.turnStarted('chat')
    runs.turnEnded('chat', well)
    await settle()
  }
  return { runs, state, ran, signals, prompts, said, kept, views, turn }
}

describe('working until a command passes', () => {
  it('sends the agent on while it fails, and says so once it passes', async () => {
    const f = fixture(FAILED, FAILED, { kind: 'passed' })
    f.runs.set('chat', 'pnpm test')
    await settle()
    expect(f.prompts).toHaveLength(1)
    expect(f.prompts[0]).toContain('    pnpm test')
    expect(f.prompts[0]).toContain('1 test failed')
    expect(f.prompts[0]).toContain('(1 of 5)')
    expect(f.runs.view('chat')).toMatchObject({ phase: 'working', round: 1, rounds: 5 })
    await f.turn()
    expect(f.prompts[1]).toContain('(2 of 5)')
    await f.turn()
    expect(f.prompts).toHaveLength(2)
    expect(f.said).toEqual(['“pnpm test” passes after 2 rounds.'])
    expect(f.runs.view('chat')).toBeNull()
    expect(f.views.at(-1)).toBeNull()
    // Nothing runs after its end.
    await f.turn()
    expect(f.ran).toHaveLength(3)
  })

  it('stops after its rounds, having looked once more after the last', async () => {
    const f = fixture()
    f.runs.set('chat', 'pnpm test', 2)
    await settle()
    await f.turn()
    expect(f.prompts).toHaveLength(2)
    await f.turn()
    expect(f.prompts).toHaveLength(2)
    expect(f.ran).toHaveLength(3)
    expect(f.said).toEqual(['Stopped after 2 rounds. “pnpm test” still fails.'])
  })

  it('waits for the agent and for the user’s own messages before it runs', async () => {
    const f = fixture({ kind: 'passed' })
    f.state.stands = 'busy'
    f.runs.set('chat', 'pnpm test')
    await settle()
    await f.turn()
    expect(f.ran).toEqual([])
    f.state.stands = 'rests'
    await f.turn()
    expect(f.ran).toEqual(['chat: pnpm test'])
    expect(f.said).toEqual(['“pnpm test” passes.'])
  })

  it('sends nothing when the user wrote while it ran, and counts no round for it', async () => {
    let answer!: (check: UntilCheck) => void
    const f = fixture(new Promise((resolve) => (answer = resolve)))
    f.runs.set('chat', 'pnpm test')
    await settle()
    expect(f.runs.view('chat')?.phase).toBe('checking')
    f.state.stands = 'busy'
    answer(FAILED)
    await settle()
    expect(f.prompts).toEqual([])
    expect(f.runs.view('chat')).toMatchObject({ phase: 'working', round: 0 })
  })

  it('says that it waits for the user while their messages are held', async () => {
    const f = fixture({ kind: 'passed' })
    f.state.stands = 'held'
    f.runs.set('chat', 'pnpm test')
    await settle()
    expect(f.ran).toEqual([])
    expect(f.runs.view('chat')?.phase).toBe('paused')
    f.state.stands = 'rests'
    await f.turn()
    expect(f.said).toEqual(['“pnpm test” passes.'])
  })

  it('ends a check under way when a turn starts, and takes nothing from it', async () => {
    let answer!: (check: UntilCheck) => void
    const f = fixture(new Promise((resolve) => (answer = resolve)))
    f.runs.set('chat', 'pnpm test')
    await settle()
    f.runs.turnStarted('chat')
    expect(f.signals[0]!.aborted).toBe(true)
    answer({ kind: 'passed' })
    await settle()
    expect(f.said).toEqual([])
    expect(f.runs.view('chat')).toMatchObject({ phase: 'working' })
  })

  it('pauses after a turn that was stopped or failed, until one ends well', async () => {
    const f = fixture()
    f.runs.set('chat', 'pnpm test')
    await settle()
    await f.turn(false)
    expect(f.runs.view('chat')?.phase).toBe('paused')
    expect(f.ran).toHaveLength(1)
    await f.turn()
    expect(f.ran).toHaveLength(2)
  })

  it('pauses with the reason when the agent takes no prompt', async () => {
    const f = fixture()
    f.state.refuse = new Error('The agent is signed out.')
    f.runs.set('chat', 'pnpm test')
    await settle()
    expect(f.runs.view('chat')?.phase).toBe('paused')
    expect(f.said).toEqual(['“pnpm test” still fails. The agent is signed out.'])
  })

  it('ends when there is no such command', async () => {
    const f = fixture({ kind: 'missing', output: 'nope: command not found\n' })
    f.runs.set('chat', 'nope')
    await settle()
    expect(f.prompts).toEqual([])
    expect(f.said).toEqual(['“nope” could not run. nope: command not found'])
    expect(f.runs.view('chat')).toBeNull()
  })

  it('ends on Stop with the command under way, and says nothing', async () => {
    const f = fixture(new Promise<UntilCheck>(() => undefined))
    f.runs.set('chat', 'pnpm test')
    await settle()
    f.runs.stop('chat')
    expect(f.signals[0]!.aborted).toBe(true)
    expect(f.runs.view('chat')).toBeNull()
    expect(f.said).toEqual([])
    expect(f.kept).toEqual([[{ threadId: 'chat', command: 'pnpm test' }], []])
  })

  it('takes the place of the one the chat had', async () => {
    const f = fixture(new Promise<UntilCheck>(() => undefined), { kind: 'passed' })
    f.runs.set('chat', 'pnpm lint')
    await settle()
    f.runs.set('chat', 'pnpm test')
    expect(f.signals[0]!.aborted).toBe(true)
    expect(f.runs.view('chat')?.command).toBe('pnpm test')
  })

  it('runs one command at a time across the app', async () => {
    let first!: (check: UntilCheck) => void
    const f = fixture(new Promise((resolve) => (first = resolve)), { kind: 'passed' })
    f.runs.set('chat', 'pnpm test')
    f.runs.set('other', 'pnpm lint')
    await settle()
    expect(f.ran).toEqual(['chat: pnpm test'])
    first({ kind: 'passed' })
    await settle()
    expect(f.ran).toEqual(['chat: pnpm test', 'other: pnpm lint'])
  })

  it('leaves what runs for the next start to tell when the app closes', async () => {
    const f = fixture(new Promise<UntilCheck>(() => undefined))
    f.runs.set('chat', 'pnpm test')
    await settle()
    f.runs.dispose()
    expect(f.signals[0]!.aborted).toBe(true)
    expect(f.kept).toEqual([[{ threadId: 'chat', command: 'pnpm test' }]])
    expect(endedByRestart('pnpm test')).toContain('“pnpm test”')
  })
})

describe('what the agent is sent', () => {
  it('has the end of the output without colours, and what a progress bar last showed', () => {
    expect(outputTail('\u001b[31mred\u001b[0m\r\n10%\r50%\r100%\n\n')).toBe('red\n100%')
    const long = outputTail(Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n'))
    expect(long.split('\n')).toHaveLength(60)
    expect(long.endsWith('line 499')).toBe(true)
    expect(outputTail('x'.repeat(1_000))).toHaveLength(300)
  })

  it('keeps the output inside its block', () => {
    const text = untilPrompt(
      { command: 'x', round: 1, rounds: 5 },
      { code: 2, output: 'a\n```\nb' },
    )
    expect(text).toContain('````text\na\n```\nb\n````')
    expect(text).toContain('fails with exit code 2')
  })

  it('says when the command did not end', () => {
    expect(untilPrompt({ command: 'x', round: 1, rounds: 5 }, { output: '' })).toMatch(
      /did not end within 10 minutes[^]*It printed nothing\./,
    )
  })
})

describe('running the command', () => {
  it('tells a missing command from one that fails', () => {
    const none = { found: () => false }
    const german =
      'Der Befehl "nope" ist entweder falsch geschrieben oder\r\nkonnte nicht gefunden werden.\r\n'
    expect(commandMissing('nope -x', 127, '', { platform: 'linux' })).toBe(true)
    expect(commandMissing('nope -x', 1, '', { platform: 'linux' })).toBe(false)
    expect(commandMissing('nope -x', 1, german, { platform: 'win32', ...none })).toBe(true)
    expect(commandMissing('nope -x', 9009, '', { platform: 'win32', ...none })).toBe(true)
    expect(commandMissing('nope', 1, german, { platform: 'win32', found: () => true })).toBe(false)
    expect(commandMissing('node', 1, '1 test failed', { platform: 'win32', ...none })).toBe(false)
  })

  // Real shells: a loaded computer takes long to start one.
  it(
    'runs in the folder through the shell and reads how it went',
    { timeout: 60_000 },
    async () => {
      const run = (script: string, limit?: number, signal = new AbortController().signal) =>
        runUntilCheck(`node -e "${script}"`, os.tmpdir(), signal, limit)
      await expect(run('process.exit(0)')).resolves.toEqual({ kind: 'passed' })
      await expect(
        run('console.log(process.env.CI, process.cwd()); process.exit(3)'),
      ).resolves.toMatchObject({ kind: 'failed', code: 3, output: expect.stringMatching(/^1 ./) })
      const late = await run('setInterval(() => {}, 1000)', 1_500)
      expect(late).toEqual({ kind: 'failed', output: '' })
      const stop = new AbortController()
      const stopped = run('setInterval(() => {}, 1000)', undefined, stop.signal)
      stop.abort()
      await expect(stopped).resolves.toMatchObject({ kind: 'failed' })
      vi.useRealTimers()
    },
  )
})
