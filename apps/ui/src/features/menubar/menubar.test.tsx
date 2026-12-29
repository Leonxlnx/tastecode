// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import type { ChatSummary } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// What main takes of it: a row it turns down would leave the whole bar as it was.
import { parseMenuBar } from '../../../../desktop/src/mac-menu-bar'
import type { Chat } from '../../chats'
import { boxRows, type BoxNow } from './BoxMenu'
import {
  accelerator,
  holdMenuKeys,
  menusNow,
  pickRow,
  plainMenus,
  short,
  titled,
  useMenuBar,
  type Menus,
  type Row,
} from './bar'
import { chatRows, type ChatNow } from './chatRows'
import { windowMenus, type WindowState } from './windowMenus'

const flat = (rows: readonly Row[]): Exclude<Row, 'line' | { title: string }>[] =>
  rows.flatMap((row) => {
    if (row === 'line' || 'title' in row) return []
    return 'rows' in row ? [row, ...flat(row.rows)] : [row]
  })
const all = (menus: Menus) => Object.values(menus).flatMap(flat)
const named = (rows: readonly Row[], label: string) =>
  flat(rows).find((row) => row.label === label) as Extract<Row, { id: string }>

/** An acts object whose calls are noted by name. */
function noted<T extends object>() {
  const calls: unknown[][] = []
  const acts = new Proxy({} as T, {
    get:
      (_target, name) =>
      (...args: unknown[]) =>
        void calls.push([name, ...args]),
  })
  return { acts, calls }
}

const chat = (id: string, more: Partial<ChatSummary> = {}): ChatSummary => ({
  id,
  title: `Chat ${id}`,
  cwd: '/code/syntax',
  agent: 'claude',
  created: 0,
  updated: 0,
  state: 'idle',
  unread: false,
  ...more,
})

const WINDOW: WindowState = {
  keyOf: (id) => ({ newTab: '⌘T  or  ⌘N', closeTab: '⌘W', nextTab: '⌃Tab' })[id],
  update: { status: 'current', currentVersion: '0.6.0' },
  tabs: [
    { id: 't1', label: 'New chat', on: true },
    { id: 't2', label: 'Settings', on: false },
  ],
  railOpen: true,
  panel: { open: true, wide: false, tool: 'terminal' },
  tools: [
    { id: 'terminal', label: 'Terminal' },
    { id: 'chat', label: 'Side chat' },
  ],
  chat: 'b',
  chats: [
    chat('a', { updated: 1 }),
    chat('b', { updated: 3, state: 'running' }),
    chat('gone', { updated: 9, archived: true }),
  ],
  box: true,
  findable: true,
  waiting: 2,
  projects: [{ id: '/code/syntax', name: 'syntax' }],
  folder: '/code/syntax',
  editor: 'Cursor',
  scripts: [{ name: 'dev', run: 'pnpm dev' }],
  look: 'dark',
  zoom: { level: 1, in: true, out: true },
  usage: true,
  feedback: true,
  closable: true,
}

const CHAT: ChatNow = {
  chat: {
    ...chat('b'),
    project: '/code/syntax',
    status: 'idle',
    real: true,
    archived: false,
  } as Chat,
  pinned: false,
  marks: 'unread',
  muted: false,
  ready: true,
  places: [{ id: '/code/other', name: 'other' }],
  snoozes: [{ id: 'tomorrow', label: 'Tomorrow', end: '9:00' }],
}

const model = (id: string, more = {}) => ({
  id,
  model: id,
  name: id.toUpperCase(),
  efforts: ['low', 'high'],
  ...more,
})
const BOX: BoxNow = {
  providers: [
    {
      id: 'claude',
      name: 'Claude Code',
      logo: '',
      models: [model('one'), model('was', { older: true })],
    },
    { id: 'codex', name: 'Codex', logo: '', models: [model('two')] },
  ],
  model: 'two',
  efforts: { names: ['Low', 'High'], at: 1 },
  beside: { name: 'Ultracode', on: true },
  fast: false,
  modes: [
    { id: 'ask', label: 'Ask first' },
    { id: 'full', label: 'Full access' },
  ],
  mode: 'full',
  questions: { on: true, wait: 12 },
}

