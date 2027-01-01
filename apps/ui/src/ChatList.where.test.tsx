// @vitest-environment happy-dom
import type { ChatSummary, Place } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Organize } from './chats'

// The project under a chat's name, where the chat doesn't stand under it (ProjectLine, WhereMenu).
vi.mock('./host', async (original) => {
  const real = await original<typeof import('./host')>()
  return { ...real, host: { ...real.host, demo: false, available: false, engine: false } }
})
vi.mock('./running', () => ({ drawRunning: () => {} }))
const server = vi.hoisted(() => ({
  chats: [] as ChatSummary[],
  places: null as Place[] | null,
  /** Those who hear that the chats are about to change. */
  before: new Set<() => void>(),
}))
vi.mock('./chat/store', async (original) => ({
  ...(await original<typeof import('./chat/store')>()),
  useChats: () => server.chats,
  useChatsKnown: () => true,
  beforeChatsChange: (hear: () => void) => {
    server.before.add(hear)
    return () => server.before.delete(hear)
  },
}))
const renamePlace = vi.hoisted(() => vi.fn())
vi.mock('./features/sidebar/store', async (original) => ({
  ...(await original<typeof import('./features/sidebar/store')>()),
  usePlaces: () => server.places,
  renamePlace,
}))

const { ChatList } = await import('./ChatList')
const { PROJECT_ORDER_KEY } = await import('./features/sidebar/order')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['showPopover'] ??= () => {}
proto['animate'] ??= () => ({
  finished: Promise.resolve(),
  cancel: () => {},
  addEventListener: () => {},
})
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let root: Root
let host: HTMLElement
beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

const chat = (id: string, cwd: string, updated: number, more: Partial<ChatSummary> = {}) =>
  ({ id, title: id, cwd, created: updated, updated, state: 'idle', ...more }) as ChatSummary
const place = (path: string, more: Partial<Place> = {}): Place =>
  ({ path, name: path.slice(1), pinned: false, created: 1, ...more }) as Place

const onSelect = vi.fn()
const onNewChat = vi.fn()
async function show(chats: ChatSummary[], organize: Organize = 'project', places: Place[] = []) {
  server.chats = chats
  server.places = places
  localStorage.setItem(
    'yolren.chats.view',
    JSON.stringify({ organize, sort: 'updated', collapsed: [], more: [] }),
  )
  const draw = () =>
    act(async () =>
      root.render(
        <ChatList selected="new" onSelect={onSelect} onNewChat={onNewChat} onGone={() => {}} />,
      ),
    )
  await draw()
  return draw
}
const all = <T extends HTMLElement>(sel: string) => [...host.querySelectorAll<T>(sel)]
const row = (id: string) => host.querySelector<HTMLElement>(`[data-flip="chat:${id}"]`)!
const line = (id: string) => row(id).querySelector<HTMLButtonElement>('.f-where')
const headings = () => all('.yl-cproj__name').map((one) => one.textContent)
const choices = () => all('.yl-cm [role="option"]').map((one) => one.textContent)
const press = (at: HTMLElement, init: MouseEventInit = {}) =>
  act(async () => at.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, ...init })))
const pick = (words: string) =>
  press(
    all('.yl-cm [role="option"], .yl-cm .yl-dd__tray [role="button"]').find((one) =>
      one.textContent?.startsWith(words),
    )!,
  )

const WORK = [
  chat('new', '/shop', 90),
  chat('mid', '/shop', 80),
  chat('old', '/shop', 70, { pinned: true }),
  chat('away', '/shop', 60, { archived: true }),
  chat('other', '/api', 50),
  chat('alone', '', 40),
]

