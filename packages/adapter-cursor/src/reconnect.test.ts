import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import type { DomainEvent, Item } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { CursorAdapter } from './adapter.js'
import { connectionLost, RECONNECT_PROMPT } from './reconnect.js'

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

  override kill(): boolean {
    setImmediate(() => {
      this.emit('exit', null)
      this.emit('close', null)
    })
    return true
  }
}

const LOST = 'ConnectError: [unknown] Premature close\n'
const INIT = { type: 'system', subtype: 'init', session_id: 'chat-1' }
const says = (text: string) => ({
  type: 'assistant',
  message: { content: [{ type: 'text', text }] },
})
const runs = (id: string) => ({
  type: 'tool_call',
  subtype: 'started',
  call_id: id,
  tool_call: { shellToolCall: { args: { command: 'pnpm render' } } },
})
const DONE = { type: 'result', subtype: 'success', is_error: false, result: 'Done.' }

const adapters: CursorAdapter[] = []
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const until = async (holds: () => boolean) => {
  for (let i = 0; i < 400 && !holds(); i += 1) await pause(5)
  expect(holds()).toBe(true)
}

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose()
})

function setUp(reconnectWaitsMs: number[] = [1, 1, 1]) {
  const spawns: { args: string[]; child: FakeChild }[] = []
  const adapter = new CursorAdapter({
    spawn: (_command, args) => {
      const child = new FakeChild()
      spawns.push({ args, child })
      return child
    },
    reconnectWaitsMs,
  })
  adapters.push(adapter)
  const events: DomainEvent[] = []
  adapter.on('event', (event) => events.push(event))
  const ends = () =>
    events.flatMap((event) => (event.type === 'turn.completed' ? [event.status] : []))
  const notices = () =>
    events.flatMap((event) =>
      (event.type === 'item.started' || event.type === 'item.completed') &&
      event.item.type === 'notice'
        ? [[event.item.status, event.item.text, event.item.id]]
        : [],
    )
  return { adapter, spawns, events, ends, notices }
}

const write = async (child: FakeChild, ...frames: unknown[]) => {
  child.stdout.write(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(''))
  await tick()
}
const ends = async (child: FakeChild, stderr: string, code = 1) => {
  child.stderr.end(stderr)
  child.stdout.end()
  await tick()
  child.emit('exit', code)
  child.emit('close', code)
  await tick()
}
const told = (child: FakeChild) => String(child.stdin.read() ?? '')

