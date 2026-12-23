import { describe, expect, it } from 'vitest'
import type { DomainEvent } from '../core/dev'
import type { Kept } from '../core/types'
import { createWaiting, PLANS_KEY } from './waiting'

function memory(): Kept & { all: Map<string, string> } {
  const all = new Map<string, string>()
  return {
    all,
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

const ask = (id: string, at = 10, command = 'npm test'): DomainEvent => ({
  type: 'approval.requested',
  request: { id, kind: 'command', command, createdAt: at },
})
const asked = (id: string, at = 20): DomainEvent => ({
  type: 'user_input.requested',
  request: {
    id,
    turnId: 't1',
    questions: [
      {
        id: 'q',
        header: 'Pick',
        question: 'Which one?',
        allowOther: false,
        secret: false,
        options: null,
      },
    ],
    autoResolutionMs: null,
    createdAt: at,
  },
})
const started = (id: string, plan?: 'native' | 'instructed'): DomainEvent => ({
  type: 'turn.started',
  turn: { id, threadId: 'th', status: 'running', createdAt: 1, ...(plan ? { plan } : {}) },
})
const ended = (
  id: string,
  status: 'completed' | 'interrupted' | 'failed' = 'completed',
): DomainEvent => ({
  type: 'turn.completed',
  turnId: id,
  status,
  completedAt: 50,
})
const planText = (turnId: string, text: string): DomainEvent => ({
  type: 'item.completed',
  item: { id: `p-${turnId}`, turnId, type: 'plan', status: 'completed', text, createdAt: 40 },
})

describe('what waits in a chat', () => {
  it('says when a command\u2019s one line is all there is to it', () => {
    const whole = (
      request: Partial<Extract<DomainEvent, { type: 'approval.requested' }>['request']>,
    ) => {
      const waiting = createWaiting({ cwdOf: () => '/work/app' })
      waiting.heard('th', {
        type: 'approval.requested',
        request: { id: 'a', kind: 'command', createdAt: 1, ...request },
      })
      return waiting.of('th')?.[0]?.whole === true
    }
    expect(whole({ command: 'pnpm test --filter sidebar' })).toBe(true)
    expect(whole({ command: 'pnpm test', cwd: '/work/app' })).toBe(true)
    // Something of it would not be seen: another folder, a second line, its end, a hidden letter.
    expect(whole({ command: 'pnpm test', cwd: '/' })).toBe(false)
    expect(whole({ command: 'pnpm test\nrm -rf .' })).toBe(false)
    expect(whole({ command: `echo ${'x'.repeat(100)}` })).toBe(false)
    expect(whole({ command: 'echo \u202e hi' })).toBe(false)
    expect(whole({ command: ' ' })).toBe(false)
    // What it touches is more than its name says.
    expect(whole({ kind: 'file_change', path: '/work/app/a.ts' })).toBe(false)
    expect(whole({ kind: 'permissions', reason: 'Read the web' })).toBe(false)
  })

  it('lists an ask and a question until each is resolved, oldest first', () => {
    const waiting = createWaiting({})
    expect(waiting.heard('th', asked('q1', 20))).toBe(true)
    expect(waiting.heard('th', ask('a1', 10))).toBe(true)
    expect(waiting.of('th')?.map((one) => [one.kind, one.id, one.text])).toEqual([
      ['approval', 'a1', 'npm test'],
      ['question', 'q1', 'Which one?'],
    ])
    expect(waiting.heard('th', { type: 'approval.resolved', id: 'a1' })).toBe(true)
    expect(waiting.heard('th', { type: 'user_input.resolved', id: 'q1' })).toBe(true)
    expect(waiting.of('th')).toBeUndefined()
  })

  it('says what an ask about a tool does, as the chat’s row of it does, not the tool’s id', () => {
    const waiting = createWaiting({})
    waiting.heard('th', {
      type: 'approval.requested',
      request: {
        id: 'a1',
        kind: 'permissions',
        reason:
          'mcp__tastecode__browser_open\nClaude wants to use it\n{"url":"http://127.0.0.1:5102/"}',
        createdAt: 10,
      },
    })
    expect(waiting.of('th')?.[0]?.text).toBe('Open a page in the Browser · 127.0.0.1:5102')
  })

  it('never lists one twice, and keeps the same list while nothing changes', () => {
    const waiting = createWaiting({})
    waiting.heard('th', ask('a1'))
    expect(waiting.heard('th', ask('a1'))).toBe(false)
    const first = waiting.of('th')
    expect(first).toHaveLength(1)
    expect(waiting.of('th')).toBe(first)
    // Text streaming and steps change nothing.
    expect(
      waiting.heard('th', { type: 'item.delta', turnId: 't1', itemId: 'x', textDelta: 'hi' }),
    ).toBe(false)
    expect(waiting.of('th')).toBe(first)
  })

  it('a turn that ends takes its asks; a question outlives it, as in the chat', () => {
    const waiting = createWaiting({})
    waiting.heard('th', started('t1'))
    waiting.heard('th', ask('a1'))
    waiting.heard('th', asked('q1'))
    expect(waiting.heard('th', ended('t1', 'interrupted'))).toBe(true)
    expect(waiting.of('th')?.map((one) => one.id)).toEqual(['q1'])
  })

  it('a chat that fails takes everything with it', () => {
    const waiting = createWaiting({})
    waiting.heard('th', ask('a1'))
    waiting.heard('th', asked('q1'))
    expect(waiting.heard('th', { type: 'thread.error', threadId: 'th', message: 'gone' })).toBe(
      true,
    )
    expect(waiting.of('th')).toBeUndefined()
  })

  it('a plan turn that ends well waits for a go until the chat starts another turn', () => {
    const kept = memory()
    const waiting = createWaiting({ kept })
    waiting.heard('th', started('t1', 'native'))
    waiting.heard('th', planText('t1', '# Plan: move the button\n1. ...'))
    // Words after the plan don't take its place (the chat shows the plan).
    waiting.heard('th', {
      type: 'item.completed',
      item: {
        id: 'm',
        turnId: 't1',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: 'Here it is.',
        createdAt: 45,
      },
    })
    expect(waiting.heard('th', ended('t1'))).toBe(true)
    expect(waiting.of('th')).toEqual([
      { id: 'plan:t1', kind: 'plan', text: 'Plan: move the button …', since: 50 },
    ])
    expect(JSON.parse(kept.all.get(PLANS_KEY)!)).toEqual(['th'])
    expect(waiting.heard('th', started('t2'))).toBe(true)
    expect(waiting.of('th')).toBeUndefined()
    expect(JSON.parse(kept.all.get(PLANS_KEY)!)).toEqual([])
  })

  it('a plan turn that is stopped or fails leaves no plan', () => {
    const waiting = createWaiting({})
    waiting.heard('th', started('t1', 'instructed'))
    waiting.heard('th', ended('t1', 'interrupted'))
    expect(waiting.of('th')).toBeUndefined()
  })

  it('reads what waited before from a chat’s page, without what ended while it was read', () => {
    const waiting = createWaiting({})
    const page = [started('t1'), ask('a1'), ask('a2', 11), asked('q1')]
    expect(waiting.read('th', page, new Set(['a2']))).toBe(true)
    expect(waiting.of('th')?.map((one) => one.id)).toEqual(['a1', 'q1'])
    // Read again: nothing twice.
    expect(waiting.read('th', page, new Set(['a2']))).toBe(false)
    expect(waiting.of('th')).toHaveLength(2)
  })

  it('keeps a plan over a restart only while the chat’s newest turn bears it out', () => {
    const kept = memory()
    kept.setItem(PLANS_KEY, JSON.stringify(['th', 'other']))
    const waiting = createWaiting({ kept })
    expect(waiting.keptPlans()).toEqual(['th', 'other'])
    expect(
      waiting.read(
        'th',
        [started('t1', 'native'), planText('t1', 'Do it'), ended('t1')],
        new Set(),
      ),
    ).toBe(true)
    expect(waiting.of('th')?.map((one) => one.kind)).toEqual(['plan'])
    // Not read yet: still kept.
    expect(JSON.parse(kept.all.get(PLANS_KEY)!).sort()).toEqual(['other', 'th'])
    // The other chat's newest turn was an ordinary one: its plan was answered.
    expect(waiting.read('other', [started('t9'), ended('t9')], new Set())).toBe(false)
    expect(waiting.of('other')).toBeUndefined()
    expect(JSON.parse(kept.all.get(PLANS_KEY)!)).toEqual(['th'])
  })

  it('forgets a chat that is gone', () => {
    const waiting = createWaiting({})
    waiting.heard('th', ask('a1'))
    expect(waiting.forget('th')).toBe(true)
    expect(waiting.of('th')).toBeUndefined()
    expect(waiting.ids()).toEqual([])
  })
})