describe('a key as the menus take it', () => {
  it.each([
    ['⌘K', 'Command+K'],
    ['⇧⌘D', 'Shift+Command+D'],
    ['⌥⌘B', 'Alt+Command+B'],
    ['⌘T  or  ⌘N', 'Command+N'],
    ['⌘[', 'Command+['],
    ['⌘+', 'Command+Plus'],
    ['⌃⇧Tab', 'Control+Shift+Tab'],
    ['⇧⌘Page Up', 'Shift+Command+PageUp'],
  ])('writes %s as %s', (keys, key) => expect(accelerator(keys)).toBe(key))

  it('leaves ⌃ and a letter to a terminal, and has none for a key it can’t name', () => {
    for (const keys of ['⌃G', '⌃K', '⌘Ü', '⌘', 'K', '', undefined])
      expect(accelerator(keys)).toBeUndefined()
  })
})

describe('the rows', () => {
  it('offers Send Feedback in Help only with an inbox', () => {
    const { acts, calls } = noted<never>()
    const links = windowMenus({ ...WINDOW, feedback: false }, acts).help!
    expect(flat(links).map((row) => row.label)).toEqual(['Documentation', 'What’s New'])
    named(links, 'Documentation').run()
    named(links, 'What’s New').run()
    named(windowMenus(WINDOW, acts).help!, 'Send Feedback…').run()
    expect(calls).toEqual([['help', 'docs'], ['help', 'news'], ['feedback']])
  })

  it('are ones main takes, each with an id of its own', () => {
    const { acts } = noted<never>()
    const menus = windowMenus(WINDOW, acts)
    menus.chat!.push('line', ...chatRows(CHAT, acts))
    menus.agent!.unshift(...boxRows(BOX, acts), 'line')
    const bar = plainMenus(menus)
    expect(parseMenuBar(bar)).toEqual(bar)
    const ids = all(menus).flatMap((row) => ('id' in row ? [row.id] : []))
    expect(ids).toHaveLength(new Set(ids).size)
  })

  it('stay ones main takes with hundreds of models, chats and folders, and one far too deep', () => {
    const { acts } = noted<never>()
    const many = <T,>(make: (at: number) => T) => Array.from({ length: 400 }, (_, at) => make(at))
    const deep = `/${'deep/'.repeat(200)}`
    const menus = windowMenus(
      {
        ...WINDOW,
        tabs: many((at) => ({ id: `t${at}`, label: 'x'.repeat(500), on: at === 0 })),
        chats: many((at) => chat(`c${at}`, { title: 'y '.repeat(500) })),
        projects: [
          { id: deep, name: 'deep' },
          ...many((at) => ({ id: `/p${at}`, name: `p${at}` })),
        ],
        scripts: many((at) => ({ name: `s${at}`, run: `s${at}` })),
      },
      acts,
    )
    const providers = Array.from({ length: 16 }, (_, agent) => ({
      ...BOX.providers[0]!,
      id: `agent${agent}`,
      models: many((at) => model(`a${agent}-${at}`)),
    }))
    const agent = boxRows({ ...BOX, providers, model: 'a3-399' }, acts)
    const bar = plainMenus({ ...menus, agent })
    expect(parseMenuBar(bar)).toEqual(bar)
    expect(JSON.stringify(bar)).not.toContain('deep/')
    // The one in use is there, however far down.
    expect(named(agent, 'A3-399').on).toBe(true)
  })

  it('say what the window can do now', () => {
    const { acts, calls } = noted<never>()
    const menus = windowMenus(WINDOW, acts)
    expect(named(menus.view!, 'Hide Sidebar')).toBeDefined()
    expect(named(menus.view!, 'Terminal').on).toBe(true)
    expect(named(menus.view!, 'Side Chat').on).toBe(false)
    expect(named(menus.view!, 'Dark').on).toBe(true)
    expect(named(menus.view!, 'Actual Size').off).toBe(true)
    expect(named(menus.file!, 'Open in Cursor').off).toBe(false)
    expect(named(menus.go!, 'Waiting for You (2)').off).toBe(false)
    // The latest first, without what was put away.
    expect(
      flat(menus.go!).flatMap((row) => (row.label.startsWith('Chat ') ? [row.label] : [])),
    ).toEqual(['Chat b', 'Chat a'])
    expect(named(menus.window!, 'Settings').keys).toBe('⌘2')
    named(menus.view!, 'Side Chat').run()
    named(menus.view!, 'Zoom Out').run()
    named(menus.go!, 'Chat a').run()
    named(menus.file!, 'dev').run()
    expect(calls).toEqual([
      ['tool', 'chat'],
      ['zoom', -1],
      ['chat', 'a'],
      ['runScript', 'pnpm dev'],
    ])
  })

  it('are grey where there is nothing to do', () => {
    const { acts } = noted<never>()
    const menus = windowMenus(
      {
        ...WINDOW,
        tabs: WINDOW.tabs.slice(0, 1),
        panel: { open: false, wide: false, tool: null },
        chat: null,
        chats: [],
        box: false,
        findable: false,
        waiting: 0,
        projects: [],
        folder: null,
        editor: undefined,
        scripts: [],
        closable: false,
      },
      acts,
    )
    for (const [menu, label] of [
      ['file', 'New Chat in'],
      ['file', 'Open in Code Editor'],
      ['file', 'Show in Finder'],
      ['file', 'Run Script'],
      ['file', 'Close Tab'],
      ['edit', 'Find…'],
      ['edit', 'Go to Message…'],
      ['view', 'Hide Chat Behind Panel'],
      ['go', 'Waiting for You'],
      ['chat', 'Write a Message'],
      ['window', 'Show Next Tab'],
    ] as const)
      expect(named(menus[menu]!, label).off, label).toBe(true)
    expect(menus.go).not.toContainEqual({ title: 'Recent Chats' })
  })

  it('omit the update check and its separator in a test build', ({ onTestFinished }) => {
    const { acts } = noted<never>()
    const state = { ...WINDOW, update: { status: 'unsupported', currentVersion: '1' } as const }
    expect(windowMenus(state, acts).app![0]).toMatchObject({ id: 'update' })
    vi.stubGlobal('harness', { testBuild: true })
    onTestFinished(() => void vi.unstubAllGlobals())
    expect(windowMenus(state, acts).app![0]).toMatchObject({ id: 'settings' })
  })

  it('follow an update', () => {
    const { acts } = noted<never>()
    const first = (status: string) =>
      flat(
        windowMenus(
          { ...WINDOW, update: { status, currentVersion: '1', version: '2.0.0' } as never },
          acts,
        ).app!,
      )[0]!.label
    expect(['current', 'checking', 'downloading', 'ready'].map(first)).toEqual([
      'Check for Updates…',
      'Checking for Updates…',
      'Getting Version 2.0.0…',
      'Update to 2.0.0…',
    ])
  })
})

