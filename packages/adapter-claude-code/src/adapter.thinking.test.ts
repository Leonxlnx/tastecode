import { EventEmitter } from 'node:events'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import type { SpawnedProcess } from '@anthropic-ai/claude-agent-sdk'
import type { DomainEvent, Item } from '@harness/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeCodeAdapter } from './adapter.js'
import { createClaudeCliQuery } from './cli-runtime.js'
import { historyItems } from './history-items.js'

const INITIALIZED = {
  commands: [],
  agents: [],
  output_style: 'default',
  available_output_styles: [],
  models: [],
  account: {},
}

/** A Claude Code that runs in here: it answers control requests and says what it's given. */
class FakeClaude extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly requests: Array<{ subtype: string } & Record<string, unknown>> = []
  readonly knowsThinking: boolean
  killed = false
  exitCode: number | null = null
  signalCode = null

  constructor(knowsThinking = true) {
    super()
    this.knowsThinking = knowsThinking
    createInterface({ input: this.stdin }).on('line', (line) => this.#read(JSON.parse(line)))
  }

  say(message: object): void {
    this.stdout.write(`${JSON.stringify(message)}\n`)
  }

  stream(event: object): void {
    this.say({ type: 'stream_event', event, parent_tool_use_id: null, uuid: 'u', session_id: 's' })
  }

  kill(): boolean {
    if (this.killed) return true
    this.killed = true
    this.exitCode = 0
    this.stdout.end()
    this.emit('exit', 0, null)
    return true
  }

  #read(line: {
    type: string
    request_id: string
    request: { subtype: string } & Record<string, unknown>
  }): void {
    if (line.type !== 'control_request') return
    this.requests.push(line.request)
    const refused = line.request.subtype === 'set_max_thinking_tokens' && !this.knowsThinking
    this.say({
      type: 'control_response',
      response: refused
        ? { subtype: 'error', request_id: line.request_id, error: 'Unsupported request' }
        : {
            subtype: 'success',
            request_id: line.request_id,
            response: line.request.subtype === 'initialize' ? INITIALIZED : {},
          },
    })
  }
}

describe('what Claude thinks', () => {
  let adapter: ClaudeCodeAdapter | undefined
  afterEach(async () => {
    await adapter?.dispose()
    adapter = undefined
  })

  async function started(claude: FakeClaude) {
    const events: DomainEvent[] = []
    const logs: string[] = []
    adapter = new ClaudeCodeAdapter({
      createQuery: (input) =>
        createClaudeCliQuery({
          ...input,
          options: {
            ...input.options,
            spawnClaudeCodeProcess: () => claude as unknown as SpawnedProcess,
          },
        }),
    })
    adapter.on('event', (event) => events.push(event))
    adapter.on('log', (line) => logs.push(line))
    const thread = await adapter.startThread('/repo')
    return { adapter, thread, events, logs }
  }

  it('is asked for in words, without setting whether or how long it thinks', async () => {
    const claude = new FakeClaude()
    await started(claude)
    await vi.waitFor(() =>
      expect(claude.requests).toContainEqual({
        subtype: 'set_max_thinking_tokens',
        max_thinking_tokens: null,
        thinking_display: 'summarized',
      }),
    )
  })

  it('goes on without the words where Claude Code does not know the request', async () => {
    const claude = new FakeClaude(false)
    const { adapter, thread, logs } = await started(claude)
    await vi.waitFor(() =>
      expect(logs).toContain('Claude Code does not summarize its thinking: Unsupported request'),
    )
    await expect(adapter.sendTurn(thread.id, 'Go on')).resolves.toBeDefined()
  })

  it('arrives with its text and how long it took', async () => {
    const claude = new FakeClaude()
    const { adapter, thread, events } = await started(claude)
    await adapter.sendTurn(thread.id, 'Think')
    const now = vi.spyOn(Date, 'now')
    const start = Date.now()
    now.mockReturnValue(start)
    claude.stream({
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'thinking', thinking: '', signature: '' },
    })
    claude.stream({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'thinking_delta', thinking: '**Reading the store**' },
    })
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: 'item.delta' })),
    )
    now.mockReturnValue(start + 12_000)
    claude.stream({ type: 'content_block_stop', index: 0 })
    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: 'item.completed',
        item: expect.objectContaining({
          type: 'reasoning',
          text: '**Reading the store**',
          durationMs: 12_000,
        }) as Item,
      }),
    )
    now.mockRestore()
  })
})

it('reads a saved thought back, and one saved without its words as none', () => {
  const saved = (thinking: string) =>
    historyItems(
      {
        type: 'assistant',
        uuid: 'a1',
        message: { role: 'assistant', content: [{ type: 'thinking', thinking, signature: 'x' }] },
      },
      't1',
      1,
      new Map(),
    ).map((item) => [item.type, item.text])
  expect(saved('**Reading the store**')).toEqual([['reasoning', '**Reading the store**']])
  expect(saved('')).toEqual([['reasoning', '']])
})