it('says the project of every chat that doesn’t stand under it, and only there', async () => {
  await show(WORK)
  const said = () =>
    Object.fromEntries(
      all('.yl-crow').map((one) => [
        one.dataset['flip']!.slice(5),
        one.querySelector('.f-where')?.textContent ?? null,
      ]),
    )
  expect(said()).toEqual({ old: 'shop', new: null, mid: null, other: null, alone: null })
  await act(async () => root.unmount())
  for (const organize of ['activity', 'date', 'list'] as const) {
    root = createRoot(host)
    await show(WORK, organize)
    expect(said()).toEqual({
      old: 'shop',
      new: 'shop',
      mid: 'shop',
      other: 'api',
      alone: 'No folder',
    })
    await act(async () => root.unmount())
  }
  root = createRoot(host)
})

it('opens what can be done in the project, without opening the chat', async () => {
  const more = Array.from({ length: 6 }, (_, i) => chat('abcdef'[i]!, '/shop', 10 + i))
  await show([...WORK, ...more], 'list', [place('/shop'), place('/api')])
  await press(line('old')!)
  expect(onSelect).not.toHaveBeenCalled()
  expect(line('old')!.getAttribute('aria-expanded')).toBe('true')
  // Not itself, none put away, the latest five; the one that is up is marked.
  expect(choices().map((one) => one?.replace(/\d+w?y?$/, ''))).toEqual([
    'New chat in shop',
    'new',
    'mid',
    'f',
    'e',
    'd',
  ])
  expect(all('.yl-cm [aria-selected="true"]').map((one) => one.textContent)).toHaveLength(1)
  await pick('mid')
  expect(onSelect.mock.calls.map(([id]) => id)).toEqual(['mid'])

  await press(line('other')!)
  await pick('New chat in api')
  expect(onNewChat).toHaveBeenCalledExactlyOnceWith('/api')
})

it('starts a chat without a project from one that has none', async () => {
  await show(WORK, 'list')
  await press(line('alone')!)
  expect(choices()).toEqual(['New chat without a project'])
  expect(all('.yl-cm .yl-dd__tray')).toHaveLength(0)
  await pick('New chat')
  expect(onNewChat).toHaveBeenCalledExactlyOnceWith('')
})

it('leads to the project’s own menu, and renames it where it was pressed', async () => {
  await show(WORK, 'date', [place('/shop'), place('/api')])
  await press(line('mid')!)
  await pick('Project options')
  expect(choices()).toContain('Rename')
  await pick('Rename')
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Project name"]')!
  expect(field.closest('.yl-crow')).toBe(row('mid'))
  field.value = 'Store'
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  )
  expect(renamePlace).toHaveBeenCalledExactlyOnceWith('/shop', 'Store')
  expect(document.activeElement).toBe(line('mid'))
})