describe('the chat that’s up', () => {
  const off = (now: Partial<ChatNow>) =>
    chatRows({ ...CHAT, ...now }, noted<never>().acts).flatMap((row) =>
      row !== 'line' && !('title' in row) && row.off ? [row.label] : [],
    )

  it('can be stopped only while it works, and put away only at rest', () => {
    expect(off({})).toEqual(['Stop'])
    expect(off({ chat: { ...CHAT.chat!, state: 'running' }, marks: undefined })).toEqual([
      'Mark as Unread',
      'Snooze',
      'Archive',
    ])
    // Its helpers go on after its turn.
    expect(off({ chat: { ...CHAT.chat!, helping: true } })).not.toContain('Stop')
  })

  it('keeps its rows, grey, with no chat up', () => {
    const none = { ...CHAT, chat: undefined, marks: undefined, ready: false }
    const count = (now: ChatNow) => flat(chatRows(now, noted<never>().acts)).length
    expect(count(none)).toBe(count(CHAT))
    expect(off(none)).toHaveLength(
      chatRows(none, noted<never>().acts).filter((row) => row !== 'line').length,
    )
  })

  it('names what is so the other way round', () => {
    const rows = chatRows(
      { ...CHAT, pinned: true, muted: true, marks: 'read', chat: { ...CHAT.chat!, snoozed: 5 } },
      noted<never>().acts,
    )
    for (const label of ['Unpin', 'Unmute', 'Mark as Read', 'Wake Now'])
      expect(named(rows, label), label).toBeDefined()
  })
})

