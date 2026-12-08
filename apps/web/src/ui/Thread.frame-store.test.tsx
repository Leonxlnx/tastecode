// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSyncExternalStore } from 'react'
import type { DomainEvent, Item } from '@harness/contracts'
import { ThreadController } from '../thread-controller.js'
import { TestTransport } from '../../../ui/src/engine/lib/test-transport.js'
import { ThreadFrameStore } from '../thread-frame-store.js'
import {
  emptyThread,
  reduceDeltas,
  type ThreadState,
} from '../../../ui/src/engine/lib/thread-store.js'
import { LiveMarkdownParser } from './live-markdown.js'

const virtualizerRender = vi.hoisted(() => vi.fn())
/** Set to model rows the virtualizer measured taller without the transcript rendering again. */
const virtualLayout = vi.hoisted(() => ({ total: undefined as number | undefined }))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => {
    virtualizerRender()
    return {
      getVirtualItems: () =>
        Array.from({ length: count }, (_, index) => ({
          index,
          key: index,
          start: index * 72,
          end: (index + 1) * 72,
          size: 72,
        })),
      getTotalSize: () => virtualLayout.total ?? count * 72,
      measurementsCache: [],
      measureElement: () => undefined,
      indexFromElement: (node: Element) => Number(node.getAttribute('data-index')),
      resizeItem: () => undefined,
      getOffsetForIndex: () => [0],
      scrollToIndex: () => undefined,
    }
  },
}))

import { Thread } from './Thread.js'
import { ThreadSearch } from './ThreadSearch.js'

/** happy-dom's emulated device. These read the live DOM right after each
 * delta, so text lands as it arrives instead of being paced over frames. */
const device = (
  window as unknown as { happyDOM: { settings: { device: { prefersReducedMotion: string } } } }
).happyDOM.settings.device

beforeEach(() => {
  device.prefersReducedMotion = 'reduce'
})

afterEach(() => {
  cleanup()
  device.prefersReducedMotion = 'no-preference'
  virtualLayout.total = undefined
  vi.restoreAllMocks()
})

