import { ChildProcess } from 'node:child_process'
import os from 'node:os'
import { PassThrough } from 'node:stream'
import { bench, describe } from 'vitest'
import { GrokAdapter } from './adapter.js'

// A streamed answer is one `text` or `thought` frame per delta. This is what a
// whole turn of them costs from stdout text to the emitted events. Run with
// `pnpm --filter @harness/adapter-grok exec vitest bench src/adapter.bench.ts`.

const OPTIONS = { iterations: 30, time: 0, warmupIterations: 10, warmupTime: 0 }
const DELTA_COUNT = 20_000
const THOUGHT_COUNT = 2_000

class FakeChild extends ChildProcess {
  override stdin = new PassThrough()
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  override stdio: [PassThrough, PassThrough, PassThrough, null, null] = [
    this.stdin,
    this.stdout,
    this.stderr,
    null,
    null,
  ]
}

// The two delta shapes of grok 1.0 streaming-json (fixtures/stream.jsonl).
const deltas = Array.from(
  { length: DELTA_COUNT },
  (_, index) =>
    JSON.stringify({ type: index < THOUGHT_COUNT ? 'thought' : 'text', data: ` word${index}` }) +
    '\n',
)
const end = JSON.stringify({ type: 'end', stopReason: 'end_turn' }) + '\n'

describe('a Grok turn from stdout frames to events', () => {
  bench(
    `${DELTA_COUNT} text and thought deltas, one per chunk`,
    async () => {
      const child = new FakeChild()
      const adapter = new GrokAdapter({ spawn: () => child })
      let emitted = 0
      adapter.on('event', (event) => {
        if (event.type === 'item.delta') emitted += 1
      })
      const thread = await adapter.startThread(os.tmpdir())
      await adapter.sendTurn(thread.id, 'bench')
      // Emitted directly: the stream machinery in front of the adapter is
      // Node's, and its cost would hide the part this package owns.
      for (const frame of deltas) child.stdout.emit('data', frame)
      child.stdout.emit('data', end)
      child.emit('close', 0)
      await adapter.dispose()
      if (emitted !== DELTA_COUNT) throw new Error(`emitted ${emitted} of ${DELTA_COUNT} deltas`)
    },
    OPTIONS,
  )
})
