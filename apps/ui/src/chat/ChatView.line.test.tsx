// @vitest-environment happy-dom
// The working line of a turn under way: where it stands and what it says.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatInfo, ChatItem } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as unknown[])
/** The chat box's commands, as the chat hands them to it. */
const box = vi.hoisted(() => ({ command: undefined as ((name: string) => unknown) | undefined }))
const forked = vi.hoisted(() => [] as unknown[])

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: { type: string }) => {
      if (message.type === 'chat.stop') sent.push(message)
      if (message.type === 'chat.fork') forked.push(message)
    },
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
vi.mock('../Composer', () => ({
  Composer: (props: { onCommand: (name: string) => unknown }) => {
    box.command = props.onCommand
    return null
  },
}))
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))
/** Whether the reader has scrolled up from the end into what is asked about (follow.ts). */
const view = vi.hoisted(() => ({ reading: false }))
vi.mock('./follow', async (original) => ({
  ...(await original<typeof import('./follow')>()),
  readFrom: () => view.reading,
}))

const { ChatView } = await import('./ChatView')
const { ChatMirror } = await import('../engine/chat/mirror')

const tell = (message: unknown) => act(() => heard.forEach((listener) => listener(message)))
const state = (now: string, over: object = {}) =>
  tell({
    type: 'chat.list',
    chats: [
      {
        id: 'c1',
        title: 'A chat',
        cwd: '',
        agent: 'codex',
        created: 0,
        updated: 0,
        state: now,
        unread: false,
        ...over,
      },
    ],
  })
const history = (items: ChatItem[], info: Partial<ChatInfo> = {}) =>
  tell({ type: 'chat.history', chat: 'c1', items, info: { setup: {}, tasks: [], ...info } })
const event = (...events: unknown[]) => tell({ type: 'chat.events', chat: 'c1', events })

const asked = (id: string, text: string): ChatItem => ({
  id,
  kind: 'user',
  at: 0,
  parts: [{ text }],
})
const said = (id: string, text: string, live = false): ChatItem => ({
  id,
  kind: 'text',
  text,
  ...(live ? { live } : {}),
})
const step = (id: string, over: Partial<Extract<ChatItem, { kind: 'tool' }>> = {}): ChatItem => ({
  id,
  kind: 'tool',
  tool: 'read',
  name: 'Read',
  title: 'Read',
  detail: `${id}.ts`,
  state: 'done',
  ...over,
})
const ended = (
  id = 'turn:t1',
  over: Partial<Extract<ChatItem, { kind: 'turn' }>> = {},
): ChatItem => ({
  id,
  kind: 'turn',
  state: 'done',
  ms: 5000,
  files: [],
  ...over,
})

let root: Root | null = null
let page: HTMLDivElement
beforeEach(async () => {
  Element.prototype.animate ??= (() => ({
    cancel() {},
    finish() {},
    onfinish: null,
  })) as unknown as Element['animate']
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  await state('running')
})
afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  page.remove()
  view.reading = false
  sent.length = 0
  forked.length = 0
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
/** The newest turn's rows, in order: an item's id, or what the row is. */
const rows = () => {
  const turn = [...page.querySelectorAll('[data-turn]')].at(-1)!
  return [...turn.children].map((el) =>
    el.classList.contains('yl-thread__now')
      ? 'line'
      : el.classList.contains('yl-work')
        ? 'work'
        : el.classList.contains('yl-steps')
          ? 'steps'
          : (el.getAttribute('data-item') ?? 'turn'),
  )
}