describe('a name that is being written on a row', () => {
  const field = () => host.querySelector<HTMLInputElement>('.yl-crow input')
  const write = (words: string) => {
    field()!.value = words
    field()!.setSelectionRange(words.length, words.length)
  }
  const renameOn = async (id: string) => {
    await press(line(id)!)
    await pick('Project options')
    await pick('Rename')
  }

  it('stays on it while its chat ends its turn', async () => {
    const chats = (state: ChatSummary['state']) => [
      chat('runs', '/shop', 90, { state }),
      chat('b', '/api', 80),
    ]
    const draw = await show(chats('running'), 'activity', [place('/shop'), place('/api')])
    await renameOn('runs')
    write('My better shop')
    const before = field()
    const group = row('runs').parentElement
    // The pointer is elsewhere, which lets the rows go to their places.
    const out = new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })
    await act(async () => all('.yl-chats')[0]!.dispatchEvent(out))
    await act(async () => server.before.forEach((hear) => hear()))
    server.chats = chats('idle')
    await draw()
    expect(row('runs').dataset['status']).not.toBe('running')
    expect(row('runs').parentElement).toBe(group)
    expect(field()).toBe(before)
    expect(field()!.value).toBe('My better shop')
  })

  it('goes on in another list when its chat goes there', async () => {
    const places = [place('/shop'), place('/api')]
    const draw = await show(WORK, 'list', places)
    await renameOn('old')
    write('My bet')
    const before = field()
    server.chats = WORK.map((one) => (one.id === 'old' ? { ...one, pinned: false } : one))
    await draw()
    expect(field()).not.toBe(before)
    expect([field()!.value, field()!.selectionStart, field()!.selectionEnd]).toEqual([
      'My bet',
      6,
      6,
    ])
    expect(document.activeElement).toBe(field())
    expect(renamePlace).not.toHaveBeenCalled()
  })

  it('is kept and over when its place is gone', async () => {
    const places = [place('/shop'), place('/api')]
    const pinned = (on: boolean) =>
      WORK.map((one) => (one.id === 'old' ? { ...one, pinned: on } : one))
    const draw = await show(pinned(true), 'project', places)
    await renameOn('old')
    write(' My better  shop ')
    server.chats = pinned(false)
    await draw()
    expect(renamePlace).toHaveBeenCalledExactlyOnceWith('/shop', 'My better shop')
    // Back again it is a row like any other, and takes no focus.
    server.chats = pinned(true)
    await draw()
    expect(field()).toBeNull()

    // With nothing written, nothing changes.
    await renameOn('old')
    expect(field()).not.toBeNull()
    server.chats = pinned(false)
    await draw()
    server.chats = pinned(true)
    await draw()
    expect(field()).toBeNull()
    expect(renamePlace).toHaveBeenCalledTimes(1)
  })

  it('leaves the other chats free to be moved when its own was deleted', async () => {
    const draw = await show(WORK, 'project', [place('/shop'), place('/api')])
    const first = () => row('mid').querySelector<HTMLElement>('.yl-crow__main')!
    await act(async () =>
      row('new')
        .querySelector('.yl-crow__main')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })),
    )
    write('Another')
    server.chats = WORK.filter((one) => one.id !== 'new')
    await draw()
    const move = (type: string, x: number) =>
      new PointerEvent(type, { clientX: x, clientY: 5, button: 0, buttons: 1, bubbles: true })
    await act(async () => first().dispatchEvent(move('pointerdown', 5)))
    await act(async () => window.dispatchEvent(move('pointermove', 25)))
    expect(all('.yl-chats__ghost')).toHaveLength(1)
    await act(async () => window.dispatchEvent(move('pointercancel', 25)))
  })
})

it('leads on to the project’s own menu when the pin is taken away under the open one', async () => {
  const places = [place('/shop'), place('/api')]
  const pinned = (on: boolean) =>
    WORK.map((one) => (one.id === 'old' ? { ...one, pinned: on } : one))
  const heading = () => all('.yl-cproj').find((one) => one.textContent === 'shop')
  const draw = await show(pinned(true), 'project', places)
  const unpinned = async () => {
    server.chats = pinned(true)
    await draw()
    await press(line('old')!)
    server.chats = pinned(false)
    await draw()
    expect(line('old')).toBeNull()
  }
  const escape = () =>
    act(async () =>
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
    )
  await unpinned()
  await escape()
  expect(document.activeElement).toBe(heading())

  await unpinned()
  await pick('Project options')
  expect(choices()).toContain('Rename')
  await escape()
  expect(document.activeElement).toBe(heading())

  await unpinned()
  await pick('Project options')
  await pick('Rename')
  expect(host.querySelector('.yl-cproj__row input')).toBe(document.activeElement)
})

it('chooses among the project’s chats from there, wherever they stand', async () => {
  const more = Array.from({ length: 12 }, (_, i) => chat('abcdefghijkl'[i]!, '/shop', 10 + i))
  await show([...WORK, ...more], 'activity', [place('/shop'), place('/api')])
  await press(line('old')!)
  await pick('Project options')
  await pick('Select chats')
  expect(all('.yl-crow[data-chosen]')).toHaveLength(0)
  await press(all('.f-choose__word').find((one) => one.textContent === 'All')!)
  // Those behind Show more too, and none of another project or put away.
  expect(all('.yl-crow[data-chosen]')).toHaveLength(3 + more.length)
  expect(row('other').dataset['chosen']).toBeUndefined()
})

