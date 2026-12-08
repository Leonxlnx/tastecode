import type { FeedbackDraft, HostMessage } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../../../../web/src/test-transport.js'
import { createConnection } from '../core/connection'
import type { ProjectsStore } from '../core/types'
import { createFeedbackService } from './service'

const T0 = 1_800_000_000_000

const projects = {
  session: (id: string) =>
    id === 'thread-1'
      ? {
          session: { id: 'thread-1', provider: 'claude-code', model: 'claude-opus-4-5' },
          project: {},
        }
      : undefined,
} as unknown as ProjectsStore

const DRAFT: FeedbackDraft = {
  kind: 'bug',
  message: 'The diff in C:\\Users\\me\\code\\app jumps.',
  email: ' me@example.com ',
  includeError: true,
  includeDiagnostics: true,
  from: 'slash_command',
  chat: 'thread-1',
  surface: 'chat',
}

function setup(resolver: TestRequestResolver) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: HostMessage[] = []
  const feedback = createFeedbackService({
    connection,
    projects,
    emit: (message) => said.push(message),
    now: () => T0,
  })
  connection.connect()
  const of = <T extends HostMessage['type']>(type: T) =>
    said.filter((message): message is Extract<HostMessage, { type: T }> => message.type === type)
  return { transport, feedback, said, of }
}

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

describe('the feedback half of the engine', () => {
  it('says at once that it doesn’t know yet, then whether this build can send feedback', async () => {
    const t = setup(() => ({ enabled: true }))
    t.feedback.handle({ type: 'feedback.watch' })
    expect(t.of('feedback.status')[0]!.status).toEqual({ known: false, enabled: false })
    await settle()
    expect(t.of('feedback.status').at(-1)!.status).toEqual({ known: true, enabled: true })
  })

  it('counts a wait the server names from when it said so', async () => {
    const t = setup(() => ({ enabled: true, retryAfterMs: 20_000 }))
    t.feedback.handle({ type: 'feedback.watch' })
    await settle()
    expect(t.of('feedback.status').at(-1)!.status.waitUntil).toBe(T0 + 20_000)
  })

  it('reads a server that doesn’t know feedback as one that can’t send it', async () => {
    const t = setup(() => {
      throw new Error('Unknown method: feedback.status')
    })
    t.feedback.handle({ type: 'feedback.watch' })
    await settle()
    expect(t.of('feedback.status').at(-1)!.status).toEqual({
      known: true,
      enabled: false,
      reason: 'not_configured',
    })
  })

  it('asks the server again when a connection opens', async () => {
    const t = setup(() => ({ enabled: false, reason: 'paused' }))
    t.feedback.handle({ type: 'feedback.watch' })
    await settle()
    t.transport.emitState('reconnecting')
    t.transport.emitState('open')
    await settle()
    expect(t.transport.requests.filter((r) => r.method === 'feedback.status')).toHaveLength(2)
  })

  it('previews a draft as the server takes it: the chat’s agent and model, never its words', async () => {
    const t = setup((method, params) => {
      if (method === 'feedback.preview') {
        expect(params).toEqual({
          kind: 'bug',
          message: DRAFT.message,
          email: 'me@example.com',
          // No error to attach: nothing is.
          includeError: false,
          includeDiagnostics: true,
          context: {
            source: 'slash_command',
            threadId: 'thread-1',
            provider: 'claude-code',
            model: 'claude-opus-4-5',
            surface: 'chat',
          },
        })
        return { payload: '{\n  "message": "The diff in ~/[path] jumps."\n}', redactions: 1 }
      }
      throw new Error(`unexpected ${method}`)
    })
    t.feedback.handle({ type: 'feedback.preview', id: 'preview-4', draft: DRAFT })
    await settle()
    expect(t.of('feedback.previewed')).toEqual([
      {
        type: 'feedback.previewed',
        id: 'preview-4',
        payload: '{\n  "message": "The diff in ~/[path] jumps."\n}',
        redactions: 1,
      },
    ])
  })

  it('sends a draft once under its id, then asks again whether more can be sent', async () => {
    const t = setup((method, params) => {
      if (method === 'feedback.submit') {
        expect((params as { submissionId: string }).submissionId).toBe(
          '6f2b1c9e-8d4a-4f1e-9c3b-2a7d5e6f8a90',
        )
        return { ok: true }
      }
      if (method === 'feedback.status') return { enabled: true, retryAfterMs: 30_000 }
      throw new Error(`unexpected ${method}`)
    })
    t.feedback.handle({ type: 'feedback.watch' })
    t.feedback.handle({
      type: 'feedback.send',
      id: '6f2b1c9e-8d4a-4f1e-9c3b-2a7d5e6f8a90',
      draft: { ...DRAFT, error: { kind: 'turn', message: 'Codex exited with code 1' } },
    })
    await settle()
    expect(t.of('feedback.sent')).toEqual([
      { type: 'feedback.sent', id: '6f2b1c9e-8d4a-4f1e-9c3b-2a7d5e6f8a90', ok: true },
    ])
    expect(t.transport.requests.map((r) => r.method)).toEqual([
      'feedback.status',
      'feedback.submit',
      'feedback.status',
    ])
    expect(t.of('feedback.status').at(-1)!.status.waitUntil).toBe(T0 + 30_000)
  })

  it('says why a send didn’t happen, and when it can be tried again', async () => {
    const t = setup((method) => {
      if (method === 'feedback.submit')
        return {
          ok: false,
          code: 'rate_limited',
          message: 'Too many reports. Try again in 2 minutes.',
          retryAfterMs: 120_000,
        }
      return { enabled: true }
    })
    t.feedback.handle({
      type: 'feedback.send',
      id: 'a7b8c9d0-1e2f-4a3b-8c4d-5e6f7a8b9c0d',
      draft: DRAFT,
    })
    await settle()
    expect(t.of('feedback.sent')).toEqual([
      {
        type: 'feedback.sent',
        id: 'a7b8c9d0-1e2f-4a3b-8c4d-5e6f7a8b9c0d',
        ok: false,
        failure: 'rate_limited',
        message: 'Too many reports. Try again in 2 minutes.',
        waitUntil: T0 + 120_000,
      },
    ])
  })

  it('says when its own server didn’t answer, and whether the draft may have arrived', async () => {
    const lost = new Error('The connection dropped')
    lost.name = 'IndeterminateRequestError'
    let error = lost
    const t = setup((method) => {
      if (method === 'feedback.submit') throw error
      return { enabled: true }
    })
    t.feedback.handle({
      type: 'feedback.send',
      id: 'a7b8c9d0-1e2f-4a3b-8c4d-5e6f7a8b9c0d',
      draft: DRAFT,
    })
    await settle()
    error = new Error('Not connected')
    t.feedback.handle({
      type: 'feedback.send',
      id: 'b7b8c9d0-1e2f-4a3b-8c4d-5e6f7a8b9c0d',
      draft: DRAFT,
    })
    await settle()
    expect(t.of('feedback.sent').map(({ ok, failure, lost }) => ({ ok, failure, lost }))).toEqual([
      { ok: false, failure: 'unreachable', lost: true },
      { ok: false, failure: 'unreachable', lost: undefined },
    ])
  })
})
