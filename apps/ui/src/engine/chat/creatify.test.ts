import { CREATIFY_MESSAGE_PREFIX, CREATIFY_PATH, type HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The classic client's fake transport: it checks every request and answer against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { withCreatify } from '../../features/composer/creatify'
import { createConnection } from '../core/connection'
import type { MethodName } from '../core/dev'
import { createProjectsStore } from '../core/projects'
import type { Kept, RosterStore } from '../core/types'
import { createChatService } from './service'

const roster = {
  known: true,
  sources: () => [],
  source: () => undefined,
  defaults: () => ({ source: 'codex', model: '' }),
  activeAccount: () => undefined,
  subscribe: () => () => {},
} satisfies RosterStore

const kept: Kept = { getItem: () => null, setItem: () => undefined }

function engine() {
  const answers: Partial<Record<MethodName, () => unknown>> = {
    'projects.list': () => ({ projects: [] }),
    'projects.createChatFolder': () => ({
      path: 'E:/data/chats/new',
      name: 'new',
      pinned: false,
      createdAt: 9,
      chat: true,
    }),
    'thread.start': () => ({ threadId: 'th-new' }),
    'thread.sendTurn': () => ({ queued: false, turnId: 't1' }),
    'thread.rename': () => ({}),
    'backgroundModel.generateTitle': () => ({ title: 'Named', applied: true }),
    'thread.history': () => ({
      events: [],
      running: false,
      page: { olderCursor: null, snapshotSeq: 0 },
    }),
    'thread.settings': () => ({}),
    'thread.queue': () => ({ items: [], canSteer: false }),
  }
  const resolver: TestRequestResolver = (method) => {
    const answer = answers[method]
    if (!answer) throw new Error(`Unhandled test request: ${method}`)
    return answer()
  }
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const out: HostMessage[] = []
  const service = createChatService({
    connection,
    projects: createProjectsStore(connection),
    roster,
    emit: (message) => out.push(message),
    kept,
  })
  const asked = (method: MethodName) =>
    transport.requests.filter((one) => one.method === method).map((one) => one.params)
  return { service, out, asked }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a message sent with Creatify on', () => {
  it('carries the marker to the server among its attachments, and doesn’t show it', async () => {
    const { service, out, asked } = engine()
    service.handle({ type: 'chat.watch' })
    await vi.advanceTimersByTimeAsync(0)
    service.handle({
      type: 'chat.send',
      chat: 'ui-1',
      parts: withCreatify([{ text: 'A landing page for a bakery' }]),
      setup: { agent: 'codex', model: '', effort: '', mode: 'auto' },
      cwd: '',
    })
    service.handle({ type: 'chat.open', chat: 'ui-1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(asked('thread.sendTurn')).toEqual([
      expect.objectContaining({
        threadId: 'th-new',
        text: 'A landing page for a bakery',
        attachments: [CREATIFY_PATH],
      }),
    ])
    const history = out.find(
      (message): message is Extract<HostMessage, { type: 'chat.history' }> =>
        message.type === 'chat.history',
    )
    expect(history?.items[0]).toMatchObject({
      // Its id says it, for sending it again: the server takes the marker off.
      id: expect.stringMatching(new RegExp(`^${CREATIFY_MESSAGE_PREFIX}.`)),
      kind: 'user',
      parts: [{ text: 'A landing page for a bakery' }],
    })
  })
})
