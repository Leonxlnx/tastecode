// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ChatSummary, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** Snoozing in the chat list: its menu, the Snoozed group, waking and taking it back. */
const wire = vi.hoisted(() => ({
  sent: [] as unknown[],
  hear: [] as ((message: unknown) => void)[],
}))
vi.mock('../../host', () => ({
  host: {
    available: false,
    engine: true,
    demo: false,
    on: (listener: (message: unknown) => void) => wire.hear.push(listener),
    send: (message: unknown) => wire.sent.push(message),
  },
  request: async () => ({}),
}))
vi.mock('../../running', () => ({ drawRunning: () => {} }))

const { ChatList } = await import('../../ChatList')
const { ConnectionLine } = await import('./ConnectionLine')

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel() {}, finish() {} })

// A Wednesday, ten in the morning.
const NOW = new Date(2026, 11, 23, 10).getTime()
const TOMORROW = new Date(2026, 11, 24, 9).getTime()

const chat = (id: string, over: Partial<ChatSummary> = {}): ChatSummary => ({
  id,
  title: id,
  cwd: 'E:/work/app',
  agent: 'codex',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
  pinned: false,
  archived: false,
  ...over,
})

const say = (message: HostMessage) =>
  act(async () => {
    for (const hear of wire.hear) hear(message)
  })
const list = (...chats: ChatSummary[]) => say({ type: 'chat.list', chats })
const sent = (type: string) =>
  wire.sent.filter((one) => (one as { type: string }).type === type) as Record<string, unknown>[]

/** The rows in sight: titles and what is at their end. */
const rows = () =>
  [...document.querySelectorAll('.yl-crow')]
    .filter((row) => !row.closest('[inert]'))
    .map((row) => row.querySelector('.yl-crow__text')!.textContent)
const group = () => screen.queryByRole('button', { name: /^Snoozed/ })
const menuOf = async (title: string) => {
  const row = screen.getByText(title).closest('button')!
  await act(async () => void fireEvent.contextMenu(row, { button: 2, clientX: 9, clientY: 9 }))
  return [...document.querySelectorAll('[role="dialog"] .yl-dd__label')].map(
    (label) => label.textContent,
  )
}
const pick = (label: string) =>
  act(async () => void fireEvent.click(screen.getByText(label, { selector: '.yl-dd__label' })))

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW })
  wire.sent.length = 0
  localStorage.clear()
  render(
    <div className="nd">
      <ChatList selected={null} onSelect={vi.fn()} onNewChat={vi.fn()} onGone={vi.fn()} />
      <ConnectionLine />
    </div>,
  )
  await say({ type: 'engine.state', state: 'open' })
})
afterEach(async () => {
  await act(async () => vi.advanceTimersByTime(10_000))
  cleanup()
  vi.useRealTimers()
})

it('snoozes a chat out of the list, into a folded group that says when it comes back', async () => {
  await list(chat('First'), chat('Second'))
  expect(group()).toBeNull()
  expect(await menuOf('First')).toEqual(expect.arrayContaining(['Archive', 'Snooze']))
  await pick('Snooze')
  await pick('Tomorrow')
  expect(sent('chat.snooze')).toEqual([{ type: 'chat.snooze', chat: 'First', until: TOMORROW }])
  // At once, before the server has answered.
  expect(rows()).toEqual(['Second'])
  expect(group()!.getAttribute('aria-expanded')).toBe('false')
  expect(document.querySelector('.f-sidebar-line')!.textContent).toMatch(
    /^Snoozed until tomorrow at .*Undo$/,
  )
  fireEvent.click(group()!)
  expect(rows()).toEqual(['Second', 'First'])
  const end = screen.getByText('First').closest('.yl-crow')!.querySelector('.yl-crow__meta')!
  expect(end.querySelector('[aria-hidden]')!.textContent).toBe('Tomorrow')
  expect(end.querySelector('.yl-sr')!.textContent).toMatch(/^Snoozed until tomorrow at /)
})

