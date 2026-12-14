import { ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import type { DomainEvent, Item } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { GROK_CAPABILITIES, GrokAdapter, grokTurnArgs } from './adapter.js'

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
  constructor() {
    super()
    queueMicrotask(() => this.emit('spawn'))
  }
  override kill(): boolean {
    setImmediate(() => {
      this.stdout.end()
      this.stderr.end()
      this.emit('close', 0)
    })
    return true
  }
}

/**
 * grok 1.0.106, streaming-json, --permission-mode plan: it looks at the folder, writes
 * plan.md in its own session folder, calls exit_plan_mode with no input, is told to "reply
 * with the full plan and stop", and does: the text after the call is the plan.
 */
const PLAN_STREAM = readFileSync(
  new URL('./fixtures/stream-plan-1.0.106.jsonl', import.meta.url),
  'utf8',
)

const PLAN_TEXT = PLAN_STREAM.split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as { type: string; data?: string; toolName?: string })
  .reduce<{ after: boolean; text: string }>(
    (state, frame) =>
      frame.type === 'tool_call' && frame.toolName === 'exit_plan_mode'
        ? { after: true, text: '' }
        : state.after && frame.type === 'text'
          ? { ...state, text: state.text + (frame.data ?? '') }
          : state,
    { after: false, text: '' },
  ).text

async function turn(options: { plan?: boolean }, approval: 'full' | 'auto' = 'full') {
  const children: FakeChild[] = []
  const spawned: string[][] = []
  const adapter = new GrokAdapter({
    spawn: (_command, args) => {
      spawned.push(args)
      const child = new FakeChild()
      children.push(child)
      return child
    },
  })
  const events: DomainEvent[] = []
  adapter.on('event', (event) => events.push(event))
  const ended = new Promise<void>((resolve) =>
    adapter.on('event', (event) => {
      if (event.type === 'turn.completed') resolve()
    }),
  )
  const thread = await adapter.startThread('C:\\work\\hello', { approval })
  await adapter.sendTurn(thread.id, 'Plan a README', [], options)
  return { adapter, child: children[0]!, args: spawned[0]!, events, ended }
}

function finalItems(events: DomainEvent[]): Item[] {
  const items = new Map<string, Item>()
  for (const event of events)
    if (event.type === 'item.started' || event.type === 'item.completed')
      items.set(event.item.id, event.item)
  return [...items.values()]
}

describe('Grok plan mode', () => {
  it('declares its own plan mode', () => {
    expect(GROK_CAPABILITIES.plan).toBe('native')
  })

  it('runs a plan turn in plan mode whatever the access level', () => {
    for (const approval of ['ask', 'auto', 'full'] as const) {
      const args = grokTurnArgs('p.md', { approval }, undefined, true)
      expect(args.join(' ')).toContain('--permission-mode plan')
      expect(args.filter((arg) => arg === '--permission-mode')).toHaveLength(1)
    }
    expect(grokTurnArgs('p.md', { approval: 'full' }, undefined).join(' ')).toContain(
      '--permission-mode bypassPermissions',
    )
  })

  it('shows the text after exit_plan_mode as the plan and leaves the call out', async () => {
    const { adapter, child, args, events, ended } = await turn({ plan: true })
    expect(args.join(' ')).toContain('--permission-mode plan')
    child.stdout.end(PLAN_STREAM)
    await ended
    const items = finalItems(events)
    const plans = items.filter((item) => item.type === 'plan')
    expect(plans).toEqual([
      expect.objectContaining({ type: 'plan', status: 'completed', text: PLAN_TEXT.trimEnd() }),
    ])
    expect(plans[0]!.text).toMatch(/^# Add a hello README/)
    expect(items.some((item) => item.text?.includes('exit_plan_mode'))).toBe(false)
    // What it said before the plan stays an ordinary message.
    expect(items.find((item) => item.type === 'message')?.text).toMatch(/^I'll look at the folder/)
    await adapter.dispose()
  })

  it('keeps every answer a message outside a plan turn', async () => {
    const { adapter, child, args, events, ended } = await turn({})
    expect(args.join(' ')).not.toContain('--permission-mode plan')
    child.stdout.end(PLAN_STREAM)
    await ended
    expect(finalItems(events).some((item) => item.type === 'plan')).toBe(false)
    await adapter.dispose()
  })
})
