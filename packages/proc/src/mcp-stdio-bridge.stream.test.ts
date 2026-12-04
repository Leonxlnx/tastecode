import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { HTTP_MCP_BRIDGE_SCRIPT } from './mcp-stdio-bridge.js'

/** Run the generated bridge with an in-memory fetch response and captured stdout. */
function forward(response: Response, writes: string[]): Promise<void> {
  const script = HTTP_MCP_BRIDGE_SCRIPT.slice(HTTP_MCP_BRIDGE_SCRIPT.indexOf('\n') + 1)
  return runInNewContext(script + '\nforward(\'{"id":7}\')', {
    process: {
      argv: ['', '', 'TEST'],
      env: { TEST_URL: 'https://bridge.invalid' },
      stdout: { write: (line: string) => writes.push(line) },
    },
    readline: { createInterface: () => ({ on() {} }) },
    fetch: async () => response,
    TextDecoder,
    AbortController,
  })
}

describe('streaming stdio bridge', () => {
  it('forwards completed events before EOF and retains split lines and UTF-8 bytes', async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller
      },
    })
    const writes: string[] = []
    const done = forward(
      new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
      writes,
    )
    const feed = (text: string) => source.enqueue(Buffer.from(text))
    feed(': heartbeat\r\ndata: first\r')
    feed('\n\r')
    feed('\ndata: [DONE]\n\ndata:  second\n')
    const euro = Buffer.from('data: €\r\n\r\n')
    for (const byte of euro) source.enqueue(Uint8Array.of(byte))
    await new Promise<void>((resolve) => setImmediate(resolve))
    const delivered = writes.length
    feed('data: trailing')
    source.close()
    await done
    expect(writes).toEqual(['first\n', 'second\n€\n', 'trailing\n'])
    expect(delivered).toBe(2)
  })

  it('reports a stream error after forwarding completed events', async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller
      },
    })
    const writes: string[] = []
    const done = forward(
      new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
      writes,
    )
    source.enqueue(Buffer.from('data: ready\n\ndata: incomplete'))
    await new Promise<void>((resolve) => setImmediate(resolve))
    source.error(new Error('broken stream'))
    await done
    expect(writes[0]).toBe('ready\n')
    expect(writes).toHaveLength(2)
    expect(JSON.parse(writes[1]!)).toMatchObject({ id: 7, error: { code: -32603 } })
  })

  it('still forwards JSON, raw fallback and HTTP errors', async () => {
    const writes: string[] = []
    for (const response of [
      new Response(' { "x": 1 } '),
      new Response(' plain '),
      new Response(null, { status: 204 }),
      new Response(null, { status: 503 }),
    ]) {
      await forward(response, writes)
    }
    expect(writes).toEqual([
      '{"x":1}\n',
      'plain\n',
      '{"jsonrpc":"2.0","id":7,"error":{"code":-32603,"message":"HTTP 503"}}\n',
    ])
  })
})