describe('a turn whose connection was lost', () => {
  it('goes on in its saved chat with a new process, as the same turn', async () => {
    const { adapter, spawns, events, ends: ended, notices } = setUp()
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Build the forest', ['/repo/reference.png', '/docs/brief.md'])
    expect(told(spawns[0]!.child)).toContain('Build the forest')
    await write(spawns[0]!.child, INIT, says('The deer is next.'), runs('call-1'))
    await ends(spawns[0]!.child, LOST)
    await until(() => spawns.length === 2)

    const { args, child } = spawns[1]!
    expect(told(child)).toBe(RECONNECT_PROMPT)
    expect(args[args.indexOf('--resume') + 1]).toBe('chat-1')
    // The picture is in the chat already, the folder of the file is asked for anew.
    expect(args).not.toContain('--image')
    expect(args).toContain('--add-dir')

    await write(child, INIT, says('Checked the render.'), DONE)
    await ends(child, '', 0)
    expect(ended()).toEqual(['completed'])
    expect(events.filter((event) => event.type === 'turn.started')).toHaveLength(1)
    expect(events.some((event) => event.type === 'thread.error')).toBe(false)
    const said = events.flatMap((event) =>
      event.type === 'item.completed' ? [[event.item.type, event.item.status]] : [],
    )
    expect(said).toEqual([
      ['message', 'completed'],
      // It may not have finished, and nothing says how it went.
      ['command', 'failed'],
      ['notice', 'completed'],
      ['message', 'completed'],
    ])
    const [first, last] = notices()
    expect(first!.slice(0, 2)).toEqual([
      'started',
      "Grok Build can't be reached. Trying again, 1 of 3",
    ])
    expect(last).toEqual([
      'completed',
      'Grok Build could not be reached. It answered on try 1.',
      first![2],
    ])
    expect(
      new Set(events.flatMap((e) => ('item' in e ? [(e.item as Item).turnId] : []))).size,
    ).toBe(1)
  })

  it('sends the prompt itself again while nothing was answered yet', async () => {
    const { adapter, spawns } = setUp()
    const thread = await adapter.startThread('/repo', { instructions: 'Be concise.' })
    await adapter.sendTurn(thread.id, 'Hello', ['/repo/reference.png'])
    const first = told(spawns[0]!.child)
    await write(spawns[0]!.child, INIT)
    await ends(spawns[0]!.child, 'ConnectError: [unavailable] getaddrinfo ENOTFOUND api\n')
    await until(() => spawns.length === 2)
    expect(told(spawns[1]!.child)).toBe(first)
    expect(spawns[1]!.args).toContain('--image')
  })

  it('gives up after the last wait, in the words of the last failure', async () => {
    const { adapter, spawns, events, ends: ended, notices } = setUp([1, 1])
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Hello')
    for (let nth = 0; nth < 3; nth += 1) {
      await until(() => spawns.length === nth + 1)
      await ends(spawns[nth]!.child, LOST)
    }
    await until(() => ended().length === 1)
    expect(ended()).toEqual(['failed'])
    expect(spawns).toHaveLength(3)
    expect(notices().map(([status]) => status)).toEqual(['started', 'started', 'failed'])
    expect(events.find((event) => event.type === 'thread.error')).toMatchObject({
      message: '[unknown] Premature close',
    })
  })

  it('counts anew once it has worked in between', async () => {
    const { adapter, spawns, ends: ended } = setUp([1])
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Hello')
    for (let nth = 0; nth < 4; nth += 1) {
      await until(() => spawns.length === nth + 1)
      await write(spawns[nth]!.child, INIT, says(`Part ${nth}`))
      await ends(spawns[nth]!.child, LOST)
    }
    await until(() => spawns.length === 5)
    expect(ended()).toEqual([])
  })

  it('stops at once while it waits, and starts nothing after that', async () => {
    const { adapter, spawns, ends: ended, notices } = setUp([30])
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Hello')
    await write(spawns[0]!.child, INIT, says('On it.'))
    await ends(spawns[0]!.child, LOST)
    expect(notices()).toHaveLength(1)
    await adapter.interrupt()
    expect(ended()).toEqual(['interrupted'])
    await pause(60)
    expect(spawns).toHaveLength(1)
    // The chat takes the next prompt as after any Stop.
    await adapter.sendTurn(thread.id, 'Something else')
    expect(told(spawns[1]!.child)).toBe('Something else')
  })

  it('fails at once for anything else', async () => {
    const { adapter, spawns, ends: ended } = setUp()
    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Hello')
    await write(spawns[0]!.child, INIT, says('On it.'))
    await ends(spawns[0]!.child, 'ActionRequiredError: You have reached your weekly limit.\n')
    await pause(20)
    expect(ended()).toEqual(['failed'])
    expect(spawns).toHaveLength(1)
  })
})

it('tells a broken line from a refusal', () => {
  for (const words of [
    '[unknown] Premature close',
    '[unavailable] read ECONNRESET',
    '[deadline_exceeded] the operation timed out',
    'http/2 stream closed with error code NGHTTP2_INTERNAL_ERROR',
    'Client network socket disconnected before secure TLS connection was established',
    'fetch failed',
  ])
    expect(connectionLost(words), words).toBe(true)
  for (const words of [
    undefined,
    '[unauthenticated] Not logged in',
    '[resource_exhausted] You have hit your usage limit',
    'Kimi K3 is not included in your weekly usage',
    'cursor-agent exited with code 1',
  ])
    expect(connectionLost(words), String(words)).toBe(false)
})
