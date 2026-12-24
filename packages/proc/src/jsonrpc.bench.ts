import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { bench, describe } from 'vitest'
import { StdioJsonRpc } from './jsonrpc.js'

// A streamed answer reaches a JSON-RPC adapter as one notification per delta,
// so the cost of a frame from stdout text to the handler is paid hundreds of
// times a second. Run with
// `pnpm --filter @harness/proc exec vitest bench src/jsonrpc.bench.ts`.

const OPTIONS = { iterations: 30, time: 0, warmupIterations: 10, warmupTime: 0 }
const FRAME_COUNT = 20_000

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

// The shape of a Codex 0.163 `item/agentMessage/delta` frame.
const notifications = Array.from(
  { length: FRAME_COUNT },
  (_, index) =>
    JSON.stringify({
      method: 'item/agentMessage/delta',
      params: {
        threadId: '01a14938-3aa8-7d40-b113-7f848c86d071',
        turnId: '01a14938-b010-7911-ad78-8f2cd3b63b00',
        itemId: 'msg_02e2d9a21fb80d93016ad341d87bb481918aeff9ea20c3cb4c',
        delta: ` word${index}`,
      },
    }) + '\n',
)

const peer = new FakeChild()
const rpc = new StdioJsonRpc(peer, 'bench agent')
let received = 0
rpc.onNotification((_method, params) => {
  if (params !== undefined) received += 1
})

describe('JSON-RPC frames from stdout to the notification handler', () => {
  bench(
    `${FRAME_COUNT} delta notifications, one per chunk`,
    () => {
      received = 0
      // Emitted directly: the stream machinery in front of the transport is
      // Node's, and its cost would hide the part this package owns.
      for (const frame of notifications) peer.stdout.emit('data', frame)
      if (received !== FRAME_COUNT) throw new Error(`handled ${received} of ${FRAME_COUNT} frames`)
    },
    OPTIONS,
  )
})
