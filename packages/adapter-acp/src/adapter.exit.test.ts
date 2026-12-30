import { spawn } from 'node:child_process'
import type { DomainEvent } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpAdapter } from './adapter.js'
import type { AcpMcpServer } from './mcp.js'

/** An agent that answers up to `last`, says `words` on stderr and ends. */
const agentEndingAt = (last: string, words: string) => `
  const answers = { initialize: { protocolVersion: 1 }, 'session/new': { sessionId: 's1' } }
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line)
    if (method === ${JSON.stringify(last)})
      return process.stderr.write(${JSON.stringify(words)}, () => process.exit(101))
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: answers[method] ?? {} }) + '\\n')
  })`

describe('an agent that ends by itself', () => {
  const open: AcpAdapter[] = []
  afterEach(async () => {
    await Promise.all(open.splice(0).map((adapter) => adapter.dispose()))
  })
  const adapterFor = (script: string, servers: AcpMcpServer[] = []) => {
    const adapter = new AcpAdapter(
      'mine',
      {
        name: 'Mine',
        command: process.execPath,
        args: [],
        spawn: () => spawn(process.execPath, ['-e', script], { windowsHide: true }),
      },
      { servers },
    )
    open.push(adapter)
    return adapter
  }

  it('says why, in its own last words, when it never started', async () => {
    const words =
      'Loading\n\u001b[31mError: config is broken\u001b[0m\n    at main (agent.js:1:2)\n\nNode.js v24.1.0\n'
    const start = adapterFor(agentEndingAt('session/new', words)).startThread(process.cwd())
    await expect(start).rejects.toMatchObject({
      message: 'Mine exited (code 101): Error: config is broken',
      // What the server words the start of a chat from.
      startExitCode: 101,
      startExitDetail: 'Error: config is broken',
    })
  })

  it('says what a Rust program panicked at, not how to get its backtrace', async () => {
    const words = `
thread 'main' (4242) panicked at src/main.rs:12:34:
called \`Result::unwrap()\` on an \`Err\` value: no config found
note: run with \`RUST_BACKTRACE=1\` environment variable to display a backtrace
`
    await expect(
      adapterFor(agentEndingAt('session/new', words)).startThread(process.cwd()),
    ).rejects.toThrow(/value: no config found$/)
  })

  it('is broken and not signed out when those words hold the letters "auth"', async () => {
    const script = agentEndingAt('session/new', "Cannot find module '@mine/author-tools'\n")
    const why = "Mine exited (code 101): Cannot find module '@mine/author-tools'"
    await expect(adapterFor(script).startThread(process.cwd())).rejects.toThrow(why)
    await expect(adapterFor(script).probeSession()).rejects.toThrow(why)
  })

  it('says why in the chat when it ends in the middle of a turn', async () => {
    const adapter = adapterFor(agentEndingAt('session/prompt', 'out of memory\n'))
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const ended = new Promise<void>((resolve) => adapter.on('disconnected', resolve))
    const thread = await adapter.startThread(process.cwd())
    await adapter.sendTurn(thread.id, 'Hello')
    await ended
    expect(events).toContainEqual({
      type: 'thread.error',
      threadId: thread.id,
      message: 'Mine exited (code 101): out of memory',
    })
  })

  it('keeps the credentials it was given out of those words', async () => {
    const server: AcpMcpServer = {
      type: 'http',
      name: 'docs',
      url: 'https://docs.example',
      headers: [{ name: 'Authorization', value: 'Bearer example-value' }],
    }
    const script = agentEndingAt('session/new', 'refused: example-value, Bearer example-value')
    await expect(adapterFor(script, [server]).startThread(process.cwd())).rejects.toThrow(
      /^Mine exited \(code 101\): refused: •••, •••$/,
    )
  })
})
