import { bench, describe } from 'vitest'
import { Streamer } from './events.js'
import {
  decodeSessionNotification,
  SessionNotificationSchema,
  type SessionNotification,
} from './protocol.js'

// A streamed answer is one `session/update` text chunk per delta. This is what
// the adapter itself spends on a chunk, from the parsed frame to the events it
// emits; the schema entry is what that cost before decodeSessionNotification.
// Run with `pnpm --filter @harness/adapter-acp exec vitest bench src/protocol.bench.ts`.

const OPTIONS = { iterations: 30, time: 0, warmupIterations: 10, warmupTime: 0 }
const CHUNK_COUNT = 20_000
const THOUGHT_COUNT = 2_000

const chunks = Array.from({ length: CHUNK_COUNT }, (_, index): unknown =>
  JSON.parse(
    JSON.stringify({
      sessionId: '019fd9b0-1c9b-7dd3-85a2-2b7b628382d3',
      update: {
        sessionUpdate: index < THOUGHT_COUNT ? 'agent_thought_chunk' : 'agent_message_chunk',
        content: { type: 'text', text: ` word${index}` },
      },
    }),
  ),
)

function stream(decode: (params: unknown) => SessionNotification | undefined): void {
  const streamer = new Streamer('turn-1')
  let events = 0
  for (const params of chunks) {
    const update = decode(params)?.update
    if (update) events += streamer.translate(update).length
  }
  // One event a chunk, and one more where the thought closes for the answer.
  if (events !== CHUNK_COUNT + 1) throw new Error(`emitted ${events} events`)
}

describe(`${CHUNK_COUNT} text chunks from parsed frame to events`, () => {
  bench('decodeSessionNotification', () => stream(decodeSessionNotification), OPTIONS)

  bench(
    'the schema for every chunk',
    () => stream((params) => SessionNotificationSchema.safeParse(params).data),
    OPTIONS,
  )
})
