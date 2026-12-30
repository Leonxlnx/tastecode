// @vitest-environment happy-dom
import type { ChatHelper, ChatItem } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { asksOf, groupsOf } from '../features/subagents/asked'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const at = vi.hoisted(() => ({
  helpers: [] as ChatHelper[],
  items: [] as ChatItem[],
  stopped: [] as string[][],
}))
vi.mock('../chat/store', async (original) => ({
  ...(await original<typeof import('../chat/store')>()),
  useCurrentChat: () => 'c1',
  useChat: () => ({ items: at.items, info: null, loaded: true }),
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../features/subagents/store', async (original) => ({
  ...(await original<typeof import('../features/subagents/store')>()),
  useHelpers: () => at.helpers,
  stopHelpers: (_chat: string, some: ChatHelper[]) =>
    void at.stopped.push(some.map((one) => one.item)),
}))
const { HelpersPane } = await import('./Agents')
const { useJumpAsk } = await import('../chat/navigator')

const T = new Date(2026, 5, 10, 11, 0).getTime()
const M = 60_000
const said = (id: string, minutes: number, text: string): ChatItem =>
  ({ id, kind: 'user', at: T + minutes * M, parts: [{ text }] }) as ChatItem
const row = (helper: ChatHelper): ChatItem =>
  ({
    id: helper.item,
    kind: 'tool',
    tool: 'agent',
    title: 'Subagent',
    state: 'done',
    helper,
  }) as ChatItem
const helper = (item: string, minutes: number, over: Partial<ChatHelper> = {}): ChatHelper => ({
  item,
  task: `Task ${item}`,
  state: 'done',
  at: T + minutes * M,
  ms: M,
  ...over,
})

let host: HTMLElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T + 60 * M)
  // The test page draws no motion.
  HTMLElement.prototype.getAnimations ??= () => []
  HTMLElement.prototype.animate ??= () =>
    ({ cancel: () => {}, finished: Promise.resolve() }) as unknown as Animation
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  at.stopped = []
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})
const draw = async (helpers: ChatHelper[], items: ChatItem[] = []) => {
  at.helpers = helpers
  at.items = items
  await act(async () => root.render(<HelpersPane active />))
}
const names = (within: ParentNode = host) =>
  [...within.querySelectorAll('.f-subagents-name')].map((el) => el.textContent)
const heads = () => [...host.querySelectorAll<HTMLElement>('.f-subagents-fold')]

