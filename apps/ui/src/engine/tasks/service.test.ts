import type { HostMessage } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { Connection, ProjectsStore } from '../core/types'
import { createTasksService } from './service'

const task = { threadId: 'th1', id: 'b1', description: 'python -m http.server 8765', startedAt: 5 }

function tasks(listed: (typeof task)[], stop?: () => Promise<unknown>) {
  const told: HostMessage[] = []
  const pushes = new Map<string, (data: never) => void>()
  const asked: { method: string; params: unknown }[] = []
  const request = vi.fn(async (method: string, params: unknown) => {
    asked.push({ method, params })
    if (method === 'backgroundTasks.list') return { tasks: listed }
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
    connection: { request, on } as unknown as Pick<Connection, 'request' | 'on'>,
    projects,
    emit: (message) => told.push(message),
  })
  const push = (data: { tasks: (typeof task)[] }) =>
    (pushes.get('backgroundTasks.changed') as (data: unknown) => void)(data)
  const rename = (next: string) => {
    title = next
    for (const listener of changed) listener()
  }
  return { told, asked, service, push, rename }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('background tasks for the Tasks tool', () => {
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