it('takes a snooze and an archiving back', async () => {
  await list(chat('First'), chat('Second'))
  await menuOf('First')
  await pick('Snooze')
  await pick('Next week')
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })))
  expect(sent('chat.snooze').at(-1)).toEqual({
    type: 'chat.snooze',
    chat: 'First',
    until: null,
    undo: true,
  })
  expect(rows()).toEqual(['First', 'Second'])
  await act(async () => vi.advanceTimersByTime(300))

  await menuOf('Second')
  await pick('Archive')
  expect(rows()).toEqual(['First'])
  const mac = navigator.userAgent.includes('Mac')
  await act(
    async () => void fireEvent.keyDown(document.body, { key: 'z', ctrlKey: !mac, metaKey: mac }),
  )
  expect(sent('chat.archive')).toEqual([
    { type: 'chat.archive', chat: 'Second', archived: true },
    { type: 'chat.archive', chat: 'Second', archived: false, undo: true },
  ])
  expect(rows()).toEqual(['First', 'Second'])
})

it('lists the next to come back first, and wakes one now', async () => {
  await list(
    chat('Late', { snoozed: TOMORROW + 9 * 86_400_000, updated: 9 }),
    chat('Soon', { snoozed: TOMORROW }),
    chat('Put', { archived: true }),
    chat('Here'),
  )
  const heads = [...document.querySelectorAll('.yl-cgroup__name')].map((one) => one.textContent)
  expect(heads).toEqual(['Snoozed', 'Archived'])
  fireEvent.click(group()!)
  expect(rows()).toEqual(['Here', 'Soon', 'Late'])
  const offered = await menuOf('Soon')
  expect(offered).toContain('Wake now')
  expect(offered).not.toContain('Snooze')
  expect(offered).not.toContain('Archive')
  await pick('Wake now')
  expect(sent('chat.snooze')).toEqual([{ type: 'chat.snooze', chat: 'Soon', until: null }])
})

it('does not offer to snooze a chat that works, waits for you or is pinned', async () => {
  await list(
    chat('Works', { state: 'running' }),
    chat('Asks', { state: 'waiting' }),
    chat('Kept', { pinned: true }),
    chat('Put', { archived: true }),
  )
  fireEvent.click(screen.getByRole('button', { name: /^Archived/ }))
  for (const title of ['Works', 'Asks', 'Kept', 'Put'])
    expect(await menuOf(title), title).not.toContain('Snooze')
})

it('wakes a snoozed chat you pin, which then stays in sight', async () => {
  await list(chat('Soon', { snoozed: TOMORROW }), chat('Here'))
  fireEvent.click(group()!)
  await menuOf('Soon')
  await pick('Pin')
  expect(sent('chat.pin')).toEqual([{ type: 'chat.pin', chat: 'Soon', pinned: true }])
  expect(sent('chat.snooze')).toEqual([{ type: 'chat.snooze', chat: 'Soon', until: null }])
  expect(group()).toBeNull()
  expect(rows()).toEqual(['Soon', 'Here'])
})

it('walks the rows with the arrows in every list, projects and groups included', async () => {
  // happy-dom lays nothing out: every row drawn counts as in sight.
  const rects = vi
    .spyOn(HTMLElement.prototype, 'getClientRects')
    .mockReturnValue([{}] as unknown as DOMRectList)
  await list(chat('Kept', { pinned: true }), chat('First'), chat('Later', { snoozed: TOMORROW }))
  const main = (title: string) => screen.getByText(title).closest('button')!
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key })
  main('Kept').focus()
  press('ArrowDown')
  expect(document.activeElement!.className).toBe('yl-cproj')
  press('ArrowDown')
  expect(document.activeElement).toBe(main('First'))
  press('ArrowDown')
  expect(document.activeElement).toBe(group())
  // The end stays the end.
  press('ArrowDown')
  expect(document.activeElement).toBe(group())
  press('Home')
  expect(document.activeElement).toBe(main('Kept'))
  rects.mockRestore()
})
