import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ContentBlockSchema,
  decodeSessionNotification,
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