describe('the agent', () => {
  it('has the box’s own choices, with what is chosen marked', () => {
    const { acts, calls } = noted<never>()
    const rows = boxRows(BOX, acts)
    expect(rows[0]).toMatchObject({
      rows: [
        { title: 'Claude Code' },
        { label: 'ONE', on: false },
        { title: 'Codex' },
        { label: 'TWO', on: true },
        'line',
        { label: 'All Models…' },
      ],
    })
    expect(named(rows, 'High').on).toBe(true)
    expect(named(rows, 'Ultracode').on).toBe(true)
    expect(named(rows, 'Full access').on).toBe(true)
    // A time that was typed in has its place among the others.
    const times = flat(rows).filter((row) => 'id' in row && row.id.startsWith('wait:'))
    expect(times.map((row) => row.label)).toEqual([
      '1 min',
      '2 min',
      '5 min',
      '10 min',
      '12 min',
      '15 min',
      '30 min',
      '60 min',
      'No limit',
    ])
    named(rows, 'ONE').run()
    named(rows, 'Low').run()
    named(rows, 'Ask first').run()
    named(rows, 'No limit').run()
    expect(calls).toEqual([
      ['model', 'one'],
      ['effort', 0],
      ['mode', 'ask'],
      ['wait', null],
    ])
  })

  it('leaves out what the model or the agent has not', () => {
    const rows = boxRows(
      { ...BOX, beside: undefined, fast: undefined, questions: undefined },
      noted<never>().acts,
    )
    for (const label of ['Ultracode', 'Fast', 'Ask Me Questions', 'Time to Answer'])
      expect(named(rows, label), label).toBeUndefined()
  })

  it('has the way to the picker alone with no models yet', () => {
    const rows = boxRows({ ...BOX, providers: [] }, noted<never>().acts)
    expect(rows[0]).toMatchObject({ rows: [{ label: 'All Models…' }] })
  })

  it('gives each agent a menu of its own once there are many models', () => {
    const many = Array.from({ length: 30 }, (_, at) => model(`m${at}`))
    const rows = boxRows(
      { ...BOX, providers: [{ ...BOX.providers[0]!, models: many }, BOX.providers[1]!] },
      noted<never>().acts,
    )
    expect(rows[0]).toMatchObject({
      rows: [{ label: 'Claude Code' }, { label: 'Codex' }, 'line', {}],
    })
  })
})

describe('words', () => {
  it('are written as a Mac’s menus write them, and never as wide as the screen', () => {
    expect(['Side chat', 'iOS Simulator', 'Background tasks'].map(titled)).toEqual([
      'Side Chat',
      'iOS Simulator',
      'Background Tasks',
    ])
    expect(short('  two\n lines ')).toBe('two lines')
    expect(short('a'.repeat(100))).toHaveLength(64)
  })
})

describe('the bar', () => {
  const sent: unknown[] = []
  let picked: (id: string) => void = () => {}
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mac')
    sent.length = 0
    Object.assign(globalThis, {
      harness: {
        setMenuBar: (bar: unknown) => sent.push(bar),
        onMenuPick: (listener: (id: string) => void) => {
          picked = listener
          return () => {}
        },
      },
    })
  })
  afterEach(() => {
    cleanup()
    vi.runAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    delete (globalThis as { harness?: unknown }).harness
  })

  const go = vi.fn()
  function Window({ on = false }: { on?: boolean }) {
    useMenuBar('window', () => ({
      view: [{ id: 'side', label: 'Sidebar', keys: '⌘B', on, run: () => go(on) }],
    }))
    return null
  }
  const settle = () => act(() => void vi.advanceTimersByTime(200))

  it('hears what the parts say once, and again only when it differs', () => {
    const { rerender } = render(<Window />)
    rerender(<Window />)
    settle()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      view: [{ id: 'side', label: 'Sidebar', key: 'Command+B', on: false }],
      // With no chat box on the page its menus stay.
      agent: [{ label: 'Model', off: true }, { label: 'Effort' }, { label: 'Mode' }],
    })
    rerender(<Window />)
    settle()
    expect(sent).toHaveLength(1)
    rerender(<Window on />)
    settle()
    expect(sent).toHaveLength(2)
    // The row as it is now, not as it was sent.
    pickRow('side')
    expect(go).toHaveBeenLastCalledWith(true)
  })

  it('runs what was picked before the page could do it', () => {
    pickRow('side')
    go.mockClear()
    render(<Window />)
    settle()
    expect(go).toHaveBeenCalledTimes(1)
    settle()
    expect(go).toHaveBeenCalledTimes(1)
  })

  it('leaves every key to the page while a new one is pressed', () => {
    render(<Window />)
    settle()
    const release = holdMenuKeys()
    expect(JSON.stringify(sent.at(-1))).not.toContain('Command')
    release()
    settle()
    expect(JSON.stringify(sent.at(-1))).toContain('Command+B')
  })

  it('forgets a part that is gone', () => {
    render(<Window />).unmount()
    expect(menusNow().view).toBeUndefined()
    expect(picked).toBeTypeOf('function')
  })
})
