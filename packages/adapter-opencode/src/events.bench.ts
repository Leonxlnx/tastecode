import { bench, describe } from 'vitest'
import { OpenCodeEventMapper, type OpenCodeV2Event } from './events.js'

// OpenCode 2 streams an answer as one `session.text.delta` per delta, and each passes the
// mapper. This is what a turn of them costs from the decoded event to the emitted events.
// Run with `pnpm --filter @harness/adapter-opencode exec vitest bench src/events.bench.ts`.

const OPTIONS = { iterations: 30, time: 0, warmupIterations: 5, warmupTime: 0 }
const DELTA_COUNT = 20_000

const data = { sessionID: 'session-1', assistantMessageID: 'msg_1', ordinal: 0 }
const events: OpenCodeV2Event[] = [
  { type: 'session.text.started', data },
  ...Array.from({ length: DELTA_COUNT }, (_, index) => ({
    id: `evt_${index}`,
    created: index,
    type: 'session.text.delta',
    data: { ...data, delta: ` word${index}` },
  })),
  { type: 'session.text.ended', data: { ...data, text: '' } },
]

describe('an OpenCode 2 answer from events to domain events', () => {
  bench(
    `${DELTA_COUNT} text deltas`,
    () => {
      const mapper = new OpenCodeEventMapper('turn-1')
      for (const event of events) mapper.translate(event)
    },
    OPTIONS,
  )
})
