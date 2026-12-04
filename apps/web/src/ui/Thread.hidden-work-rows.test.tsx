// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Item } from '@harness/contracts'
import { ThreadFrameStore } from '../thread-frame-store.js'
import { emptyThread, reduceDeltas, type ThreadState } from '../thread-store.js'
import { Thread } from './Thread.js'

const VIEWPORT = 800
const ROW_HEIGHT = 40

/**
 * `real` is the list Thread uses. `every` hands Thread every row without sizes,
 * as a list that has measured nothing yet would: the transcript as it rendered
 * before hidden work rows were left out.
 */
const mode = vi.hoisted(() => ({ list: 'real' as 'real' | 'every' }))
vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const original = await importOriginal<typeof import('@tanstack/react-virtual')>()
  return {
    ...original,
    useVirtualizer: ((options: Parameters<typeof original.useVirtualizer>[0]) => {
      const list = original.useVirtualizer(options)
      if (mode.list === 'real') return list
      return {
        ...list,
        getVirtualItems: () =>
          Array.from({ length: options.count }, (_, index) => ({
            index,
            key: options.getItemKey?.(index) ?? index,
            start: index * ROW_HEIGHT,
            end: (index + 1) * ROW_HEIGHT,
            size: ROW_HEIGHT,
            lane: 0,
          })),
        measurementsCache: [],
      }
    }) as typeof original.useVirtualizer,
  }
})

beforeEach(() => {
  mode.list = 'real'
  // Hidden rows measure 0, every other row one line.
  const heightOf = (element: HTMLElement) => {
    if (element.classList.contains('thread')) return VIEWPORT
    if (element.classList.contains('thread__row'))
      return element.classList.contains('is-suppressed') ? 0 : ROW_HEIGHT
    return 0
  }
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return heightOf(this)
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(720)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const height = heightOf(this)
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 720,
      bottom: height,
      width: 720,
      height,
      toJSON() {},
    } as DOMRect
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return heightOf(this)
  })
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** One finished turn: a prompt, `work` tool rows of every kind, and the answer. */
function turn(turnId: string, createdAt: number, work: number, prefix = ''): Item[] {
  const kinds: Array<Partial<Item>> = [
    { type: 'command', command: 'git status', text: 'On branch dev\n', exitCode: 0 },
    { type: 'tool_call', text: 'Read {"file_path":"README.md"}' },
    { type: 'reasoning', text: 'Checking the tests' },
    { type: 'file_change', path: 'src/a.ts', linesAdded: 2, linesRemoved: 1 },
  ]
  return [
    {
      id: `${prefix}${turnId}-prompt`,
      turnId,
      type: 'message',
      role: 'user',
      status: 'completed',
      text: `Prompt of ${turnId}`,
      createdAt,
    },
    ...Array.from({ length: work }, (_, index): Item => ({
      id: `${prefix}${turnId}-work-${index}`,
      turnId,
      status: 'completed',
      createdAt: createdAt + 1 + index,
      ...(kinds[index % kinds.length] as Pick<Item, 'type'>),
    })),
    {
      id: `${prefix}${turnId}-answer`,
      turnId,
      type: 'message',
      role: 'assistant',
      status: 'completed',
      text: `Answer of ${turnId}`,
      createdAt: createdAt + 1 + work,
    },
  ]
}

/** An imported turn, a native one with a long disclosure, and a short last turn. */
function history(): ThreadState {
  const items = [
    ...turn('import:old', 0, 6, 'import:'),
    ...turn('turn-1', 100, 240),
    ...turn('turn-2', 1_000, 3),
  ]
  const turnTiming = Object.fromEntries(
    ['import:old', 'turn-1', 'turn-2'].map((id) => [id, { startedAt: 0, completedAt: 1 }]),
  )
  return { ...emptyThread, items, turnTiming } as ThreadState
}

function open(state: ThreadState) {
  const store = new ThreadFrameStore(state)
  const view = render(
    <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />,
  )
  return { store, view }
}

