// @vitest-environment happy-dom
// What opens rows and moves the view: Find in chat, a hit of the palette, a waiting message.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem, ChatSetup } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const follower = vi.hoisted(() => ({ toEnd: vi.fn(), hold: vi.fn(), stop: vi.fn() }))

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: () => {},
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../Composer', () => ({ Composer: () => null }))
vi.mock('../Tip', () => ({ Tip: () => null }))
// The number that changes is on the page twice, the old one leaving.
vi.mock('../pages/SwapText', () => ({ SwapText: ({ text }: { text: string }) => text }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))
vi.mock('./follow', async (original) => ({
  ...(await original<typeof import('./follow')>()),
  followEnd: () => follower,
}))

const { ChatView } = await import('./ChatView')
const { askFind, sendMessage } = await import('./store')

const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))
const history = (items: ChatItem[], info: Record<string, unknown> = {}) =>
  tell({ type: 'chat.history', chat: 'c1', items, info: { setup: {}, tasks: [], ...info } })

const said = (id: string, text: string): ChatItem => ({ id, kind: 'text', text })
const asked = (id: string, text: string, queued = false): ChatItem => ({
  id,
  kind: 'user',
  at: 0,
  parts: [{ text }],
  ...(queued ? { queued } : {}),
})
const ran = (id: string, detail: string, full?: string): ChatItem => ({
  id,
  kind: 'tool',
  tool: 'run',
  name: 'command',
  title: 'Run',
  detail,
  state: 'done',
  ...(full ? { full } : {}),
})
const ended = (n: number): ChatItem => ({
  id: `turn:t${n}`,
  kind: 'turn',
  state: 'done',
  ms: 1000,
  files: [],
})

let root: Root | null = null
let page: HTMLDivElement
let marks: Map<string, { ranges: Range[] }>

const $ = (selector: string) => page.querySelector<HTMLElement>(selector)
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const count = () => $('.yl-find__count')?.textContent
const isOpen = (fold: string) =>
  $(`[data-fold="${CSS.escape(fold)}"]`)?.dataset['open'] !== undefined
/** The match Find stands on, as it is marked on the page. */
const current = () => marks.get('yl-find-now')?.ranges[0]
async function find(words: string) {
  if (!$('.yl-find__field')) await act(async () => $('[aria-label="Find in chat"]')!.click())
  const field = $('.yl-find__field') as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, words)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await wait(400)
}
const next = () => act(async () => $('[aria-label="Next match"]')!.click())

beforeEach(async () => {
  Element.prototype.animate ??= (() => ({
    cancel() {},
    finish() {},
    onfinish: null,
  })) as unknown as Element['animate']
  marks = new Map()
  vi.stubGlobal(
    'Highlight',
    class {
      ranges: Range[]
      constructor(...ranges: Range[]) {
        this.ranges = ranges
      }
    },
  )
  vi.stubGlobal('CSS', { escape: CSS.escape, highlights: marks })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await tell({
    type: 'chat.list',
    chats: [
      {
        id: 'c1',
        title: 'A chat',
        cwd: '',
        agent: 'codex',
        created: 0,
        updated: 0,
        state: 'idle',
        unread: false,
      },
    ],
  })
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  page.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const draw = () =>
  act(() =>
    root!.render(
      <ChatView
        id="c1"
        onInfo={() => {}}
        onChanges={() => {}}
        onNew={() => {}}
        onFork={() => {}}
      />,
    ),
  )

describe('a waiting message that is taken out', () => {
  const setup = {} as ChatSetup
  const rows = [
    asked('u1', 'Go'),
    ran('r1', 'pnpm test …', 'pnpm test\npnpm lint'),
    said('m1', 'Done.'),
    ended(1),
  ]

  it('leaves what is open open, and the view where it is', async () => {
    await history([...rows, asked('q1', 'later', true)])
    await draw()
    await act(async () => $('.yl-work__head')!.click())
    const step = $('[data-fold="r1"]')!.closest('.yl-tl')!
    await act(async () => step.querySelector<HTMLElement>('.yl-tl__row')!.click())
    expect([isOpen('work:turn:t1'), isOpen('r1')]).toEqual([true, true])
    follower.toEnd.mockClear()
    await history(rows)
    expect([isOpen('work:turn:t1'), isOpen('r1')]).toEqual([true, true])
    expect(follower.toEnd).not.toHaveBeenCalledWith(true)
  })

  it('and only a message sent here brings the view to the end', async () => {
    await history(rows)
    await draw()
    follower.toEnd.mockClear()
    await history([...rows, asked('u9', 'from another window')])
    expect(follower.toEnd).not.toHaveBeenCalledWith(true)
    await act(async () => void sendMessage('c1', [{ text: 'mine' }], setup))
    await history([...rows, asked('u9', 'from another window'), asked('u10', 'mine')])
    expect(follower.toEnd).toHaveBeenCalledWith(true)
  })
})