describe('Thread live frame isolation', () => {
  it.each([false, true])(
    'keeps the turn timer through streaming and freezes the final duration (tools: %s)',
    (withTools) => {
      vi.useFakeTimers({ now: 60_000 })
      const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      try {
        const prompt: Item = {
          id: 'prompt',
          turnId: 'turn-1',
          type: 'message',
          role: 'user',
          status: 'completed',
          text: 'Check this',
          createdAt: 1_000,
        }
        const initial = {
          ...emptyThread,
          items: [prompt],
          running: true,
          activeTurn: { id: 'turn-1', startedAt: 1_000 },
          turnTiming: { 'turn-1': { startedAt: 1_000 } },
        }
        const store = new ThreadFrameStore(initial)
        const view = render(
          <Thread
            frameStore={store}
            onDecide={() => undefined}
            onAnswerUserInput={() => undefined}
          />,
        )
        const rail = view.container.querySelector('.activity--working')
        expect(rail?.textContent).toBe('Working for 59s')
        expect(rail?.querySelector('.activity__pulse')).toBeTruthy()
        const rendersBeforeTick = virtualizerRender.mock.calls.length
        act(() => vi.advanceTimersByTime(1_000))
        expect(rail?.textContent).toBe('Working for 1m')
        expect(virtualizerRender).toHaveBeenCalledTimes(rendersBeforeTick)

        const work: Item[] = withTools
          ? [
              {
                ...prompt,
                id: 'note',
                role: 'assistant',
                phase: 'commentary',
                text: 'Checking.',
                createdAt: 61_000,
              },
              {
                id: 'cmd',
                turnId: 'turn-1',
                type: 'command',
                status: 'completed',
                command: 'pwd',
                createdAt: 61_000,
              },
            ]
          : []
        const answer: Item = {
          ...prompt,
          id: 'answer',
          role: 'assistant',
          phase: 'final_answer',
          status: 'started',
          text: 'The result',
          createdAt: 61_000,
        }
        act(() => store.publish({ ...initial, items: [prompt, ...work, answer] }))
        expect(view.container.querySelector('.activity--working')).toBe(rail)
        expect(view.container.querySelectorAll('.is-rail-anchor')).toHaveLength(1)
        act(() => vi.advanceTimersByTime(2_000))
        expect(rail?.textContent).toBe('Working for 1m 2s')

        act(() =>
          store.publish({
            ...initial,
            items: [prompt, ...work, { ...answer, status: 'completed' }],
            running: false,
            activeTurn: undefined,
            turnTiming: { 'turn-1': { startedAt: 1_000, completedAt: 63_000 } },
          }),
        )
        expect(view.container.querySelector('.activity--working')).toBeNull()
        expect(view.container.querySelector('.activity__pulse')).toBeNull()
        expect(view.getAllByText('Worked for 1m 2s')).toHaveLength(1)
        expect(view.getByText('The result')).toBeTruthy()
        if (withTools) {
          fireEvent.click(view.getByRole('button', { name: 'Worked for 1m 2s' }))
          expect(view.getByText('Checking.')).toBeTruthy()
          expect(view.getByText('pwd')).toBeTruthy()
        }
        act(() => vi.advanceTimersByTime(10_000))
        expect(view.getAllByText('Worked for 1m 2s')).toHaveLength(1)
        view.unmount()
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        cleanup()
        visibility.mockRestore()
        vi.useRealTimers()
      }
    },
  )

  it('finds text that arrives after thread search opens', () => {
    const item: Item = {
      id: 'answer-1',
      turnId: 'turn-1',
      type: 'message',
      role: 'assistant',
      status: 'started',
      text: '',
      createdAt: 1,
    }
    const initial = {
      ...emptyThread,
      items: [item],
      running: true,
      activeTurn: { id: 'turn-1', startedAt: 1 },
    }
    const store = new ThreadFrameStore(initial)
    const view = render(
      <ThreadSearch
        frameStore={store}
        items={initial.items}
        liveItems={initial.liveItems}
        onJump={() => undefined}
        onClose={() => undefined}
      />,
    )

    fireEvent.change(view.getByRole('textbox', { name: 'Find in thread' }), {
      target: { value: 'needle' },
    })
    expect(view.getByText('None')).toBeTruthy()

    act(() => {
      store.publish(
        reduceDeltas(initial, [
          {
            type: 'item.delta',
            turnId: 'turn-1',
            itemId: 'answer-1',
            textDelta: 'needle',
          },
        ]),
      )
    })

    expect(view.getByText('1/1')).toBeTruthy()
  })

  it('wakes only the work summary and the changed tool when a group streams', () => {
    const items: Item[] = Array.from({ length: 48 }, (_, index) => ({
      id: `call-${index}`,
      turnId: 'turn',
      type: 'tool_call',
      status: index === 47 ? 'started' : 'completed',
      text: 'Read\n{"path":"src/check.ts"}\nResult',
      createdAt: index,
    }))
    const target = items.at(-1)!
    const store = new ThreadFrameStore({
      ...emptyThread,
      items,
      running: true,
      activeTurn: { id: 'turn', startedAt: 0 },
    })
    let calls = 0
    const subscribeRange = store.subscribeItemRange.bind(store)
    vi.spyOn(store, 'subscribeItemRange').mockImplementation((first, last, listener) =>
      subscribeRange(first, last, () => {
        calls++
        listener()
      }),
    )
    const subscribeItems = store.subscribeItems.bind(store)
    vi.spyOn(store, 'subscribeItems').mockImplementation((indices, listener) =>
      subscribeItems(indices, () => {
        calls++
        listener()
      }),
    )
    const view = render(
      <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />,
    )
    const batch = Array.from({ length: 8 }, () => ({
      type: 'item.delta' as const,
      turnId: 'turn',
      itemId: target.id,
      textDelta: ' x',
    }))
    for (let frame = 0; frame < 250; frame++) {
      act(() => store.publish(reduceDeltas(store.getSnapshot(), batch)))
    }

    const expected = 'Result' + ' x'.repeat(2_000)
    expect(store.getSnapshot().liveItems.get(47)?.item.text).toBe(
      'Read\n{"path":"src/check.ts"}\n' + expected,
    )
    fireEvent.click(view.getByTitle('Reading files'))
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('.aux--live > button')!)
    expect(view.container.querySelector('.tool-detail__output')?.textContent).toBe(expected)
    expect(calls).toBeLessThanOrEqual(2 * 250)
  })

  it('updates the streamed row without rerendering the thread owner', () => {
    const item: Item = {
      id: 'answer-1',
      turnId: 'turn-1',
      type: 'message',
      role: 'assistant',
      status: 'started',
      text: '',
      createdAt: 1,
    }
    const initial = {
      ...emptyThread,
      items: [item],
      running: true,
      activeTurn: { id: 'turn-1', startedAt: 1 },
    }
    const store = new ThreadFrameStore(initial)
    let ownerRenders = 0

    function Owner() {
      ownerRenders += 1
      return (
        <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />
      )
    }

    const view = render(<Owner />)
    const initialThreadRenders = virtualizerRender.mock.calls.length
    const live = reduceDeltas(initial, [
      {
        type: 'item.delta',
        turnId: 'turn-1',
        itemId: 'answer-1',
        textDelta: 'Hello',
      },
    ])
    act(() => store.publish(live))

    expect(view.container.querySelector('[data-streaming-markdown]')?.textContent).toBe('Hello')
    expect(ownerRenders).toBe(1)
    expect(virtualizerRender).toHaveBeenCalledTimes(initialThreadRenders)

    act(() => {
      store.publish({
        ...live,
        items: [{ ...item, status: 'completed', text: 'Completed answer' }],
        liveItems: emptyThread.liveItems,
        running: false,
        activeTurn: undefined,
      })
    })

    expect(view.getByText('Completed answer')).toBeTruthy()
    expect(view.getByRole('button', { name: 'Copy response' })).toBeTruthy()
    expect(ownerRenders).toBe(1)
    expect(virtualizerRender.mock.calls.length).toBeGreaterThan(initialThreadRenders)
  })

  it('keeps the transcript unchanged when its parent rerenders with the same inputs', () => {
    const props = {
      frameStore: new ThreadFrameStore(emptyThread),
      onDecide: () => undefined,
      onAnswerUserInput: () => undefined,
    }
    const view = render(<Thread {...props} />)
    const initialThreadRenders = virtualizerRender.mock.calls.length

    view.rerender(<Thread {...props} />)

    expect(virtualizerRender).toHaveBeenCalledTimes(initialThreadRenders)
  })

  it('keeps follow-end scrolling on the live frame subscriber', () => {
    const item: Item = {
      id: 'answer-1',
      turnId: 'turn-1',
      type: 'message',
      role: 'assistant',
      status: 'started',
      text: '',
      createdAt: 1,
    }
    const initial = {
      ...emptyThread,
      items: [item],
      running: true,
      activeTurn: { id: 'turn-1', startedAt: 1 },
    }
    const store = new ThreadFrameStore(initial)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(
      () => virtualLayout.total ?? 72,
    )
    const view = render(
      <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />,
    )
    const scroller = view.container.querySelector<HTMLElement>('.thread')!
    const transcriptRenders = virtualizerRender.mock.calls.length
    // The live row measured a few lines taller; the transcript owner has not
    // rendered since, so only the frame subscriber can follow it.
    virtualLayout.total = 1_000

    const live = reduceDeltas(initial, [
      {
        type: 'item.delta',
        turnId: 'turn-1',
        itemId: 'answer-1',
        textDelta: 'Hello',
      },
    ])
    act(() => store.publish(live))

    expect(scroller.scrollTop).toBe(800)
    expect(virtualizerRender).toHaveBeenCalledTimes(transcriptRenders)
  })

  it('uses one frame version for a range without reacting to outside rows', () => {
    const items: Item[] = Array.from({ length: 4 }, (_, index) => ({
      id: `item-${index}`,
      turnId: 'turn-1',
      type: 'tool_call',
      status: 'started',
      text: '',
      createdAt: index,
    }))
    const initial = { ...emptyThread, items, running: true }
    const store = new ThreadFrameStore(initial)
    let renders = 0

    function RangeVersion() {
      renders += 1
      const version = useSyncExternalStore(
        (listener) => store.subscribeItemRange(0, 2, listener),
        () => store.getSnapshot().itemVersion,
        () => store.getSnapshot().itemVersion,
      )
      return <span>{version}</span>
    }

    const view = render(<RangeVersion />)
    act(() => {
      store.publish({
        ...initial,
        liveItems: new Map([
          [
            3,
            {
              item: { ...items[3]!, text: 'outside' },
              version: 1,
              textUpdate: { kind: 'append', text: 'outside' },
            },
          ],
        ]),
        itemVersion: 1,
      })
    })
    expect(renders).toBe(1)

    act(() => {
      store.publish({
        ...initial,
        liveItems: new Map([
          [
            1,
            {
              item: { ...items[1]!, text: 'inside' },
              version: 2,
              textUpdate: { kind: 'append', text: 'inside' },
            },
          ],
        ]),
        itemVersion: 2,
      })
    })
    expect(renders).toBe(2)
    expect(view.getByText('2')).toBeTruthy()
  })

  it('appends live reasoning deltas that end in whitespace without re-parsing', () => {
    const item: Item = {
      id: 'reasoning-1',
      turnId: 'turn-1',
      type: 'reasoning',
      status: 'started',
      text: '**Plan**',
      createdAt: 1,
    }
    let state: ThreadState = {
      ...emptyThread,
      items: [item],
      running: true,
      activeTurn: { id: 'turn-1', startedAt: 1 },
    }
    const store = new ThreadFrameStore(state)
    const view = render(
      <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />,
    )
    fireEvent.click(view.getByRole('button', { name: /thinking/i }))
    const replace = vi.spyOn(LiveMarkdownParser.prototype, 'replace')
    const append = vi.spyOn(LiveMarkdownParser.prototype, 'append')

    for (const textDelta of [' first.\n', 'Second ', 'step. ', 'Done.']) {
      state = reduceDeltas(state, [
        { type: 'item.delta', turnId: 'turn-1', itemId: 'reasoning-1', textDelta },
      ])
      act(() => store.publish(state))
    }

    expect(replace).not.toHaveBeenCalled()
    expect(append).toHaveBeenCalledTimes(4)
    expect(view.container.querySelector('.reasoning-summary')?.textContent).toContain(
      'Second step. Done.',
    )
    vi.restoreAllMocks()
  })

  it('updates a failed command in an open group when the assistant tail also changed', () => {
    const controller = new ThreadController(new TestTransport())
    controller.activate('thread')
    // Structural events are drawn once per frame; draw at once, as the frame would.
    const receive = (event: DomainEvent) => {
      controller.receive({ threadId: 'thread', event }, () => false)
      controller.drawPending()
    }
    const command: Item = {
      id: 'a',
      turnId: 'turn',
      type: 'command',
      command: 'check',
      text: 'starting',
      status: 'started',
      createdAt: 1,
    }
    receive({ type: 'item.started', item: command })
    receive({ type: 'item.completed', item: { ...command, id: 'b', status: 'completed' } })
    receive({
      type: 'item.started',
      item: {
        id: 'c',
        turnId: 'turn',
        type: 'message',
        role: 'assistant',
        status: 'started',
        text: 'Answer',
        createdAt: 3,
      },
    })
    const view = render(
      <Thread
        frameStore={controller.frames}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )
    const summary = view.container.querySelector<HTMLButtonElement>('button.activity__summary')!
    fireEvent.click(summary)
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('.aux--command > button')!)
    act(() => receive({ type: 'item.delta', turnId: 'turn', itemId: 'c', textDelta: ' continues' }))
    act(() =>
      receive({
        type: 'item.completed',
        item: {
          ...command,
          status: 'failed',
          exitCode: 1,
          text: 'check failed at line 7',
        },
      }),
    )
    expect(view.container.querySelectorAll('.aux__code')).toHaveLength(1)
    expect(view.getByText('exit 1').closest('[inert]')).toBeNull()
    expect(view.getByText(/check failed at line 7/).closest('[inert]')).toBeNull()
    expect(summary.textContent).toContain('1 failed')
    controller.suspend()
  })

  it('keeps the other tools in an open stack out of a streamed output update', () => {
    let unchangedTextReads = 0
    const oldTool: Item = {
      id: 'old',
      turnId: 'turn',
      type: 'tool_call',
      status: 'completed',
      createdAt: 1,
      get text() {
        unchangedTextReads++
        return 'Read\n{"path":"old.ts"}\nold output'
      },
    }
    const target: Item = {
      ...oldTool,
      id: 'live',
      status: 'started',
      text: 'Read\n{"path":"live.ts"}\nnew output',
    }
    const items = [{ ...oldTool, id: 'lead' }, oldTool, target]
    const store = new ThreadFrameStore({
      ...emptyThread,
      items,
      running: true,
      activeTurn: { id: 'turn', startedAt: 0 },
    })
    const view = render(
      <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />,
    )
    fireEvent.click(view.getByTitle('Reading files'))
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('.aux--live > button')!)
    unchangedTextReads = 0
    const batch = Array.from({ length: 8 }, () => ({
      type: 'item.delta' as const,
      turnId: 'turn',
      itemId: 'live',
      textDelta: ' x',
    }))
    for (let frame = 0; frame < 250; frame++) {
      act(() => store.publish(reduceDeltas(store.getSnapshot(), batch)))
    }

    const expected = 'new output' + ' x'.repeat(2_000)
    expect(store.getSnapshot().liveItems.get(2)?.item.text).toBe(
      'Read\n{"path":"live.ts"}\n' + expected,
    )
    expect(view.container.querySelector('.tool-detail__output')?.textContent).toBe(expected)
    expect(unchangedTextReads).toBe(0)
  })

  it('resolves live activity rows when the collapsed disclosure opens', () => {
    const items: Item[] = [
      {
        id: 'command-1',
        turnId: 'turn-1',
        type: 'command',
        status: 'started',
        command: 'echo one',
        text: 'first',
        createdAt: 1,
      },
      {
        id: 'command-2',
        turnId: 'turn-1',
        type: 'command',
        status: 'started',
        command: 'echo two',
        text: 'second',
        createdAt: 2,
      },
    ]
    const initial = {
      ...emptyThread,
      items,
      running: true,
      activeTurn: { id: 'turn-1', startedAt: 1 },
    }
    const store = new ThreadFrameStore(initial)
    const view = render(
      <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />,
    )

    fireEvent.click(view.getByRole('button', { name: /running echo two/i }))
    fireEvent.click(view.getByRole('button', { name: /echo one/i }))
    const live = reduceDeltas(initial, [
      {
        type: 'item.delta',
        turnId: 'turn-1',
        itemId: 'command-1',
        textDelta: ' output',
      },
    ])
    act(() => store.publish(live))

    expect(view.container.querySelector('.aux__out')?.textContent).toBe('first output')
  })
})