/** What a reader can see of each row: everything but the list's own positioning. */
function shownRows(container: HTMLElement): Map<string, string> {
  const shown = new Map<string, string>()
  for (const row of container.querySelectorAll<HTMLElement>('.thread__row')) {
    const copy = row.cloneNode(true) as HTMLElement
    copy.removeAttribute('style')
    if (row.classList.contains('is-suppressed')) {
      // A hidden row is a zero-height box with nothing inside.
      expect(copy.innerHTML).toBe('')
      continue
    }
    shown.set(row.getAttribute('data-index')!, copy.outerHTML)
  }
  return shown
}

describe('rows hidden inside a finished work disclosure', () => {
  it.each([
    { text: '', live: false },
    { text: '   ', live: true },
  ])('reveals failed work after blank commentary (live=$live)', ({ text, live }) => {
    const [prompt, tool, answer] = turn('turn-1', 0, 1)
    const items: Item[] = [
      prompt!,
      { ...answer!, id: 'commentary', phase: 'commentary', text },
      { ...tool!, status: 'failed', exitCode: 1, text: 'Unable to inspect branch' },
      { ...answer!, phase: 'final_answer' },
    ]
    const finished = { ...emptyThread, items }
    const { store, view } = open(
      live ? { ...finished, running: true, activeTurn: { id: 'turn-1', startedAt: 0 } } : finished,
    )
    if (live) act(() => store.publish(finished))
    const summaries = view.container.querySelectorAll<HTMLButtonElement>('button.activity__summary')
    expect(summaries).toHaveLength(1)
    expect(view.getAllByText('Answer of turn-1')).toHaveLength(1)
    act(() => summaries[0]!.click())
    act(() => view.getByText('exit 1').closest('button')!.click())
    expect(view.getByText(/Unable to inspect branch/).closest('[inert]')).toBeNull()
  })

  it('keeps the answer visible when blank commentary is the only work', () => {
    const [prompt, answer] = turn('turn-1', 0, 0)
    const { view } = open({
      ...emptyThread,
      items: [
        prompt!,
        { ...answer!, id: 'commentary', phase: 'commentary', text: ' ' },
        { ...answer!, phase: 'final_answer' },
      ],
    })
    expect(view.container.querySelector('button.activity__summary')).toBeNull()
    expect(view.getAllByText('Answer of turn-1')).toHaveLength(1)
  })

  it('are left out of the transcript, which shows the same rows as when every row mounted', async () => {
    mode.list = 'every'
    const before = open(history())
    const everyRow = shownRows(before.view.container)
    const mountedBefore = before.view.container.querySelectorAll('.thread__row').length
    cleanup()

    mode.list = 'real'
    const after = open(history())
    await act(async () => {
      await Promise.resolve()
    })
    const mounted = after.view.container.querySelectorAll('.thread__row')
    const shown = shownRows(after.view.container)

    // The whole chat fits the viewport, so both renders cover every row.
    expect(mountedBefore).toBe(history().items.length)
    expect([...shown.keys()]).toEqual([...everyRow.keys()])
    for (const [index, html] of shown) expect(html).toBe(everyRow.get(index))
    // Only the rows a reader sees mount: prompts, disclosure leads, answers.
    expect(mounted.length).toBe(shown.size)
    expect(mounted.length).toBeLessThan(20)
  })

  it('mount while their turn runs and are left out once it finished', async () => {
    const state = history()
    const running: ThreadState = {
      ...state,
      running: true,
      activeTurn: { id: 'turn-2', startedAt: 1_000 },
    } as ThreadState
    const { store, view } = open(running)
    await act(async () => {
      await Promise.resolve()
    })
    const row = (index: number) =>
      view.container.querySelector<HTMLElement>(`.thread__row[data-index="${index}"]`)
    // turn-2's tool rows follow the import (8 rows) and turn-1 (242 rows).
    const firstWork = 8 + 242 + 1
    // Hidden already, but a running turn's rows mount as before.
    expect(row(firstWork + 1)?.classList.contains('is-suppressed')).toBe(true)
    // turn-1's hidden rows never mount.
    expect(row(8 + 2)).toBeNull()

    await act(async () => {
      store.publish(state)
      await Promise.resolve()
    })
    // Finished, they show nothing and the list takes them as 0: left out.
    expect(row(firstWork + 1)).toBeNull()
    expect(row(8 + 2)).toBeNull()
  })

  it('stay mounted and subscribed through a pending and a rejected Stop until the turn finished', async () => {
    const state = history()
    // turn-2's tool rows follow the import (8 rows) and turn-1 (242 rows).
    const firstWork = 8 + 242 + 1
    const leadId = state.items[firstWork]!.id
    const items = state.items.map((item, index) =>
      index === firstWork ? ({ ...item, status: 'started', text: '' } as Item) : item,
    )
    const running = {
      ...state,
      items,
      running: true,
      activeTurn: { id: 'turn-2', startedAt: 1_000 },
    } as ThreadState
    const store = new ThreadFrameStore(running)
    // Every subscription a row takes, how often it heard of a change, and
    // whether it was given back.
    type Subscription = { first: number; last: number; notified: number; active: boolean }
    const subscriptions: Subscription[] = []
    const track = (
      first: number,
      last: number,
      listener: () => void,
      subscribe: (listener: () => void) => () => void,
    ) => {
      const subscription = { first, last, notified: 0, active: true }
      subscriptions.push(subscription)
      const unsubscribe = subscribe(() => {
        subscription.notified += 1
        listener()
      })
      return () => {
        subscription.active = false
        unsubscribe()
      }
    }
    const subscribeItems = store.subscribeItems.bind(store)
    const subscribeItemRange = store.subscribeItemRange.bind(store)
    store.subscribeItems = (indices, listener) =>
      track(indices[0]!, indices.at(-1)!, listener, (heard) => subscribeItems(indices, heard))
    store.subscribeItemRange = (first, last, listener) =>
      track(first, last, listener, (heard) => subscribeItemRange(first, last, heard))
    const thread = (stopping: boolean) => (
      <Thread
        frameStore={store}
        stopping={stopping}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />
    )
    const view = render(thread(false))
    const settle = () =>
      act(async () => {
        await Promise.resolve()
      })
    await settle()
    const row = (index: number) =>
      view.container.querySelector<HTMLElement>(`.thread__row[data-index="${index}"]`)
    const hidden = row(firstWork + 1)
    expect(hidden?.classList.contains('is-suppressed')).toBe(true)
    // The reader opened the running work disclosure.
    await act(async () => {
      row(firstWork)!.querySelector<HTMLButtonElement>('button')!.click()
      await Promise.resolve()
    })
    const groupSubscriptions = () =>
      subscriptions.filter(({ first, last }) => first <= firstWork + 1 && last >= firstWork + 1)
    const subscribed = groupSubscriptions()
    expect(subscribed.length).toBeGreaterThan(1)
    expect(subscribed.every(({ active }) => active)).toBe(true)
    const lead = row(firstWork)
    expect(lead?.querySelector('.activity__summary')?.getAttribute('aria-expanded')).toBe('true')
    const unchanged = () => {
      expect(row(firstWork)).toBe(lead)
      expect(lead?.querySelector('.activity__summary')?.getAttribute('aria-expanded')).toBe('true')
      expect(row(firstWork + 1)).toBe(hidden)
      expect(groupSubscriptions()).toHaveLength(subscribed.length)
      expect(
        groupSubscriptions().every((subscription, at) => subscription === subscribed[at]),
      ).toBe(true)
      expect(subscribed.every(({ active }) => active)).toBe(true)
    }

    // Stop clicked: the interrupt is pending, the turn still runs.
    view.rerender(thread(true))
    await settle()
    unchanged()
    // The interrupt was rejected.
    view.rerender(thread(false))
    await settle()
    unchanged()
    // The turn goes on: another delta reaches the lead through the group's subscription.
    const live = reduceDeltas(running, [
      { type: 'item.delta', turnId: 'turn-2', itemId: leadId, textDelta: 'streamed output' },
    ])
    await act(async () => {
      store.publish(live)
      await Promise.resolve()
    })
    unchanged()
    // The lead's group subscription heard the delta once. A suppressed row
    // subscribes to its own index only, so it was not woken by the lead's output.
    const reachesLead = subscribed.filter(({ first }) => first <= firstWork)
    const ownIndexOnly = subscribed.filter(({ first }) => first > firstWork)
    expect(reachesLead.length).toBeGreaterThan(0)
    expect(ownIndexOnly.length).toBeGreaterThan(0)
    expect(reachesLead.every(({ notified }) => notified === 1)).toBe(true)
    expect(ownIndexOnly.every(({ notified }) => notified === 0)).toBe(true)

    // Finished: the hidden row goes and gives its subscription back.
    await act(async () => {
      store.publish({
        ...state,
        items: state.items.map((item, index) =>
          index === firstWork ? ({ ...item, text: 'streamed output' } as Item) : item,
        ),
      })
      await Promise.resolve()
    })
    expect(row(firstWork + 1)).toBeNull()
    expect(hidden?.isConnected).toBe(false)
    expect(subscribed.filter(({ active }) => active).length).toBeLessThan(subscribed.length)
  })

  it('mount in an unfinished turn that is not running', async () => {
    const state = history()
    // A partial imported history: turn-2 ends in two started tools, no answer.
    const firstWork = 8 + 242 + 1
    const items = state.items
      .slice(0, firstWork + 2)
      .map((item, index) => (index >= firstWork ? ({ ...item, status: 'started' } as Item) : item))
    const { view } = open({ ...state, items } as ThreadState)
    await act(async () => {
      await Promise.resolve()
    })
    const row = (index: number) =>
      view.container.querySelector<HTMLElement>(`.thread__row[data-index="${index}"]`)
    expect(row(firstWork + 1)?.classList.contains('is-suppressed')).toBe(true)
    // turn-1 is complete: its hidden rows stay out.
    expect(row(8 + 2)).toBeNull()
  })
})