it('is part of its row while several chats are chosen', async () => {
  await show(WORK, 'list')
  await press(line('mid')!, { ctrlKey: true })
  expect(all('.yl-cm')).toHaveLength(0)
  expect(row('mid').dataset['chosen']).toBe('true')
  expect(all('.f-where').every((one) => one.hasAttribute('inert'))).toBe(true)
})

it('leaves the keys with the row once several are chosen from there', async () => {
  await show(WORK, 'list', [place('/shop'), place('/api')])
  const main = (id: string) => row(id).querySelector('.yl-crow__main')
  for (const how of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
    line('mid')!.focus()
    await press(line('mid')!, how)
    expect(row('mid').dataset['chosen']).toBe('true')
    expect(document.activeElement).toBe(main('mid'))
    await act(async () =>
      main('mid')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    )
    expect(all('.yl-crow[data-chosen]')).toHaveLength(0)
  }
  // And from the project's menu there, with the keys: Select chats is its fourth.
  await press(line('mid')!)
  await pick('Project options')
  const sheet = all('.yl-cm').find((one) => one.textContent?.includes('Select chats'))!
  expect(sheet.querySelectorAll('[role="option"]')[3]!.textContent).toBe('Select chats')
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter'])
    await act(async () => sheet.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
  expect(all('.f-where').every((one) => one.hasAttribute('inert'))).toBe(true)
  expect(document.activeElement).toBe(main('mid'))
})

it('renames the project from there with F2, as its own row does', async () => {
  await show(WORK, 'list', [place('/shop')])
  const f2 = (id: string) =>
    act(async () =>
      line(id)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true })),
    )
  await f2('mid')
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Project name"]')
  expect(field?.closest('.yl-crow')).toBe(row('mid'))
  await act(async () =>
    field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  )
  expect(document.activeElement).toBe(line('mid'))
  // One the server doesn't keep has no name to change.
  await f2('alone')
  expect(host.querySelector('input[aria-label="Project name"]')).toBeNull()
})

it('takes a project away while its only chat is pinned, and back to its place after', async () => {
  const chats = (pinned: boolean) => [
    chat('a', '/one', 90),
    chat('b', '/two', 80, { pinned }),
    chat('c', '/three', 70),
    chat('d', '/three', 60, { pinned: true }),
  ]
  const places = [place('/one'), place('/two'), place('/three'), place('/empty')]
  localStorage.setItem(PROJECT_ORDER_KEY, JSON.stringify(['/three', '/two', '/one', '/empty']))
  await show(chats(false), 'project', places)
  expect(headings()).toEqual(['three', 'two', 'one', 'empty'])
  const draw = await show(chats(true), 'project', places)
  expect(headings()).toEqual(['three', 'one', 'empty'])
  expect(line('b')!.textContent).toBe('two')

  // Others moved meanwhile: it keeps its place among them all the same.
  const one = all('.yl-cproj').find((it) => it.textContent === 'one')!
  await act(async () =>
    one.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }),
    ),
  )
  expect(headings()).toEqual(['one', 'three', 'empty'])
  expect(JSON.parse(localStorage.getItem(PROJECT_ORDER_KEY)!)).toEqual([
    '/one',
    '/two',
    '/three',
    '/empty',
  ])
  server.chats = [...chats(true), chat('e', '/two', 95)]
  await draw()
  expect(headings()).toEqual(['one', 'two', 'three', 'empty'])
})

it('keeps a project you pinned yourself, whatever is listed in it', async () => {
  await show([chat('a', '/one', 90, { pinned: true })], 'project', [
    place('/one', { pinned: true }),
  ])
  expect(headings()).toEqual(['one'])
  expect(host.querySelector('.yl-chats__empty')!.textContent).toBe('Its chat is pinned')
})
