import type { HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Connection, ServerProject } from '../core/types'
import { COMMAND_HOLDS_MS } from './background'
import { createShellService, serverRunningCount, STOP_TURNS_TIMEOUT_MS } from './service'

type Session = ServerProject['sessions'][number]

const session = (over: Partial<Session> & { id: string }): Session => ({
  title: 'A chat',
  provider: 'codex',
  createdAt: 1,
  running: false,
  ...over,
})

const project = (sessions: Session[]): ServerProject => ({
  path: 'E:/work/app',
  name: 'app',
  pinned: false,
  createdAt: 1,
  sessions,
})

/** A server that answers from these tables, and remembers what it was asked. */
function server(answers: Record<string, (params: { threadId?: string }) => unknown>) {
  const asked: { method: string; params: unknown }[] = []
  const request = vi.fn(async (method: string, params: { threadId?: string }) => {
    asked.push({ method, params })
    const answer = answers[method]
    if (!answer) throw new Error(`No answer for ${method}`)
    return answer(params)
  })
  return { asked, connection: { request } as unknown as Pick<Connection, 'request'> }
}

function shell(answers: Record<string, (params: { threadId?: string }) => unknown>) {
  const told: HostMessage[] = []
  const { asked, connection } = server(answers)
  const service = createShellService({ connection, emit: (message) => told.push(message) })
  return { told, asked, service }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('serverRunningCount', () => {
  it('counts turns under way, also those waiting on you, never a queue on its own', () => {
    const projects = [
      project([
        session({ id: 'a', running: true }),
        session({ id: 'b', status: 'starting' }),
        session({ id: 'c', status: 'approval' }),
        session({ id: 'd', status: 'input' }),
        session({ id: 'e', status: 'queued' }),
        session({ id: 'f', status: 'failed' }),
        session({ id: 'g', status: 'idle' }),
      ]),
      // The same chat listed twice counts once.
      project([session({ id: 'a', running: true, status: 'working' })]),
    ]
    expect(serverRunningCount(projects)).toBe(4)
  })

  it('counts a chat whose helpers go on after its turn, and one whose command is still young', () => {
    const now = 10 * COMMAND_HOLDS_MS
    const command = (newestCommandAt: number) => ({
      agents: 0,
      commands: 1,
      since: 1,
      newestCommandAt,
    })
    const count = (over: Partial<Session>) =>
      serverRunningCount([project([session({ id: 'a', ...over })])], now)
    expect(count({ background: { agents: 2, commands: 0, since: 1 } })).toBe(1)
    expect(count({ background: command(now - COMMAND_HOLDS_MS + 1) })).toBe(1)
    // A local server started this morning holds no update back.
    expect(count({ background: command(now - COMMAND_HOLDS_MS) })).toBe(0)
    // Once, however many reasons a chat has.
    expect(count({ running: true, background: command(now) })).toBe(1)
  })
})

describe('shell.running', () => {
  it('answers with the server’s own count', async () => {
    const { told, service } = shell({
      'projects.list': () => ({ projects: [project([session({ id: 'a', running: true })])] }),
    })
    service.handle({ type: 'shell.running', id: 'ask-1' })
    await vi.runAllTimersAsync()
    expect(told).toEqual([{ type: 'shell.runningCount', id: 'ask-1', count: 1 }])
  })

  it('says that chats go on after an update, unless that is switched off', async () => {
    for (const [continueAfterRestart, goOn] of [
      [undefined, { goOn: true }],
      [false, {}],
    ] as const) {
      const { told, service } = shell({
        'projects.list': () => ({ projects: [] }),
        'subagents.settings': () => ({ continueAfterRestart }),
      })
      service.handle({ type: 'shell.running', id: 'ask-1' })
      await vi.runAllTimersAsync()
      expect(told).toEqual([{ type: 'shell.runningCount', id: 'ask-1', count: 0, ...goOn }])
    }
  })

  it('answers with no count when the server can’t say', async () => {
    const { told, service } = shell({})
    service.handle({ type: 'shell.running', id: 'ask-2' })
    await vi.runAllTimersAsync()
    expect(told).toEqual([{ type: 'shell.runningCount', id: 'ask-2' }])
  })
})

describe('shell.stop', () => {
  it('stops each running turn whose chat holds no queued prompt', async () => {
    const queues: Record<string, unknown[]> = { a: [], b: [{ id: 'q1' }] }
    const { told, asked, service } = shell({
      'projects.list': () => ({
        projects: [
          project([
            session({ id: 'a', running: true }),
            session({ id: 'b', running: true }),
            session({ id: 'c', status: 'queued' }),
          ]),
        ],
      }),
      'thread.queue': ({ threadId }) => ({ items: queues[threadId ?? ''] ?? [], canSteer: false }),
      'thread.interrupt': () => ({}),
    })
    service.handle({ type: 'shell.stop', id: 'ask-3' })
    await vi.runAllTimersAsync()
    expect(asked.filter((one) => one.method === 'thread.interrupt')).toEqual([
      { method: 'thread.interrupt', params: { threadId: 'a' } },
    ])
    expect(asked.some((one) => (one.params as { threadId?: string }).threadId === 'c')).toBe(false)
    expect(told).toEqual([{ type: 'shell.stopped', id: 'ask-3' }])
  })

  it('answers when the time an agent is given is up', async () => {
    const { told, service } = shell({
      'projects.list': () => new Promise(() => {}),
    })
    service.handle({ type: 'shell.stop', id: 'ask-4' })
    await vi.advanceTimersByTimeAsync(STOP_TURNS_TIMEOUT_MS - 1)
    expect(told).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(told).toEqual([{ type: 'shell.stopped', id: 'ask-4' }])
  })

  it('answers when the server fails', async () => {
    const { told, service } = shell({})
    service.handle({ type: 'shell.stop', id: 'ask-5' })
    await vi.runAllTimersAsync()
    expect(told).toEqual([{ type: 'shell.stopped', id: 'ask-5' }])
  })
})

describe('shell.source', () => {
  it('passes the server’s comparison on', async () => {
    const check = { localCommit: 'abc1234', upToDate: true }
    const { told, service } = shell({ 'system.updateCheck': () => check })
    service.handle({ type: 'shell.source', id: 'ask-6' })
    await vi.runAllTimersAsync()
    expect(told).toEqual([{ type: 'shell.sourceChecked', id: 'ask-6', check }])
  })

  it('says why when it couldn’t ask', async () => {
    const { told, service } = shell({})
    service.handle({ type: 'shell.source', id: 'ask-7' })
    await vi.runAllTimersAsync()
    expect(told).toEqual([
      {
        type: 'shell.sourceChecked',
        id: 'ask-7',
        check: { error: 'No answer for system.updateCheck' },
      },
    ])
  })
})