describe('blank reasoning rows inside a work group', () => {
  const BLANKS = 100
  const FRAMES = 250
  const turnId = 'turn-1'

  /** A prompt, then a tool call and a blank reasoning row 100 times, then a streaming tool. */
  function blanks(running: boolean): ThreadState {
    const items: Item[] = [
      {
        id: 'prompt',
        turnId,
        type: 'message',
        role: 'user',
        status: 'completed',
        text: 'Check the repo',
        createdAt: 0,
      },
    ]
    for (let index = 0; index < BLANKS; index += 1) {
      items.push(
        {
          id: `call-${index}`,
          turnId,
          type: 'tool_call',
          status: 'completed',
          text: 'Read {"file_path":"README.md"}',
          createdAt: 1 + 2 * index,
        },
        {
          id: `think-${index}`,
          turnId,
          type: 'reasoning',
          // One placeholder is still open while the turn runs.
          status: running && index === 50 ? 'started' : 'completed',
          createdAt: 2 + 2 * index,
        },
      )
    }
    items.push({
      id: 'last',
      turnId,
      type: 'tool_call',
      status: running ? 'started' : 'completed',
      text: 'Read {"file_path":"src/a.ts"}',
      createdAt: 1_000,
    })
    if (!running) {
      items.push({
        id: 'answer',
        turnId,
        type: 'message',
        role: 'assistant',
        status: 'completed',
        phase: 'final_answer',
        text: 'All good',
        createdAt: 1_001,
      })
    }
    return {
      ...emptyThread,
      items,
      turnTiming: { [turnId]: running ? { startedAt: 0 } : { startedAt: 0, completedAt: 2 } },
      ...(running ? { running: true, activeTurn: { id: turnId, startedAt: 0 } } : {}),
    } as ThreadState
  }
  const blankIndex = (at: number) => 2 + 2 * at

  /** Counts every listener call a row's subscription gets, and which subscriptions are live. */
  function counted(store: ThreadFrameStore) {
    const ranges: Array<{ first: number; last: number; active: boolean }> = []
    let calls = 0
    const subscribeItems = store.subscribeItems.bind(store)
    const subscribeItemRange = store.subscribeItemRange.bind(store)
    store.subscribeItems = (indices, listener) =>
      subscribeItems(indices, () => {
        calls += 1
        listener()
      })
    store.subscribeItemRange = (first, last, listener) => {
      const range = { first, last, active: true }
      ranges.push(range)
      const unsubscribe = subscribeItemRange(first, last, () => {
        calls += 1
        listener()
      })
      return () => {
        range.active = false
        unsubscribe()
      }
    }
    return { calls: () => calls, liveRanges: () => ranges.filter(({ active }) => active) }
  }

  function render100(state: ThreadState, stopping = false) {
    const store = new ThreadFrameStore(state)
    const count = counted(store)
    const thread = (stop: boolean) => (
      <Thread
        frameStore={store}
        stopping={stop}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />
    )
    const view = render(thread(stopping))
    const row = (index: number) =>
      view.container.querySelector<HTMLElement>(`.thread__row[data-index="${index}"]`)
    return { store, view, row, thread, ...count }
  }

  it('let a thought that showed its words follow the next one’s first words', async () => {
    const at = (id: string, fields: Partial<Item>): Item =>
      ({ id, turnId, status: 'started', createdAt: 1, ...fields }) as Item
    const state = {
      ...emptyThread,
      items: [
        at('prompt', { type: 'message', role: 'user', status: 'completed', text: 'Go' }),
        at('ls', { type: 'command', command: 'ls', status: 'completed', text: 'a\n', exitCode: 0 }),
        at('first', { type: 'reasoning' }),
        at('second', { type: 'reasoning' }),
        at('text', { type: 'message', role: 'assistant', text: 'Working on it' }),
      ],
      running: true,
      activeTurn: { id: turnId, startedAt: 0 },
    } as ThreadState
    const { store, row } = render100(state)
    const words = async (itemId: string, textDelta: string) => {
      await act(async () => {
        store.publish(
          reduceDeltas(store.getSnapshot(), [{ type: 'item.delta', turnId, itemId, textDelta }]),
        )
        await Promise.resolve()
      })
    }

    await words('first', 'Reading the listing')
    expect(row(2)?.classList.contains('is-suppressed')).toBe(false)
    // The next row with anything to show is the reply, which is not work.
    expect(row(2)?.classList.contains('is-work-to-next')).toBe(false)

    await words('second', 'Then the config')
    expect(row(2)?.classList.contains('is-work-to-next')).toBe(true)
  })

  it('wake only the summary and the streamed tool while the group streams', async () => {
    const { store, row, calls } = render100(blanks(true))
    await act(async () => {
      await Promise.resolve()
    })
    expect(row(blankIndex(0))?.classList.contains('is-suppressed')).toBe(true)
    const before = calls()

    for (let frame = 0; frame < FRAMES; frame += 1) {
      act(() =>
        store.publish(
          reduceDeltas(store.getSnapshot(), [
            { type: 'item.delta', turnId, itemId: 'last', textDelta: ' x' },
          ]),
        ),
      )
    }

    // The work summary and the streamed tool: two useful wakes a frame.
    expect(calls() - before).toBeLessThanOrEqual(2 * FRAMES)
  })

  it('still show a thought when its first words arrive', async () => {
    const { store, row } = render100(blanks(true))
    await act(async () => {
      await Promise.resolve()
    })
    const index = blankIndex(50)
    expect(row(index)?.classList.contains('is-suppressed')).toBe(true)
    await act(async () => {
      store.publish(
        reduceDeltas(store.getSnapshot(), [
          { type: 'item.delta', turnId, itemId: 'think-50', textDelta: 'Checking the config' },
        ]),
      )
      await Promise.resolve()
    })
    expect(row(index)?.classList.contains('is-suppressed')).toBe(false)
    expect(row(index)?.textContent).toContain('Thinking')
  })

  it('stay mounted through a pending and a rejected Stop', async () => {
    const { view, row, thread } = render100(blanks(true))
    await act(async () => {
      await Promise.resolve()
    })
    view.rerender(thread(true))
    await act(async () => {
      await Promise.resolve()
    })
    expect(row(blankIndex(0))?.classList.contains('is-suppressed')).toBe(true)
    view.rerender(thread(false))
    await act(async () => {
      await Promise.resolve()
    })
    expect(row(blankIndex(0))?.classList.contains('is-suppressed')).toBe(true)
  })

  it('are left out once the turn finished, with no group subscription of their own', async () => {
    const { store, row, liveRanges } = render100(blanks(true))
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      store.publish(blanks(false))
      await Promise.resolve()
    })

    for (let at = 0; at < BLANKS; at += 1) expect(row(blankIndex(at))).toBeNull()
    expect(row(1)?.querySelector('.activity__summary')).toBeTruthy()
    expect(liveRanges()).toHaveLength(1)
    expect(liveRanges()[0]?.first).toBe(1)
  })
})
