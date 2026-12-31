// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Agent, ChatHelper, ChatItem, ChatSummary, ScheduledChat } from '@yolren/contracts'
import type { Task } from '../tasks'

vi.mock('../running', () => ({ drawRunning: () => {} }))
vi.mock('../flip', () => ({ play: () => {}, snapshot: () => new Map() }))
const went: unknown[] = []
vi.mock('../tabAsk', () => ({ askTab: (tab: { page: string }) => void went.push(tab.page) }))
vi.mock('../chat/navigator', () => ({
  askJump: (chat: string, item: string) => void went.push([chat, item]),
}))

const state = {
  open: 'x' as string | null,
  chats: [] as ChatSummary[],
  items: [] as ChatItem[],
  tasks: [] as Task[],
  helpers: new Map<string, ChatHelper[]>(),
  schedules: [] as Partial<ScheduledChat>[],
  agents: [] as Partial<Agent>[],
}
vi.mock('../agents', async (original) => ({
  ...(await original<typeof import('../agents')>()),
  useAgents: () => ({ known: true, complete: true, agents: state.agents }),
}))
vi.mock('../features/schedules/schedules', async (original) => ({
  ...(await original<typeof import('../features/schedules/schedules')>()),
  useSchedules: () => ({ known: true, available: true, list: state.schedules }),
}))
vi.mock('../chat/store', async (original) => ({
  ...(await original<typeof import('../chat/store')>()),
  useCurrentChat: () => state.open,
  useSummary: (id: string | null) => state.chats.find((one) => one.id === id) ?? null,
  useChatInfo: () => null,
  useChats: () => state.chats,
  useSideChats: () => [],
  chatData: () => ({ items: state.items }),
  useChat: () => ({ items: state.items, loaded: true }),
}))
vi.mock('../tasks', async (original) => ({
  ...(await original<typeof import('../tasks')>()),
  useTasks: () => state.tasks,
  useTasksHeard: () => true,
}))
const stopped: unknown[] = []
const watched: string[][] = []
vi.mock('../features/subagents/store', async (original) => ({
  ...(await original<typeof import('../features/subagents/store')>()),
  useHelpersOf: (chats: string[]) => {
    watched.push(chats)
    return new Map([...state.helpers].filter(([chat]) => chats.includes(chat)))
  },
  stopHelpers: (chat: string, list: ChatHelper[]) =>
    void stopped.push([chat, list.map((one) => one.item)]),
}))
const { TasksPane } = await import('./Tasks')

const chat = (id: string, more: Partial<ChatSummary> = {}) =>
  ({
    id,
    title: `Chat ${id}`,
    agent: 'claude-code',
    state: 'running',
    at: 1,
    ...more,
  }) as ChatSummary
const helper = (item: string, more: Partial<ChatHelper> = {}): ChatHelper => ({
  item,
  task: `Task ${item}`,
  at: Date.now() - 5_000,
  state: 'running',
  ...more,
})

let root: ReturnType<typeof createRoot> | undefined
afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ''
  const none = { chats: [], items: [], tasks: [], helpers: new Map(), schedules: [], agents: [] }
  Object.assign(state, { open: 'x', ...none })
  for (const list of [went, stopped, watched]) list.length = 0
})
function pane() {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
  act(() => root!.render(<TasksPane active={false} />))
  const all = (what: string) => [...box.querySelectorAll<HTMLElement>(what)]
  const texts = (what: string) => all(what).map((one) => one.textContent)
  const row = (words: string) => all('.yl-task').find((one) => one.textContent!.includes(words))!
  return { box, all, texts, row }
}
const press = (el: Element | null | undefined) => act(() => (el as HTMLElement).click())
const part = (row: HTMLElement, what: string) => row.querySelector(what)?.textContent