describe('the subagents of a chat', () => {
  const asks = [said('m1', 0, 'Read it all'), said('m2', 30, 'Now check\nevery page')]

  it('has those at work on top, the newest first, each with what it does, its steps and model', async () => {
    const now = { state: 'running' as const, ms: undefined }
    await draw([
      helper('old', 40, { ...now, tools: 14, report: 'Reading rows.ts', modelName: 'Opus 5.6' }),
      helper('new', 50, { ...now, now: 'Searching' }),
      helper('later', 55, { ...now, queued: true }),
      helper('asks', 35, { ...now, needs: 'approval' }),
      helper('done', 41),
    ])
    const working = host.querySelector('.f-subagents-now')!
    expect(names(working)).toEqual(['Task asks', 'Task new', 'Task old', 'Task later'])
    expect([...working.querySelectorAll('.f-subagents-line')].map((el) => el.textContent)).toEqual([
      'Needs you',
      'Searching',
      'Reading rows.ts14 steps · Opus 5.6',
      'Waiting its turn',
    ])
    expect(working.querySelectorAll('.f-subagents-when')[2]!.textContent).toBe('20m 0s')
    expect(host.querySelector('.yl-pane__detail')!.textContent).toBe('3 working · 1 waiting')
    expect(names()).toEqual(['Task asks', 'Task new', 'Task old', 'Task later', 'Task done'])
  })

  it('calls one that tells no step yet at work, however long it has been', async () => {
    await draw([helper('a', 1, { state: 'running', ms: undefined })])
    expect(host.querySelector('.f-subagents-doing')!.textContent).toBe('Working')
  })

  it('has the ended ones as a list, under no more of a message than a row can hold', async () => {
    const list = [helper('a', 1), helper('b', 2)]
    await draw(list, [said('m1', 0, `\n  ${'x'.repeat(50_000)}`), ...list.map(row)])
    const rows = [...host.querySelectorAll('[role="listitem"]')]
    expect(rows.map((el) => el.parentElement!.getAttribute('role'))).toEqual(['list', 'list'])
    expect(heads()[0]!.title).toHaveLength(240)
  })

  it('has the ended ones under the message that started them, only the newest open', async () => {
    const list = [
      helper('a', 1),
      helper('b', 2, { state: 'failed' }),
      // The one that ended last comes first, whenever it began.
      helper('c', 31, { ms: 10 * M }),
      helper('d', 32),
    ]
    await draw(list, [
      asks[0]!,
      row(list[0]!),
      row(list[1]!),
      asks[1]!,
      row(list[2]!),
      row(list[3]!),
    ])
    expect(heads().map((el) => el.querySelector('.f-subagents-asked')!.textContent)).toEqual([
      'Now check',
      'Read it all',
    ])
    expect(heads().map((el) => el.getAttribute('aria-expanded'))).toEqual(['true', 'false'])
    expect(
      [...heads()[1]!.querySelectorAll('.f-subagents-count')].map((el) => el.textContent),
    ).toEqual(['1 failed', '2'])
    expect(names()).toEqual(['Task c', 'Task d'])
    await act(async () => heads()[1]!.click())
    expect(names()).toEqual(['Task c', 'Task d', 'Task b', 'Task a'])
  })

  it('shows the first of very many, and the rest when asked', async () => {
    const list = Array.from({ length: 40 }, (_, i) => helper(`h${i}`, 31 + i / 10))
    await draw(list, [asks[1]!, ...list.map(row)])
    expect(names()).toHaveLength(10)
    const more = host.querySelector<HTMLElement>('.f-subagents-more')!
    expect(more.textContent).toBe('Show 30 more')
    await act(async () => more.click())
    expect(names()).toHaveLength(40)
  })

  it('stops one, or all of them where each can be stopped', async () => {
    const now = { state: 'running' as const, stops: true as const }
    await draw([helper('a', 1, now), helper('b', 2, now)])
    await act(async () => host.querySelector<HTMLElement>('[aria-label="Stop Task b"]')!.click())
    const all = [...host.querySelectorAll('button')].find((el) => el.textContent === 'Stop all')!
    await act(async () => all.click())
    expect(at.stopped).toEqual([['b'], ['b', 'a']])
    await draw([helper('a', 1, { ...now, stopping: true }), helper('b', 2, { state: 'running' })])
    expect(host.textContent).not.toContain('Stop all')
    expect(host.textContent).toContain('Stopping…')
    expect(host.querySelector('[aria-label^="Stop "]')).toBeNull()
  })

  it('leads to its row in the chat', async () => {
    let asked: string | undefined
    const Chat = () => {
      asked = useJumpAsk('c1')?.item ?? asked
      return null
    }
    await draw([helper('a', 1)])
    const other = createRoot(document.createElement('div'))
    await act(async () => other.render(<Chat />))
    const show = host.querySelector<HTMLElement>('[aria-label="Show Task a in the chat"]')!
    await act(async () => show.click())
    expect(asked).toBe('a')
    await act(async () => other.unmount())
  })
})

describe('groupsOf', () => {
  it('puts one whose row isn’t loaded under the message before it, else under none', () => {
    const items = [said('m1', 10, 'Go'), { ...said('m2', 20, 'Later'), queued: true } as ChatItem]
    const groups = groupsOf([helper('x', 25), helper('y', 3)], asksOf(items))
    expect(groups.map((group) => [group.id, group.text, group.helpers.length])).toEqual([
      ['m1', 'Go', 1],
      ['', '', 1],
    ])
  })
})