describe('where the working line stands', () => {
  it('is under your message, over all the agent says and does, and gives its place to the turn’s own', async () => {
    await history([asked('u1', 'Fix it')])
    await draw()
    expect(rows()).toEqual(['u1', 'line'])
    await event({ item: said('x1', 'On it', true) })
    expect(rows()).toEqual(['u1', 'line', 'x1'])
    const reply = page.querySelector('[data-item="x1"]')
    await event({ item: said('x1', 'On it.') }, { item: step('t1', { state: 'running' }) })
    expect(rows()).toEqual(['u1', 'line', 'x1', 'steps'])
    // The reply is the same row still: nothing of it is drawn anew.
    expect(page.querySelector('[data-item="x1"]')).toBe(reply)
    // "Worked for" takes the line's place when the turn ends, with the first words in it.
    await event({ item: said('x2', 'Fixed.') }, { item: ended() })
    await state('idle')
    expect(rows()).toEqual(['u1', 'work', 'x2', 'turn'])
  })

  it('is its words and one clock: how many steps were taken is not its business', async () => {
    await history([
      asked('u0', 'Start helpers'),
      said('x0', 'They are on it'),
      ended('turn:t0'),
      step('ask:a1'),
      step('ask:a2'),
      asked('u1', 'Fix it'),
    ])
    await draw()
    await event({ item: step('t1', { state: 'running' }) })
    expect(page.querySelector('.yl-now')?.textContent).not.toMatch(/step/)
    expect(rows()).toEqual(['steps', 'u1', 'line', 'steps'])
  })

  it('holds the words of a step for a moment, so quick steps do not flicker', async () => {
    vi.useFakeTimers()
    try {
      const doing = () => page.querySelector('.yl-now__doing')?.textContent
      const now = (words: string) => event({ info: { doing: words } })
      const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))
      await history([asked('u1', 'Fix it'), step('t1')])
      await draw()
      expect(doing()).toContain('Thinking')
      await now('Reading a.ts')
      expect(doing()).toBe('Reading a.ts')
      await pass(300)
      // Between two steps nothing runs for a moment.
      await now('')
      await now('Reading b.ts')
      expect(doing()).toBe('Reading a.ts')
      await now('Reading c.ts')
      await pass(700)
      expect(doing()).toBe('Reading c.ts')
      await now('')
      await pass(700)
      expect(doing()).toBe('Reading c.ts')
      await pass(300)
      expect(doing()).toContain('Thinking')
    } finally {
      vi.useRealTimers()
    }
  })

  it('folds what is older than the newest stretch into one line that opens', async () => {
    vi.useFakeTimers()
    try {
      const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
      const inSight = () =>
        [...page.querySelectorAll('.yl-say')]
          .filter((el) => !el.closest('.yl-acc:not([data-open])'))
          .map((el) => el.getAttribute('data-item'))
      const did = () => page.querySelector<HTMLElement>('.yl-now__did')
      const head = () => page.querySelector<HTMLElement>('.yl-work__head')
      await history([asked('u1', 'Fix it'), said('x1', 'The rows.'), step('t1')])
      await draw()
      // Nothing has folded: no steps, and the line is no button.
      expect(page.querySelector('.yl-now')!.querySelector('button')).toBeNull()
      await event({ item: said('x2', 'The headers.') }, { item: step('t2') })
      await event({ item: said('x3', 'The foot', true) })
      // Folds up in front of the reader: still there for a moment, then gone.
      await pass(20)
      expect(did()?.textContent).toBe('· 2 steps')
      expect(head()).toBeNull()
      expect(inSight()).toEqual(['x1', 'x2', 'x3'])
      await pass(500)
      expect(inSight()).toEqual(['x3'])
      expect(rows()).toEqual(['u1', 'line', 'work', 'x3'])
      expect(did()!.getAttribute('aria-expanded')).toBe('false')
      await act(() => did()!.click())
      expect(did()!.getAttribute('aria-expanded')).toBe('true')
      expect(inSight()).toEqual(['x1', 'x2', 'x3'])
      await act(() => did()!.click())
      expect(inSight()).toEqual(['x3'])
      // It ends well: "Worked for" opens to all of it.
      await event({ item: said('x3', 'The footer.') }, { item: ended() })
      await state('idle')
      await pass(1000)
      expect(rows()).toEqual(['u1', 'work', 'x3', 'turn'])
      expect(inSight()).toEqual(['x3'])
      await act(() => head()!.click())
      expect(inSight()).toEqual(['x1', 'x2', 'x3'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('has the steps, and opens to them, while it waits for you and before it goes on', async () => {
    const line = () => page.querySelector('.yl-now')!.textContent
    const did = () => page.querySelector<HTMLElement>('.yl-now__did')!
    const work = [asked('u1', 'Fix it'), said('x1', 'The rows.'), step('t1'), said('x2', 'On.')]
    await state('waiting')
    await history(work)
    await draw()
    expect(line()).toBe('Waiting for you· 1 step')
    await act(() => did().click())
    expect(did().getAttribute('aria-expanded')).toBe('true')
    expect(page.querySelector('.yl-work__body [data-item="x1"]')).not.toBeNull()
    await state('idle', { goesOnSoon: true })
    await history([...work, ended('turn:t0', { state: 'stopped', ms: 440_000, cut: true })])
    expect(line()).toBe('Going on in a moment7m 20s· 1 step')
    expect(did().getAttribute('aria-expanded')).toBe('true')
  })

  it('keeps what you opened under it open as the turn ends and as the agent goes on by itself', async () => {
    const opens = () =>
      page.querySelector('.yl-now__did, .yl-work__head')?.getAttribute('aria-expanded')
    const inSight = () =>
      [...page.querySelectorAll('.yl-say')]
        .filter((el) => !el.closest('.yl-acc:not([data-open])'))
        .map((el) => el.getAttribute('data-item'))
    vi.useFakeTimers()
    try {
      const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
      await history([asked('u1', 'Fix it'), said('x1', 'The rows.'), step('t1'), said('x2', 'On.')])
      await draw()
      await act(() => page.querySelector<HTMLElement>('.yl-now__did')!.click())
      await event({ item: step('t2') }, { item: said('x3', 'The footer.') }, { item: ended() })
      await state('idle')
      // At once and for good: it says so, too, and a press shuts it.
      expect(opens()).toBe('true')
      await pass(5000)
      expect(page.querySelector('.yl-work__head')!.textContent).toMatch(/^Worked for/)
      expect(opens()).toBe('true')
      expect(inSight()).toEqual(['x1', 'x2', 'x3'])
      // The agent goes on by itself (a command of its ended): still one line, as it was.
      await state('running')
      await event({ item: said('x4', 'It is done.') }, { item: step('t4') })
      await event({ item: said('x5', 'And now') })
      await pass(1000)
      expect(page.querySelectorAll('.yl-now__did, .yl-work__head')).toHaveLength(1)
      expect(opens()).toBe('true')
      await act(() => page.querySelector<HTMLElement>('.yl-now__did')!.click())
      await event({ item: ended('e2') })
      await state('idle')
      await pass(1000)
      expect(opens()).toBe('false')
      expect(inSight()).not.toContain('x1')
    } finally {
      vi.useRealTimers()
    }
  })

  describe('in a turn that goes on by itself after a restart', () => {
    const went: ChatItem = { id: 'n1', kind: 'notice', text: 'Went on after the app restarted' }
    const before = [
      asked('u0', 'Fix it'),
      step('t0'),
      { ...ended('turn:t0'), cut: true, ms: 440_000 } as ChatItem,
    ]
    const parts = (count: number) =>
      Array.from({ length: count }, (_, n) => [said(`w${n}`, `Part ${n}.`), step(`s${n}`)]).flat()
    const line = () => page.querySelector('.yl-now')?.textContent

    it('is still under your message: nothing says that the turn was cut or went on', async () => {
      await history([...before, went, step('s')], { since: Date.now() - 10_000 })
      await draw()
      expect(rows()).toEqual(['u0', 'line', 'steps'])
      // One clock for all of it, without the time the app was closed.
      expect(line()).toMatch(/7m 30s$/)
      await event(...parts(4).map((item) => ({ item })))
      await act(async () => void (await new Promise((done) => setTimeout(done, 500))))
      expect(rows()).toEqual(['u0', 'line', 'work', 'w3', 'steps'])
      expect(page.querySelector('.yl-now__did')?.textContent).toBe('· 5 steps')
      await event({ item: said('w', 'Done.') }, { item: { ...ended('turn:t1'), ms: 60_000 } })
      await state('idle')
      expect(rows()).toEqual(['u0', 'work', 'w', 'turn'])
      expect(page.querySelector('.yl-work__head')?.textContent).toMatch(/^Worked for 8m 20s/)
      expect(page.textContent).not.toMatch(/restarted|closed|Cut off/i)
    })

    it('has it folded at once in a chat that is opened, hundreds of parts long', async () => {
      await history([...before, went, ...parts(300)])
      await draw()
      expect(rows()).toEqual(['u0', 'line', 'work', 'w299', 'steps'])
      expect(page.querySelector('.yl-now__did')!.textContent).toBe('· 300 steps')
      // Nothing of it stands there first to fold up in front of the reader.
      expect(page.querySelector('.yl-work__stood')).toBeNull()
    })

    it('stands there before it goes on, with the time it had worked, and no card', async () => {
      await state('idle', { goesOnSoon: true })
      await history(before)
      await draw()
      expect(rows()).toEqual(['u0', 'line', 'steps'])
      expect(line()).toBe('Going on in a moment7m 20s')
      expect(page.textContent).not.toMatch(/closed before|Continue/)
      // It could not go on after all: then there is the card, with Continue.
      await state('idle')
      expect(page.textContent).toContain('closed before this turn finished')
    })

    it('is over the first row where no line says why it began, and stays there', async () => {
      await history([
        asked('u0', 'Fix it'),
        step('t0'),
        ended('turn:t0', { state: 'stopped' }),
        said('w', 'On it.', true),
      ])
      await draw()
      expect(rows()).toEqual(['line', 'w'])
      const words = page.querySelector('[data-item="w"]')
      await event({ item: said('w', 'Done.') }, { item: ended('turn:t1') })
      await state('idle')
      expect(rows()).toEqual(['work', 'w', 'turn'])
      expect(page.querySelector('[data-item="w"]')).toBe(words)
    })
  })

  describe('in a turn that goes on by itself after its answer', () => {
    const all = () => [...page.querySelectorAll('.yl-thread__col [data-turn]')]
    const first = [asked('u0', 'Fix it'), step('t0'), said('a', 'I started the tests.')]

    it('is under your message again, and the answer stands until there is a new one', async () => {
      await history([...first, ended('turn:t0')])
      await draw()
      await state('idle')
      expect(rows()).toEqual(['u0', 'work', 'a', 'turn'])
      const words = page.querySelector('[data-item="a"]')
      await state('running')
      // Nothing came of it yet: the answer and its line stay as they are.
      expect(rows()).toEqual(['u0', 'work', 'a', 'turn'])
      await event({ item: step('t1') })
      expect(all()).toHaveLength(1)
      expect(rows()).toEqual(['u0', 'line', 'steps', 'a', 'steps'])
      expect(page.querySelector('[data-item="a"]')).toBe(words)
      await event({ item: said('b', 'All tests pass.') }, { item: ended('turn:t1') })
      await state('idle')
      expect(all()).toHaveLength(1)
      expect(rows()).toEqual(['u0', 'work', 'b', 'turn'])
      expect(page.querySelectorAll('.yl-work__head')).toHaveLength(1)
      expect(page.querySelector('.yl-work__head')?.textContent).toMatch(/^Worked for 10s/)
    })

    it('stays open where you opened its work, as the agent goes on', async () => {
      const more = [said('a0', 'It is the date.'), step('t00')]
      await history([...first.slice(0, 2), ...more, ...first.slice(2), ended('turn:t0')])
      await draw()
      await state('idle')
      const open = () => [...page.querySelectorAll('.yl-work[data-open]')]
      await act(async () => page.querySelector<HTMLElement>('.yl-work__head')!.click())
      expect(open()).toHaveLength(1)
      await state('running')
      await event({ item: step('t1') }, { item: said('b', 'Looking.') }, { item: step('t2') })
      await act(async () => void (await new Promise((done) => setTimeout(done, 100))))
      expect(rows()).toContain('line')
      expect(open()).toHaveLength(1)
      await event({ item: said('c', 'All tests pass.') }, { item: ended('turn:t1') })
      await state('idle')
      expect(open()).toHaveLength(1)
    })

    it('is forked with its newest answer, also while it goes on', async () => {
      const before = [asked('u', 'Hi'), said('x', 'Hello.'), ended('turn:t', { point: 'p0' })]
      await history([...before, ...first, ended('turn:t0', { point: 'p1' }), step('t1')])
      await draw()
      act(() => void box.command?.('fork'))
      expect(forked).toMatchObject([{ after: 'turn:t0' }])
    })

    it('is forked with its newest answer, too, where a restart cut off what came after it', async () => {
      const before = [asked('u', 'Hi'), said('x', 'Hello.'), ended('turn:t', { point: 'p0' })]
      await history([
        ...before,
        ...first,
        ended('turn:t0', { point: 'p1' }),
        step('t1'),
        ended('turn:t1', { state: 'stopped', cut: true }),
        step('t2'),
      ])
      await draw()
      act(() => void box.command?.('fork'))
      expect(forked).toMatchObject([{ after: 'turn:t0' }])
    })

    describe('drawn as it happens', () => {
      const line = () => page.querySelector<HTMLElement>('.yl-now__did, .yl-work__head')!
      const inSight = () =>
        [...page.querySelectorAll('.yl-say')]
          .filter((el) => !el.closest('.yl-acc:not([data-open])'))
          .map((el) => el.getAttribute('data-item'))
      const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
      const work = [
        asked('u1', 'Fix it'),
        said('x0', 'The rows.'),
        step('t0'),
        said('x1', 'The footer.'),
        step('t1'),
        said('x2', 'Fixed.'),
      ]
      const woken: ChatItem = { id: 'subagents-done-1', kind: 'notice', text: 'A subagent is done' }
      beforeEach(() => void vi.useFakeTimers())
      afterEach(() => void vi.useRealTimers())

      it('stays open as a subagent that is done wakes the agent', async () => {
        await history(work)
        await draw()
        await event({ item: ended() })
        await state('idle')
        await pass(5000)
        await act(() => line().click())
        expect(inSight()).toEqual(['x0', 'x1', 'x2'])
        await state('running')
        await event({ item: woken })
        await pass(1000)
        await event({ item: step('t9') })
        await pass(5000)
        expect(line().getAttribute('aria-expanded')).toBe('true')
        expect(inSight()).toEqual(['x0', 'x1', 'x2'])
      })

      it.each([
        ['ended well', {}],
        ['ended at a limit', { state: 'failed', limit: {} }],
        ['was cut', { state: 'stopped', cut: true }],
      ])('stays open as your next message begins after one that %s', async (_, how) => {
        await history(work)
        await draw()
        await act(() => line().click())
        expect(inSight()).toEqual(['x0', 'x1', 'x2'])
        const next = { item: asked('u2', 'And the header') }
        if (Object.keys(how).length > 0) {
          await event({ item: ended('turn:t1', how as object) })
          await state('idle')
          await pass(5000)
          await event(next)
        } else await event({ item: ended() }, next)
        await state('running')
        await pass(5000)
        expect(page.querySelector('.yl-work__head')!.getAttribute('aria-expanded')).toBe('true')
        expect(inSight()).toEqual(['x0', 'x1', 'x2'])
      })

      it.each([
        ['after some words', work],
        ['after one short answer', [asked('u1', 'Fix it'), step('t0'), said('x2', 'Fixed.')]],
      ])('leaves folded what had folded, %s', async (_, items) => {
        await history(items.slice(0, 2))
        await draw()
        for (const item of items.slice(2)) await event({ item })
        await event({ item: ended() })
        await state('idle')
        await pass(5000)
        expect(inSight()).toEqual(['x2'])
        const steps = () => page.querySelectorAll('.yl-work__stood .yl-steps').length
        await state('running')
        await event({ item: step('t9') })
        for (let at = 0; at < 30; at++) {
          expect([inSight(), steps()]).toEqual([['x2'], 0])
          await pass(16)
        }
        await event({ item: said('x3', 'It runs.') })
        for (let at = 0; at < 30; at++) {
          // Only what leaves now folds: its newest step.
          expect(inSight()).toEqual(['x2', 'x3'])
          expect(steps()).toBeLessThanOrEqual(1)
          await pass(16)
        }
        await pass(2000)
        expect(steps()).toBe(0)
      })
    })
  })

  describe('while you read further up as the turn ends', () => {
    const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
    const inSight = () =>
      [...page.querySelectorAll('.yl-say')]
        .filter((el) => !el.closest('.yl-acc:not([data-open])'))
        .map((el) => el.getAttribute('data-item'))
    const heads = () => [...page.querySelectorAll<HTMLElement>('.yl-work__head')]
    /** A turn of `count` stretches so far, each a text and a step. */
    const stretches = (from: number, count: number) =>
      Array.from({ length: count }, (_, n) => [
        said(`x${from + n}`, `Part ${from + n}.`),
        step(`t${from + n}`),
      ]).flat()
    // A turn's work folds up once: each case ends a turn of its own.
    let turns = 0
    const ends = async (last: string) => {
      await event({ item: said(last, 'Done.') }, { item: ended(`turn:read${++turns}`) })
      await state('idle')
    }
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => void vi.useRealTimers())

    it('leaves the last words of a turn you stop where they are, with nothing put over them', async () => {
      await history([asked('u1', 'Fix it'), ...stretches(0, 3)])
      await draw()
      await pass(1000)
      expect(rows()).toEqual(['u1', 'line', 'work', 'x2', 'steps'])
      await event({ item: ended(`turn:read${++turns}`, { state: 'stopped' }) })
      await state('idle')
      expect(rows()).toEqual(['u1', 'work', 'x2', 'turn'])
      expect(page.querySelector('.yl-work')!.hasAttribute('data-open')).toBe(false)
      expect(page.querySelector('.yl-work__stood')).toBeNull()
    })

    it('keeps every row you had, until the view is back at the end', async () => {
      await history([asked('u1', 'Fix it'), ...stretches(0, 1)])
      await draw()
      view.reading = true
      await event(...stretches(1, 4).map((item) => ({ item })))
      await pass(2000)
      const had = ['x0', 'x1', 'x2', 'x3', 'x4']
      expect(inSight()).toEqual(had)
      await ends('x5')
      expect(inSight()).toEqual([...had, 'x5'])
      await pass(2000)
      expect(inSight()).toEqual([...had, 'x5'])
      // The next turn begins (from the phone, say) and you still read here.
      await state('running')
      await event({ item: asked('u2', 'And the rest') }, { item: said('y0', 'On it.') })
      await pass(2000)
      expect(inSight()).toEqual([...had, 'x5', 'y0'])
      view.reading = false
      await pass(2000)
      expect(inSight()).toEqual(['x5', 'y0'])
    })

    it('leaves away what had folded by then', async () => {
      await history([asked('u1', 'Fix it'), ...stretches(0, 4)])
      await draw()
      await pass(500)
      expect(inSight()).toEqual(['x3'])
      view.reading = true
      await event(...stretches(4, 2).map((item) => ({ item })))
      await pass(2000)
      expect(inSight()).toEqual(['x3', 'x4', 'x5'])
      await ends('x6')
      await pass(2000)
      expect(inSight()).toEqual(['x3', 'x4', 'x5', 'x6'])
      view.reading = false
      await pass(2000)
      expect(inSight()).toEqual(['x6'])
    })

    it('keeps the earlier work you had opened', async () => {
      await history([asked('u1', 'Fix it'), ...stretches(0, 4)])
      await draw()
      await pass(500)
      const did = page.querySelector<HTMLElement>('.yl-now__did')!
      expect(did.textContent).toBe('· 3 steps')
      await act(() => did.click())
      const had = ['x0', 'x1', 'x2', 'x3']
      expect(inSight()).toEqual(had)
      view.reading = true
      await ends('x4')
      expect(heads()[0]!.textContent).toBe('Worked for 5s · 4 steps')
      expect(inSight()).toEqual([...had, 'x4'])
      await pass(2000)
      expect(inSight()).toEqual([...had, 'x4'])
      // You opened it: it is there until you shut it, back at the end as well.
      view.reading = false
      await pass(2000)
      expect(heads()[0]!.getAttribute('aria-expanded')).toBe('true')
      expect(inSight()).toEqual([...had, 'x4'])
      await act(() => heads()[0]!.click())
      expect(inSight()).toEqual(['x4'])
    })
  })

  it('is a compaction’s own line while one runs, and that line says how it went', async () => {
    const text = () => page.querySelector('.yl-compact')?.textContent
    await history(
      [asked('u1', 'Go'), said('x1', 'Done'), ended('turn:t1'), asked('c', '/compact')],
      {
        since: Date.now() - 12_000,
      },
    )
    await draw()
    const line = page.querySelector('.yl-compact')
    expect(text()).toBe('Compacting context12s')
    expect(page.querySelector('.yl-thread__now')).toBeNull()
    expect(page.textContent).not.toContain('/compact')
    // Between the end of it and the end of its turn nothing else is said.
    const notice = 'Compacted the conversation: 168k tokens are now 21k'
    await event({ item: { id: 'n', kind: 'notice', text: notice } })
    expect(text()).toBe('Compacting context12s')
    await event({ item: said('x2', 'Compacted') }, { item: { ...ended('turn:t2'), ms: 44_000 } })
    await state('idle')
    expect(page.querySelector('.yl-compact')).toBe(line)
    expect(text()).toBe('Context compacted in 44s · 168k tokens are now 21k')
    expect(line!.parentElement!.querySelector('.yl-turn, .yl-msg, .yl-work, button')).toBeNull()
    // Your next message has its own line under it, and the compaction stays over it.
    await event({ item: asked('u2', 'On') })
    await state('running')
    expect(rows()).toEqual(['c', 'u2', 'line'])
  })

  it('never calls an agent out for its silence: a model can think for as long as it needs', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    try {
      const line = () => page.querySelector('.yl-now')!.textContent
      await history([asked('u1', 'Check it'), step('t1')], { doing: '', since: 1_000_000 })
      await draw()
      await act(async () => void vi.advanceTimersByTime(600_000))
      expect(line()).toBe('ThinkingThinking10m 0s')
      // Nor a command that has no time limit of its own.
      await event(
        {
          item: step('t2', {
            tool: 'run',
            title: 'Run',
            detail: 'npm test',
            state: 'running',
            at: Date.now(),
          }),
        },
        { info: { doing: 'Running npm test' } },
      )
      expect(line()).toBe('Running npm test10m 0s')
      // Once it has its own row, with its own time, the line names all of the turn again.
      await act(async () => void vi.advanceTimersByTime(599_000))
      await act(async () => void vi.advanceTimersByTime(1000))
      expect(line()).toBe('WorkingWorking20m 0s')
      const own = [...page.querySelectorAll('.yl-acc[data-open] > .yl-acc__inner > .yl-tl')].at(-1)
      expect(own?.textContent).toBe('Runnpm test10m 0s')
    } finally {
      vi.useRealTimers()
    }
  })

  it('says that there is no internet instead of Thinking, and goes on once it is back', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    const net = (on: boolean) =>
      act(() => {
        online.mockReturnValue(on)
        window.dispatchEvent(new Event(on ? 'online' : 'offline'))
      })
    const setup = (agent: string) => ({ setup: { agent, model: '', effort: '', mode: 'ask' } })
    const doing = () => page.querySelector('.yl-now__doing')!.textContent
    try {
      await history([asked('u1', 'Check it')], setup('codex') as Partial<ChatInfo>)
      await draw()
      await net(false)
      expect(doing()).toContain('No internet connection')
      // What runs on this computer goes on.
      await event({ info: { doing: 'Running npm test' } })
      await act(async () => void (await new Promise((done) => setTimeout(done, 30))))
      expect(doing()).toBe('Running npm test')
      await event({ info: { doing: '' } })
      await act(async () => void (await new Promise((done) => setTimeout(done, 1000))))
      expect(doing()).toContain('No internet connection')
      await net(true)
      expect(doing()).not.toContain('No internet connection')
      // Its model answers all the same: it is on this computer, or the computer is wrong.
      await net(false)
      expect(doing()).toContain('No internet connection')
      await event({ item: said('x1', 'All of it', true) })
      expect(doing()).toContain('Writing')
      await event({ item: said('x1', 'All of it.') })
      expect(doing()).toContain('Thinking')
      await net(true)
      // The model of an API connection may be on this very computer.
      await history([asked('u1', 'Check it')], setup('api:local') as Partial<ChatInfo>)
      await net(false)
      expect(doing()).not.toContain('No internet connection')
    } finally {
      await net(true)
      online.mockRestore()
    }
  })

  it('says when a command is past its time limit and prints nothing either, with the way out', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    try {
      const late = () => page.querySelector('.yl-now__late')?.textContent
      const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))
      const run = (output: string) => ({
        item: step('t1', { tool: 'run', state: 'running', at: 1_000_000, output }),
      })
      await history([asked('u1', 'Check it'), run('one').item], {
        doing: 'Running npm test',
        overdue: 1_090_000,
      })
      await draw()
      await wait(80_000)
      // It has printed nothing for longer than a minute, but it still has time.
      expect(late()).toBeUndefined()
      await event(run('one two'))
      await wait(50_000)
      expect(late()).toBeUndefined()
      await wait(11_000)
      expect(late()).toBe('Past its time limitStop')
      await act(() => page.querySelector<HTMLElement>('.yl-now__late button')!.click())
      expect(sent).toEqual([{ type: 'chat.stop', chat: 'c1' }])
      await event(run('one two three'))
      expect(late()).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits quietly for a time limit weeks away', async () => {
    const waits = vi.spyOn(window, 'setTimeout')
    try {
      await history([asked('u1', 'Check it'), step('t1', { tool: 'run', state: 'running' })], {
        doing: 'Running npm test',
        overdue: Date.now() + 2 ** 31 + 60_000,
      })
      await draw()
      const longest = Math.max(...waits.mock.calls.map(([, ms]) => ms ?? 0))
      // A longer one goes off at once.
      expect(longest).toBe(2 ** 31 - 1)
    } finally {
      waits.mockRestore()
    }
  })

  it('ends its words in an ellipsis when that note leaves less room for them', async () => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    // happy-dom lays nothing out: beside the note only two words stay on the line that is shown.
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        const words = this.closest('.yl-now__words')
        if (!words?.closest('.yl-now')?.querySelector('.yl-now__late')) return 0
        return [...words.children].indexOf(this) >= 2 ? 18 : 0
      },
    })
    try {
      const words = () => page.querySelector('.yl-now__words')!
      const run = step('t1', { tool: 'run', state: 'running', at: 1_000_000, output: 'one' })
      await history([asked('u1', 'Check it'), run], {
        doing: 'Running npm test --all',
        overdue: 1_010_000,
      })
      await draw()
      expect(words().textContent).toBe('Running npm test --all')
      await act(async () => void vi.advanceTimersByTime(90_000))
      await act(async () => {})
      expect(page.querySelector('.yl-now__late')).not.toBeNull()
      expect(words().textContent).toBe('Running npm')
      expect(words().lastElementChild!.hasAttribute('data-cut')).toBe(true)
    } finally {
      vi.useRealTimers()
      if (was) Object.defineProperty(HTMLElement.prototype, 'offsetTop', was)
    }
  })

  // What a row shows of these stays as long as it was, or the same.
  it.each([
    ['rewrites its line', '', (n: number) => `\rDownloading ${1000 + n} of 9999`],
    ['writes the same again', '', () => '\rStill waiting'],
    ['adds lines as wide as the last', 'ok 1000 passed\n'.repeat(4000), () => 'ok 1000 passed\n'],
  ])('leaves a command alone that %s', async (_, printed, more) => {
    vi.useFakeTimers({ now: 1_000_000 })
    try {
      const late = () => page.querySelector('.yl-now__late')?.textContent
      const chat = new ChatMirror({
        cwd: '',
        setup: { agent: 'codex', model: '', effort: '', mode: 'ask' },
      })
      const createdAt = 1_000_000
      chat.apply({
        type: 'turn.started',
        turn: { id: 't1', threadId: 'c1', status: 'running', createdAt },
      })
      const item = { id: 'r1', turnId: 't1', type: 'command' as const, status: 'started' as const }
      chat.apply({
        type: 'item.started',
        item: { ...item, command: 'npm run get', text: printed, timeoutMs: 600_000, createdAt },
      })
      const { items, info } = chat.history()
      await history([asked('u1', 'Get it'), ...items], info)
      chat.drain()
      await draw()
      for (let n = 0; n < 36; n++) {
        await act(async () => void vi.advanceTimersByTime(20_000))
        expect(late()).toBeUndefined()
        chat.delta('r1', 't1', more(n))
        await event(...chat.drain().events)
      }
      // Twelve minutes in, it goes quiet.
      await act(async () => void vi.advanceTimersByTime(61_000))
      expect(late()).toBe('Past its time limitStop')
    } finally {
      vi.useRealTimers()
    }
  })
})
