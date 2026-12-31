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
const ended = (n: number, files = 0): ChatItem => ({
  id: `turn:t${n}`,
  kind: 'turn',
  state: 'done',
  ms: 1000,
  files: Array.from({ length: files }, (_, at) => ({
    path: `src/file-${at}.ts`,
    added: 1,
    removed: 0,
  })),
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

describe('Find in chat', () => {
  it('finds what a finished turn folded away, and opens it', async () => {
    await history([
      asked('u1', 'Go'),
      said('m0', 'On it.'),
      said('m1', 'First I look at the zebra.'),
      ran('r1', 'pnpm build …', 'pnpm build\nrm -rf okapi'),
      said('m2', 'Done.'),
      ended(1),
    ])
    await draw()
    expect(page.textContent).not.toContain('zebra')
    await find('zebra')
    expect(count()).toBe('1/1')
    expect(isOpen('work:turn:t1')).toBe(true)
    // The words of a command past its first line are in its own fold.
    await find('okapi')
    expect(count()).toBe('1/1')
    expect(isOpen('r1')).toBe(true)
    expect(current()?.toString()).toBe('okapi')
  })

  it('finds what a step failed with, which its closed row does not say', async () => {
    const failed = { ...ran('r1', 'pnpm test'), state: 'failed', output: 'Error: a lost zebra' }
    const passed = { ...ran('r2', 'pnpm build'), output: 'built an okapi' }
    await history([
      asked('u1', 'Go'),
      failed as ChatItem,
      passed as ChatItem,
      said('m1', 'Done.'),
      ended(1),
    ])
    await draw()
    await find('zebra')
    expect(count()).toBe('1/1')
    expect([isOpen('work:turn:t1'), isOpen('r1'), isOpen('r2')]).toEqual([true, true, false])
    // What other steps printed is read once they are opened.
    await find('okapi')
    expect(count()).toBe('None')
  })

  it('opens a fold only when it stands on a match in it', async () => {
    await history([
      asked('u1', 'Look for the zebra'),
      said('m0', 'On it.'),
      said('m1', 'A zebra on the way.'),
      ran('r1', 'ls'),
      said('m2', 'Done.'),
      ended(1),
    ])
    await draw()
    await find('zebra')
    expect(count()).toBe('1/2')
    expect(isOpen('work:turn:t1')).toBe(false)
    await next()
    expect(count()).toBe('2/2')
    expect(isOpen('work:turn:t1')).toBe(true)
  })

  it('keeps its mark when the text it stands on is drawn anew', async () => {
    await history([asked('u1', 'Go'), said('m1', 'one zebra, two zebra'), ended(1)])
    await draw()
    await find('zebra')
    await next()
    expect(count()).toBe('2/2')
    // As a code block's rows change when they get their colours.
    const text = [...page.querySelectorAll('.yl-say p')].at(-1)!.firstChild!
    const colours = document.createElement('span')
    colours.textContent = text.nodeValue
    await act(async () => text.parentNode!.replaceChild(colours, text))
    await wait(0)
    expect(count()).toBe('2/2')
    expect(current()?.collapsed).toBe(false)
    expect(current()?.toString()).toBe('zebra')
    expect(colours.contains(current()!.startContainer)).toBe(true)
  })

  it('stays on its match when earlier turns come in above it', async () => {
    const late = [asked('u2', 'Go on'), said('m2', 'a zebra here'), ended(2)]
    await history(late, { older: true })
    await draw()
    await find('zebra')
    const at = current()?.startContainer
    expect(at?.nodeValue).toBe('a zebra here')
    await history([asked('u1', 'zebra?'), said('m1', 'zebra.'), ended(1), ...late])
    await wait(0)
    expect(count()).toBe('3/3')
    expect(current()?.startContainer).toBe(at)
  })
})

describe('Find while an answer streams', () => {
  it('reads only the turn it streams into again', async () => {
    const turns = [1, 2, 3, 4, 5].flatMap((n) => [
      asked(`u${n}`, 'zebra?'),
      said(`m${n}`, 'zebra.'),
      ended(n),
    ])
    await history([...turns, asked('u9', 'And now?'), said('m9', 'No zebra')])
    await draw()
    await find('zebra')
    expect(count()).toBe('1/11')
    const walks = vi.spyOn(document, 'createTreeWalker')
    await tell({ type: 'chat.events', chat: 'c1', events: [{ add: 'm9', text: ', one zebra' }] })
    await wait(0)
    expect(count()).toBe('1/12')
    const read = walks.mock.calls.map(([box]) => (box as Element).textContent)
    expect(read.length).toBeGreaterThan(0)
    expect(read.every((text) => text?.includes('And now?'))).toBe(true)
    walks.mockRestore()
  })
})

describe('Find in a turn with thousands of steps', () => {
  const frames = async (enough: () => boolean) => {
    for (let n = 0; n < 50 && !enough(); n++) {
      await act(async () => void vi.advanceTimersToNextFrame())
      await wait(0)
    }
  }
  const rows = () => page.querySelectorAll('.yl-tl').length
  const steps = Array.from({ length: 400 }, (_, n) => ran(`r${n}`, `step ${n}`))

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
    })
    // happy-dom keeps an observer's callback by a weak reference: in a page this large it is
    // collected while it is in use, and Find hears of no change any more.
    vi.stubGlobal(
      'WeakRef',
      class {
        constructor(readonly held: object) {}
        deref() {
          return this.held
        }
      },
    )
  })

  it.each([
    ['m1', 'The zebra I meant', '2/3'],
    // There from the start, with rows still to come in above it.
    ['m2', 'Done, zebra.', '3/3'],
  ])('goes to the message a hit of the palette names (%s)', async (item, words, place) => {
    await history([
      asked('u1', 'Go'),
      ran('r-first', 'zebra in the first step'),
      ...steps.slice(0, 100),
      said('m1', 'The zebra I meant'),
      ...steps.slice(100, 200),
      said('m2', 'Done, zebra.'),
      ended(1),
    ])
    await draw()
    await act(async () => askFind('c1', 'zebra', item, 't1'))
    // Frames that take long: more time than it waits for a message that doesn't have the words.
    for (let n = 0; n < 12; n++) {
      await act(async () => void vi.advanceTimersToNextFrame())
      await wait(120)
    }
    expect(current()?.startContainer.nodeValue).toBe(words)
    expect(count()).toBe(place)
  })

  it('goes to the first match of the turn where a hit names a message that is not drawn', async () => {
    await history([
      asked('u1', 'Go'),
      ...steps,
      ran('r-last', 'the only zebra'),
      said('m1', 'Done.'),
      ended(1),
    ])
    await draw()
    await act(async () => askFind('c1', 'zebra', 'gone', 't1'))
    await frames(() => count() === '1/1')
    await wait(400)
    expect(current()?.startContainer.nodeValue).toBe('the only zebra')
  })

  it('reads the rows once as they come in, and lets them go a few at a time', async () => {
    await history([asked('u1', 'Go'), ...steps, said('m1', 'Done.'), ended(1)])
    await draw()
    // The page's own class for text, wherever it keeps what a text says.
    let texts = Object.getPrototypeOf(document.createTextNode('')) as Text
    while (!Object.hasOwn(texts, 'nodeValue')) texts = Object.getPrototypeOf(texts) as Text
    const read = vi.spyOn(texts, 'nodeValue', 'get')
    await act(async () => $('[aria-label="Find in chat"]')!.click())
    const field = $('.yl-find__field') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        field,
        'step 7',
      )
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await frames(() => rows() === steps.length)
    expect(rows()).toBe(steps.length)
    // 7 and 70 to 79.
    await frames(() => count()?.endsWith('/11') === true)
    expect(count()).toMatch(/\/11$/)
    const times = read.mock.contexts.filter((text) => (text as Text).data === 'step 39').length
    read.mockRestore()
    expect(times).toBeGreaterThan(0)
    expect(times).toBeLessThanOrEqual(2)

    await act(async () => $('.yl-find [aria-label="Close"]')!.click())
    expect(rows()).toBeGreaterThan(100)
    // The match it stood on had the work opened: that has its first and last rows still.
    await frames(() => rows() === 40)
    expect(rows()).toBe(40)
  })
})

