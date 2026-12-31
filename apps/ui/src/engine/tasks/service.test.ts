import type { HostMessage } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { Connection, ProjectsStore } from '../core/types'
import { createTasksService } from './service'

const task = { threadId: 'th1', id: 'b1', description: 'python -m http.server 8765', startedAt: 5 }

function tasks(listed: (typeof task)[], stop?: () => Promise<unknown>, made?: string) {
  const told: HostMessage[] = []
  const server = { listed, down: false, ended: undefined as object[] | undefined }
  const resyncs = new Set<() => void>()
  const pushes = new Map<string, (data: never) => void>()
  const asked: { method: string; params: unknown }[] = []
  const request = vi.fn(async (method: string, params: unknown) => {
    asked.push({ method, params })
    if (method === 'backgroundTasks.list') {
      if (server.down) throw new Error('Not connected.')
      return { tasks: server.listed, ...(server.ended ? { ended: server.ended } : {}) }
    }
    if (method === 'backgroundTasks.stop') return stop ? stop() : {}
    throw new Error(`No answer for ${method}`)
  })
  const on = vi.fn((channel: string, listener: (data: never) => void) => {
    pushes.set(channel, listener)
    return () => {}
  })
  let title = 'Small game'
  const changed = new Set<() => void>()
  const projects = {
    session: (id: string) => (id === 'th1' ? { session: { title } } : undefined),
    subscribe: (listener: () => void) => {
      changed.add(listener)
      return () => changed.delete(listener)
    },
  } as unknown as Pick<ProjectsStore, 'session' | 'subscribe'>
  const service = createTasksService({
    connection: {
      request,
      on,
      onResync: (listener: () => void) => resyncs.add(listener),
    } as unknown as Pick<Connection, 'request' | 'on' | 'onResync'>,
    projects,
    // `made`: the window started the chat itself, and knows it by the id it gave it then.
    chats: {
      uiOf: (thread) => (made && thread === 'th1' ? made : thread),
      threadOf: (ui) => (ui === (made ?? 'th1') ? 'th1' : undefined),
    },
    emit: (message) => told.push(message),
  })
  const push = (data: { tasks: (typeof task)[]; ended?: object[] }) =>
    (pushes.get('backgroundTasks.changed') as (data: unknown) => void)(data)
  const rename = (next: string) => {
    title = next
    for (const listener of changed) listener()
  }
  const reconnect = () => resyncs.forEach((listener) => listener())
  return { told, asked, service, push, rename, server, reconnect }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('background tasks for the Tasks tool', () => {
  it('passes on what kind each is, its command and the row it belongs to', async () => {
    const more = { kind: 'workflow', command: 'gh run watch', itemId: 'call-1' }
    const { told, service } = tasks([{ ...task, ...more }, task])
    service.handle({ type: 'tasks.watch' })
    await flush()
    const { itemId: item, ...rest } = more
    const chat = 'Small game'
    expect(told).toEqual([
      {
        type: 'tasks.list',
        tasks: [
          { ...task, chat, ...rest, item },
          { ...task, chat },
        ],
      },
    ])
  })

  it('lists the server’s tasks by their chat once watched, and after each change', async () => {
    const { told, service, push, rename } = tasks([task])
    push({ tasks: [task] })
    // Nobody watches yet: nothing is told.
    expect(told).toEqual([])
    service.handle({ type: 'tasks.watch' })
    await flush()
    expect(told).toEqual([
      {
        type: 'tasks.list',
        tasks: [{ ...task, chat: 'Small game' }],
      },
    ])
    push({ tasks: [] })
    expect(told.at(-1)).toEqual({ type: 'tasks.list', tasks: [] })
    push({ tasks: [task] })
    rename('Paper plane game')
    expect(told.at(-1)).toEqual({
      type: 'tasks.list',
      tasks: [{ ...task, chat: 'Paper plane game' }],
    })
    // The same list twice is told once.
    const count = told.length
    push({ tasks: [task] })
    expect(told).toHaveLength(count)
  })

  it('passes on how tasks ended, with why one failed and no more than is known', async () => {
    const { told, service, push, server } = tasks([task], undefined, 'made-here')
    const end = { ...task, endedAt: 9 }
    server.ended = [{ ...end, id: 'b0' }]
    service.handle({ type: 'tasks.watch' })
    await flush()
    expect(told.at(-1)).toMatchObject({
      ended: [{ threadId: 'made-here', id: 'b0', endedAt: 9 }],
    })
    const output = '\u001b[31mError: no such file\u001b[0m\nbye'
    push({ tasks: [], ended: [{ ...end, how: 'failed', exitCode: 2, output }] })
    const failed = {
      threadId: 'made-here',
      id: 'b1',
      endedAt: 9,
      how: 'failed',
      code: 2,
      why: 'Error: no such file',
      output: 'Error: no such file\nbye',
    }
    expect(told.at(-1)).toEqual({ type: 'tasks.list', tasks: [], ended: [failed] })
    // More of one that is off the list already is told too, though the list is the same.
    push({ tasks: [], ended: [{ ...end, how: 'stopped' }] })
    expect(told.at(-1)).toMatchObject({ ended: [{ id: 'b1', how: 'stopped' }] })
  })

  it('reads the list again after a reconnect, and keeps it when that read fails', async () => {
    const { told, asked, service, server, reconnect } = tasks([task])
    // Nobody watches: a reconnect asks nothing.
    reconnect()
    expect(asked).toEqual([])
    service.handle({ type: 'tasks.watch' })
    await flush()
    // The connection drops again during the read: the tasks may well still run.
    server.down = true
    reconnect()
    await flush()
    expect(told.at(-1)).toEqual({ type: 'tasks.list', tasks: [{ ...task, chat: 'Small game' }] })
    // The server started again: its agents and their tasks are gone.
    server.down = false
    server.listed = []
    reconnect()
    await flush()
    expect(told.at(-1)).toEqual({ type: 'tasks.list', tasks: [] })
  })

  it('takes a task off that the server no longer knew when it was stopped', async () => {
    const { told, service, server } = tasks([task])
    service.handle({ type: 'tasks.watch' })
    await flush()
    server.listed = []
    service.handle({ type: 'tasks.stop', threadId: 'th1', taskId: 'b1' })
    await flush()
    expect(told.at(-1)).toEqual({ type: 'tasks.list', tasks: [] })
  })

  it('names the chat a window made by the id that window has for it', async () => {
    const no = () => Promise.reject(new Error('No.'))
    const { told, asked, service } = tasks([task], no, 'new-1')
    service.handle({ type: 'tasks.watch' })
    await flush()
    expect(told).toEqual([
      { type: 'tasks.list', tasks: [{ ...task, threadId: 'new-1', chat: 'Small game' }] },
    ])
    service.handle({ type: 'tasks.stop', threadId: 'new-1', taskId: 'b1' })
    await flush()
    expect(asked.at(-1)!.params).toEqual({ threadId: 'th1', taskId: 'b1' })
    expect(told.at(-1)).toMatchObject({ type: 'tasks.stopFailed', threadId: 'new-1' })
  })

  it('asks the server to stop one, and says so when it cannot', async () => {
    const { told, asked, service } = tasks([task], () =>
      Promise.reject(new Error('This agent cannot stop a background task.')),
    )
    service.handle({ type: 'tasks.stop', threadId: 'th1', taskId: 'b1' })
    await flush()
    expect(asked).toEqual([
      { method: 'backgroundTasks.stop', params: { threadId: 'th1', taskId: 'b1' } },
    ])
    expect(told).toEqual([
      {
        type: 'tasks.stopFailed',
        threadId: 'th1',
        taskId: 'b1',
        error: 'This agent cannot stop a background task.',
      },
    ])
  })
})
