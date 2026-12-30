import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ContentBlockSchema,
  decodeSessionNotification,
  PromptResultSchema,
  RequestPermissionParamsSchema,
  SessionNotificationSchema,
  SessionUpdateSchema,
} from './protocol.js'

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * A frame as the transport hands it over: parsed JSON, in which a field is
 * absent or holds a value, never `undefined`.
 */
const wire = (frame: unknown): unknown =>
  frame === undefined ? undefined : JSON.parse(JSON.stringify(frame))

const chunk = (
  update: Record<string, unknown> = {},
  content: Record<string, unknown> = {},
  params: Record<string, unknown> = {},
) =>
  wire({
    sessionId: 'session-1',
    ...params,
    update: {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'hello', ...content },
      ...update,
    },
  })

/** Every kind of value a field can hold, right or wrong for it; `undefined` leaves it out. */
const PROBES = [undefined, null, 5, 'text', true, [], ['text'], {}, { type: 'text', text: 'x' }]

describe('what a newer agent sends', () => {
  const update = (fields: Record<string, unknown>) =>
    decodeSessionNotification({
      update: { sessionUpdate: 'tool_call', toolCallId: 'c', ...fields },
    })?.update

  it('keeps a step of a kind that is unknown here', () => {
    expect(update({ kind: 'deploy', title: 'Ship it', status: 'in_progress' })).toMatchObject({
      kind: 'other',
      title: 'Ship it',
      status: 'in_progress',
    })
  })

  it('ends a step whose unknown state says that it is over, and only that', () => {
    expect(update({ status: 'cancelled' })?.status).toBe('failed')
    expect(update({ status: 'queued' })?.status).toBeUndefined()
  })

  it('drops an unknown piece of content alone', () => {
    const text = { type: 'content', content: { type: 'text', text: 'done' } }
    expect(update({ content: [{ type: 'chart', points: [1] }, text] })?.content).toEqual([text])
  })

  it('still asks when a question or one of its answers is of an unknown kind', () => {
    const asked = RequestPermissionParamsSchema.parse({
      toolCall: { toolCallId: 'c', kind: 'deploy' },
      options: [
        { optionId: 'yes', kind: 'allow_once' },
        { optionId: 'day', kind: 'allow_for_a_day' },
      ],
    })
    expect(asked.toolCall?.kind).toBe('other')
    expect(asked.options).toEqual([
      { optionId: 'yes', kind: 'allow_once' },
      { optionId: 'day', kind: undefined },
    ])
  })

  it('ends a turn for a reason that is unknown here', () => {
    expect(PromptResultSchema.parse({ stopReason: 'budget' }).stopReason).toBe('budget')
  })
})

describe('decodeSessionNotification', () => {
  it('takes a text chunk without the schema and returns what the schema returns', () => {
    const frames = [
      chunk(),
      chunk({ sessionUpdate: 'agent_thought_chunk' }),
      chunk({}, { text: '' }),
      chunk({}, { type: undefined }),
      chunk({ messageId: 'message-1', _meta: { step: 1 } }, { annotations: null }, { _meta: {} }),
      chunk({}, {}, { sessionId: undefined }),
    ]
    const expected = frames.map((frame) => SessionNotificationSchema.parse(frame))
    const schema = vi.spyOn(SessionNotificationSchema, 'safeParse')

    expect(frames.map((frame) => decodeSessionNotification(frame))).toStrictEqual(expected)
    expect(schema).not.toHaveBeenCalled()
  })

  it('gives every other frame the schema decides the same result', () => {
    const frames: unknown[] = [
      ...PROBES,
      { sessionId: 'session-1' },
      chunk({ sessionUpdate: 'tool_call', toolCallId: 'call-1', kind: 'read', content: [] }),
      chunk({ sessionUpdate: 'usage_update', used: 10, size: 200, content: undefined }),
      chunk({ content: [{ type: 'content', content: { type: 'text', text: 'output' } }] }),
      chunk({}, { type: 'image', text: undefined, data: 'aGk=', mimeType: 'image/png' }),
    ]
    for (const probe of PROBES) {
      frames.push(chunk({}, {}, { sessionId: probe }), chunk({}, {}, { update: probe }))
      for (const key of Object.keys(SessionUpdateSchema.shape)) {
        frames.push(chunk({ [key]: probe }))
      }
      for (const key of Object.keys(ContentBlockSchema.shape)) {
        frames.push(chunk({}, { [key]: probe }))
      }
    }

    for (const frame of frames) {
      expect(decodeSessionNotification(frame)).toStrictEqual(
        SessionNotificationSchema.safeParse(frame).data,
      )
    }
  })
})