describe('Find in the files a turn changed', () => {
  it('finds one that is behind Show all, and shows them all once it stands on it', async () => {
    await history([asked('u1', 'Go'), ran('r1', 'rename'), said('m1', 'Done.'), ended(1, 40)])
    await draw()
    expect(page.querySelectorAll('.yl-files__row')).toHaveLength(10)
    await find('file-3')
    // 3 and 30 to 39; the one it stands on is in sight already.
    expect(count()).toBe('1/11')
    expect(isOpen('files:turn:t1')).toBe(false)
    await find('file-30')
    expect(count()).toBe('1/1')
    expect(isOpen('files:turn:t1')).toBe(true)
    expect($('.yl-files .yl-more')).toBeNull()
  })
})

describe('a hit of the palette', () => {
  const turns = [
    asked('u1', 'login'),
    said('m1', 'login one'),
    ended(1),
    asked('u2', 'And?'),
    said('m2', 'login two'),
    ended(2),
  ]

  it('starts at the first match of its turn where its message is not known', async () => {
    await history(turns)
    await draw()
    await act(async () => askFind('c1', 'login', '', 't2'))
    await wait(400)
    expect(count()).toBe('3/3')
    expect(current()?.startContainer.nodeValue).toBe('login two')
  })

  it('starts at the first match of a turn that a restart cut, whichever part a hit is in', async () => {
    await history([
      ...turns,
      asked('u3', 'Go on'),
      said('m3', 'login three'),
      { ...ended(3), state: 'stopped', cut: true } as ChatItem,
      { id: 'went-on-x', kind: 'notice', text: 'Went on after the app restarted' },
      said('m4', 'login four'),
      ended(4),
      asked('u5', 'Thanks'),
      said('m5', 'login five'),
      ended(5),
    ])
    await draw()
    await act(async () => askFind('c1', 'login', '', 't3'))
    await wait(400)
    expect(current()?.startContainer.nodeValue).toBe('login three')
  })

  it('marks the place in a chat that comes up with it, not only in the one on the screen', async () => {
    await history(turns)
    await act(async () => askFind('c1', 'login', '', 't2'))
    await draw()
    await wait(400)
    expect(count()).toBe('3/3')
    expect(current()?.startContainer.nodeValue).toBe('login two')
  })

  it('stays on the match of its message when its turn has one before it', async () => {
    await history([
      asked('u1', 'Go'),
      said('m1', 'A zebra on the way.'),
      ran('r1', 'ls'),
      said('m2', 'The zebra I meant.'),
      ended(1),
    ])
    await draw()
    await act(async () => askFind('c1', 'zebra', 'm2', 't1'))
    await wait(400)
    expect(current()?.startContainer.nodeValue).toBe('The zebra I meant.')
    expect(count()).toBe('2/2')
  })

  it('waits for the turn when it is one of the earlier ones', async () => {
    const late = [asked('u3', 'login'), ended(3)]
    await history(late, { older: true })
    await draw()
    await act(async () => askFind('c1', 'login', '', 't2'))
    await wait(400)
    await history([...turns, ...late])
    await wait(400)
    expect(count()).toBe('3/4')
    expect(current()?.startContainer.nodeValue).toBe('login two')
  })
})

describe('a waiting message that is taken out', () => {
  const setup = {} as ChatSetup
  const rows = [
    asked('u1', 'Go'),
    ran('r1', 'pnpm test …', 'pnpm test\npnpm lint'),
    said('m1', 'Done.'),
    ended(1, 40),
  ]

  it('leaves what is open open, and the view where it is', async () => {
    await history([...rows, asked('q1', 'later', true)])
    await draw()
    await act(async () => $('.yl-work__head')!.click())
    const step = $('[data-fold="r1"]')!.closest('.yl-tl')!
    await act(async () => step.querySelector<HTMLElement>('.yl-tl__row')!.click())
    await act(async () => $('.yl-files .yl-more')!.click())
    const files = () => page.querySelectorAll('.yl-files__row').length
    expect([isOpen('work:turn:t1'), isOpen('r1'), files()]).toEqual([true, true, 40])
    follower.toEnd.mockClear()
    await history(rows)
    expect([isOpen('work:turn:t1'), isOpen('r1')]).toEqual([true, true])
    expect(files()).toBe(40)
    expect($('.yl-files .yl-more')).toBeNull()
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