describe('subagents in the list of what works beside the chats', () => {
  it('says of each what it is, what it does and how it stands, in the same words', () => {
    state.chats = [chat('x')]
    const known = { type: 'Explore', model: 'm', modelName: 'Opus 5.6', effort: 'high', tools: 3 }
    state.helpers.set('x', [
      helper('works', { ...known, report: 'Reading rows.ts' }),
      helper('asks', { needs: 'approval', now: 'Running a command' }),
      helper('waits', { queued: true }),
      helper('broke', { state: 'failed', ms: 180_000, report: 'Rate limit reached.\nLater.' }),
      helper('went', { state: 'done', ms: 720_000, report: 'All fine.' }),
    ])
    const { row, texts } = pane()
    expect(part(row('works'), '.f-work__facts')).toBe(
      'Subagent · Explore · Opus 5.6 · High · 3 steps',
    )
    expect(part(row('works'), '.f-work__line')).toBe('Reading rows.ts')
    expect(row('works').querySelector('[data-works]')).not.toBeNull()
    expect(part(row('asks'), '.yl-task__when')).toBe('Needs you')
    expect(part(row('waits'), '.yl-task__when')).toBe('Waiting its turn')
    for (const still of ['asks', 'waits', 'broke', 'went']) {
      expect(row(still).querySelector('[data-works]')).toBeNull()
    }
    expect(part(row('broke'), '.yl-task__when')).toBe('Failed · 3m')
    expect(part(row('broke'), '.f-work__line')).toBe('Rate limit reached.')
    expect(part(row('went'), '.yl-task__when')).toBe('Done · 12m')
    expect(row('went').querySelector('.f-work__line')).toBeNull()
    expect(texts('.yl-tasks__name')[0]).toBe('Running now 3')
  })

  it('names the account of one that runs as another than its chat, as the switcher does', () => {
    const account = { builtIn: false, signedIn: true, limits: [], standing: 'ready' as const }
    state.agents = [
      {
        id: 'claude-code',
        name: 'Claude Code',
        accounts: [
          { ...account, id: 'default', builtIn: true, email: 'me@example.com' },
          { ...account, id: 'work', email: 'team.lead@example.com' },
          { ...account, id: 'spare', email: 'spare@example.com', label: 'For tests' },
          { ...account, id: 'bare' },
        ],
      },
    ]
    state.chats = [chat('x')]
    const known = { agent: 'claude-code', model: 'm', modelName: 'Opus 5.6', tools: 3 }
    state.helpers.set('x', [
      helper('one', { ...known, account: 'work' }),
      helper('two', { ...known, account: 'spare' }),
      helper('home', known),
      helper('gone', { ...known, account: 'removed' }),
      // Nothing tells it apart: it would read as its agent.
      helper('plain', { ...known, account: 'bare' }),
    ])
    const { row } = pane()
    const facts = (of: string) => part(row(`Task ${of}`), '.f-work__facts')
    expect(facts('one')).toBe('Subagent · Opus 5.6 · team.lead · 3 steps')
    expect(facts('two')).toBe('Subagent · Opus 5.6 · For tests · 3 steps')
    expect(facts('home')).toBe('Subagent · Opus 5.6 · 3 steps')
    expect(facts('gone')).toBe('Subagent · Opus 5.6 · 3 steps')
    expect(facts('plain')).toBe('Subagent · Opus 5.6 · 3 steps')
  })

  it('has a workflow as one entry, with its agents counted and the phase it is in', () => {
    state.chats = [chat('x')]
    const agents = [{ id: 'a', state: 'running' as const, phase: 1 }]
    const workflow = { name: 'review-all', total: 22, ended: 7, failed: 1, phases: ['Map', 'Look'] }
    state.helpers.set('x', [helper('w', { workflow: { ...workflow, agents } })])
    const { row, texts } = pane()
    expect(texts('.yl-task')).toHaveLength(1)
    expect(part(row('Review all'), '.f-work__facts')).toBe(
      'Workflow · 7 of 22 agents done · 1 failed',
    )
    expect(part(row('Review all'), '.f-work__line')).toBe('Phase 2 of 2 · Look')
  })

  it('names a command by what it does, or by itself in short, and has all of it in the hint', () => {
    state.chats = [chat('x')]
    const run = (id: string, command: string, more: Partial<Task> = {}): Task => ({
      id,
      chat: 'x',
      command,
      from: 'Chat x',
      started: 1,
      status: 'running',
      output: [],
      ...more,
    })
    const long = 'node C:/work/app/tools/cloud/full.mjs one/two > full.txt 2>&1'
    state.tasks = [
      run('a', 'npx vitest run src/a.test.ts 2>&1 | tail -20', { kind: 'command' }),
      run('b', long, { kind: 'command' }),
      run('c', 'mcp__github__list_issues', { kind: 'tool' }),
    ]
    const { all, texts } = pane()
    expect(texts('.yl-task__command').sort()).toEqual([
      'List issues',
      'Tests',
      'node C:/work/…/full.mjs one/two',
    ])
    expect(texts('.f-work__facts').sort()).toEqual([
      'Command',
      'Command · npx vitest run src/a.test.ts',
      'Tool',
    ])
    expect(all('.yl-task__command').map((one) => one.title)).toContain(long)
  })

  it('says on the page of a failed one why it failed, where its conversation does not', () => {
    state.chats = [chat('x', { state: 'idle' })]
    const failed = { state: 'failed' as const, ms: 9_000, transcript: 'saved' as const }
    state.helpers.set('x', [helper('a', { ...failed, report: 'Rate limit reached.' })])
    const text = (words: string) => ({ id: 't', kind: 'text', at: 1, text: words, live: false })
    state.items = [text('I start with the list.')] as never
    const first = pane()
    press(first.row('Task a').querySelector('.yl-task__main'))
    expect(first.texts('.f-subagents-section')).toEqual(['Why it failedRate limit reached.'])
    act(() => root!.unmount())
    state.items = [text('Rate limit reached.')] as never
    const said = pane()
    press(said.row('Task a').querySelector('.yl-task__main'))
    expect(said.texts('.f-subagents-section')).toEqual([])
  })

  it('stops one, or all of a chat’s at once, and shows one in its chat', () => {
    state.chats = [chat('x'), chat('y', { state: 'idle', background: { agents: 2 } as never })]
    state.helpers.set('x', [helper('a', { stops: true }), helper('b')])
    state.helpers.set('y', [helper('c', { stops: true }), helper('d', { stops: true })])
    const { box, row, texts } = pane()
    // The chats at work are those whose subagents are asked for, the open one first.
    expect(watched.at(-1)).toEqual(['x', 'y'])
    expect(texts('.f-work__chatline')).toEqual(['This chat2', 'Chat y2'])
    // One that can be stopped is stopped at its own row.
    expect(box.textContent!.match(/Stop subagents/g)).toHaveLength(1)
    press([...box.querySelectorAll('button')].find((one) => one.textContent === 'Stop subagents'))
    press(row('Task a').querySelector('[aria-label="Stop Task a"]'))
    expect(row('Task b').querySelector('[aria-label^="Stop"]')).toBeNull()
    expect(stopped).toEqual([
      ['y', ['c', 'd']],
      ['x', ['a']],
    ])
    press(row('Task d').querySelector('[title="Show in chat"]'))
    press(box.querySelector('button.f-work__chatline'))
    expect(went).toEqual(['chat:y', ['y', 'd'], 'chat:y'])
  })

  it('comes back from a page to where it stood, with the keyboard on that row', () => {
    state.chats = [chat('x')]
    const agents = [{ id: 'a1', label: 'Map it', state: 'done' as const, transcript: 't' }]
    const workflow = { name: 'look-at-all', total: 1, ended: 1, failed: 0, agents }
    state.helpers.set('x', [helper('a'), helper('w', { workflow })])
    const { box, row, all } = pane()
    const here = () => document.activeElement!.textContent
    const button = (label: string) => box.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
    const list = box.querySelector('.yl-pane__body')!
    list.scrollTop = 40
    row('Look at all').querySelector<HTMLElement>('.yl-task__main')!.focus()
    press(document.activeElement)
    expect(document.activeElement).toBe(button('All tasks'))
    // An agent that was opened still is after its conversation was read.
    press(all('.f-flow__row')[0])
    press(all('.f-flow__talk')[0])
    press(button('Look at all'))
    expect(here()).toBe('Open conversation')
    press(button('All tasks'))
    expect(here()).toContain('Look at all')
    expect(box.querySelector('.yl-pane__body')!.scrollTop).toBe(40)
  })

  it('has the run of a schedule that goes on under its own line, which opens its chat', () => {
    state.chats = [chat('x', { state: 'idle' }), chat('s')]
    const last = { outcome: 'started' as const, due: 1, at: Date.now() - 5_000, chat: 's' }
    const nightly = { id: 'n', name: 'Nightly check', agent: 'codex' as const, model: 'gpt-x' }
    const over = { ...nightly, id: 'o', name: 'Over', last: { ...last, over: true as const } }
    state.schedules = [{ ...nightly, last }, over]
    const { box, all, texts, row } = pane()
    expect(texts('.f-work__chatline')).toEqual(['Schedules'])
    expect(all('.yl-task')).toHaveLength(1)
    expect(part(row('Nightly check'), '.f-work__facts')).toBe('Scheduled chat · gpt-x')
    press(box.querySelector('.yl-task__main'))
    expect(went).toEqual(['chat:s'])
  })

  it('has twelve of one message in one row once they ended, which opens to each', () => {
    state.chats = [chat('x', { state: 'idle' })]
    const list = Array.from({ length: 12 }, (_, n) =>
      helper(`h${n}`, { state: n < 2 ? 'failed' : 'done', ms: 1000 }),
    )
    state.helpers.set('x', list)
    state.items = [
      { id: 'm', kind: 'user', at: 1, text: 'Look at every page', parts: [] },
      ...list.map((one) => ({ id: one.item, kind: 'tool', tool: 'agent', helper: one })),
    ] as never
    const { all, row } = pane()
    expect(all('.yl-task')).toHaveLength(1)
    const batch = row('12 subagents')
    expect(part(batch, '.yl-task__when')).toBe('2 failed')
    press(batch.querySelector('.yl-task__main'))
    expect(all('.yl-task .yl-task')).toHaveLength(12)
    press([...all('button')].find((one) => one.textContent === 'Clear finished'))
    expect(all('.yl-task')).toHaveLength(0)
  })
})
