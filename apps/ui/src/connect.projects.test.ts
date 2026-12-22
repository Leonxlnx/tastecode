import type { ClientMessage, HostMessage } from '@yolren/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const heard = vi.hoisted(() => new Set<(message: HostMessage) => void>())
const sent = vi.hoisted((): ClientMessage[] => [])
vi.mock('./host', async () => {
  const host = {
    available: true,
    send: (message: ClientMessage) => void sent.push(message),
    on: (listener: (message: HostMessage) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  }
  return {
    host,
    request: (make: (id: string) => ClientMessage) =>
      new Promise((resolve) => {
        host.on(resolve)
        host.send(make('ask-1'))
      }),
  }
})

const { cloneProject, createProject } = await import('./connect')

describe('a project called off', () => {
  beforeEach(() => {
    sent.length = 0
    heard.clear()
  })

  it.each([
    ['made', (signal: AbortSignal) => createProject('E:/code', 'shop', true, signal)],
    [
      'cloned',
      (signal: AbortSignal) =>
        cloneProject('E:/code', 'https://example.invalid/shop.git', undefined, signal),
    ],
  ])('tells the host while it is being %s', async (_how, start) => {
    const stop = new AbortController()
    const making = start(stop.signal)
    expect(sent).toHaveLength(1)
    stop.abort()
    expect(sent.slice(1)).toEqual([{ type: 'project.cancel', id: 'ask-1' }])
    for (const listener of heard)
      listener({ type: 'project.made', id: 'ask-1', error: 'Cancelled.' })
    await expect(making).resolves.toEqual({ error: 'Cancelled.' })
  })
})
