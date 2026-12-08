// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ApprovalRequest, Item } from '@harness/contracts'
import { StrictMode } from 'react'
import { ThreadFrameStore } from '../thread-frame-store.js'
import { browserCommentBlock } from './browser-comments.js'
import { emptyThread } from '../../../ui/src/engine/lib/thread-store.js'
import {
  createRepeatedDesignRowProjector,
  Thread,
  isRepeatedDesignRow,
  workLabel,
} from './Thread.js'

const { resizeItem, knownViewedImagePreview, previewViewedImage, revealPath, writeClipboardText } =
  vi.hoisted(() => ({
    resizeItem: vi.fn((_index: number, _size: number): void => undefined),
    knownViewedImagePreview: vi.fn((_reference: string): unknown => undefined),
    previewViewedImage: vi.fn(async (): Promise<unknown> => undefined),
    revealPath: vi.fn(async () => undefined),
    writeClipboardText: vi.fn(async () => undefined),
  }))

vi.mock('../bridge.js', () => ({
  isMacOS: () => false,
  canPreviewViewedImages: true,
  knownViewedImagePreview,
  previewViewedImage,
  revealPath,
  writeClipboardText,
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 72,
      })),
    getTotalSize: () => count * 72,
    measureElement: () => undefined,
    indexFromElement: (node: Element) => Number(node.getAttribute('data-index')),
    resizeItem,
    measurementsCache: [],
    getOffsetForIndex: () => [0],
    scrollToIndex: () => undefined,
    scrollToOffset: (offset: number) => {
      const viewport = document.querySelector<HTMLElement>('.thread')
      if (viewport) viewport.scrollTop = offset
    },
  }),
}))

afterEach(() => {
  cleanup()
  resizeItem.mockClear()
  knownViewedImagePreview.mockReset()
  previewViewedImage.mockReset()
  previewViewedImage.mockResolvedValue(undefined)
  revealPath.mockReset()
})

function turnItem(id: string, createdAt: number, fields: Partial<Item>): Item {
  return {
    id,
    turnId: 'turn-1',
    type: 'message',
    status: 'completed',
    createdAt,
    ...fields,
  }
}

function renderCompleted(items: Item[]) {
  return render(
    <Thread
      frameStore={new ThreadFrameStore({ ...emptyThread, items })}
      onDecide={() => undefined}
      onAnswerUserInput={() => undefined}
    />,
  )
}

describe('approval queue', () => {
  it('keeps the design fallback note muted beside the normal answer', () => {
    const view = renderCompleted([
      turnItem('design-not-applicable-test', 1, {
        role: 'assistant',
        phase: 'commentary',
        text: 'Design mode was turned off because this request is not a website design task.',
      }),
      turnItem('answer', 2, {
        turnId: 'turn-2',
        role: 'assistant',
        phase: 'final_answer',
        text: 'Here is the answer.',
      }),
    ])
    expect(view.container.querySelector('.reply--notice')?.textContent).toContain(
      'Design mode was turned off',
    )
    expect(view.container.querySelector('.reply--notice .response-actions')).toBeNull()
    expect(
      view.container
        .querySelector('.reply--notice')
        ?.closest('.thread__row')
        ?.classList.contains('is-compact-to-next'),
    ).toBe(true)
    expect(
      view.getByText('Here is the answer.').closest('.reply')?.classList.contains('reply--notice'),
    ).toBe(false)
  })

  it('keeps normal spacing before a user message after a design fallback', () => {
    const view = renderCompleted([
      turnItem('design-not-applicable-test', 1, {
        role: 'assistant',
        text: 'Design mode was turned off.',
      }),
      turnItem('next-prompt', 2, {
        turnId: 'turn-2',
        role: 'user',
        text: 'A separate request.',
      }),
    ])
    expect(
      view.container
        .querySelector('.reply--notice')
        ?.closest('.thread__row')
        ?.classList.contains('is-compact-to-next'),
    ).toBe(false)
  })

  it('animates a new call in a reused stack, but not output updates or replay', () => {
    const animate = vi.fn(() => ({ cancel: vi.fn() }))
    const original = HTMLElement.prototype.animate
    HTMLElement.prototype.animate = animate as unknown as typeof original
    try {
      const first = turnItem('command-1', 2, { type: 'command', command: 'pwd' })
      const store = new ThreadFrameStore({
        ...emptyThread,
        items: [turnItem('prompt-1', 1, { role: 'user', text: 'Check files' }), first],
        running: true,
        activeTurn: { id: 'turn-1', startedAt: 1 },
      })
      render(
        <Thread
          frameStore={store}
          onDecide={() => undefined}
          onAnswerUserInput={() => undefined}
        />,
      )
      expect(animate).not.toHaveBeenCalled()
      const second = turnItem('command-2', 3, {
        type: 'command',
        command: 'ls',
        status: 'started',
      })
      act(() =>
        store.publish({ ...store.getSnapshot(), items: [...store.getSnapshot().items, second] }),
      )
      expect(animate).toHaveBeenCalledTimes(1)
      act(() =>
        store.publish({
          ...store.getSnapshot(),
          items: [...store.getSnapshot().items.slice(0, -1), { ...second, text: 'file.txt' }],
        }),
      )
      expect(animate).toHaveBeenCalledTimes(1)
    } finally {
      HTMLElement.prototype.animate = original
    }
  })

  it.each(['in_progress', 'approved', 'denied', 'timed_out', 'aborted'] as const)(
    'keeps automatic %s reviews out of chat while manual requests remain usable',
    (status) => {
      const onDecide = vi.fn()
      render(
        <Thread
          frameStore={
            new ThreadFrameStore({
              ...emptyThread,
              reviews: {
                'review-1': {
                  id: 'review-1',
                  turnId: 'turn-1',
                  status,
                  description: 'Automatic command review',
                  rationale: 'Automatic review rationale',
                  riskLevel: 'low',
                  startedAt: 10,
                },
              },
              approvals: [
                { id: 'approval-1', kind: 'command', command: 'pnpm test', createdAt: 10 },
              ],
            })
          }
          onDecide={onDecide}
          onAnswerUserInput={() => undefined}
        />,
      )

      expect(screen.queryByText('Automatic command review')).toBeNull()
      expect(screen.queryByText('Automatic review rationale')).toBeNull()
      expect(screen.queryByRole('status', { name: /Automatic review:/ })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
      expect(onDecide).toHaveBeenCalledWith('approval-1', 'approve')
    },
  )

  it('shows pending requests one at a time in request order', () => {
    const first: ApprovalRequest = {
      id: 'approval-1',
      kind: 'command',
      command: 'pnpm test',
      createdAt: 1,
    }
    const second: ApprovalRequest = {
      id: 'approval-2',
      kind: 'command',
      command: 'pnpm build',
      createdAt: 2,
    }
    const onDecide = vi.fn()
    const view = (approvals: ApprovalRequest[]) => (
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            running: true,
            activeTurn: { id: 'turn-1', startedAt: 0 },
            approvals,
          })
        }
        onDecide={onDecide}
        onAnswerUserInput={() => undefined}
      />
    )

    const rendered = render(view([first, second]))

    expect(screen.getByText('pnpm test')).toBeTruthy()
    expect(screen.queryByText('pnpm build')).toBeNull()
    expect(screen.getAllByText('Run this command?')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    expect(onDecide).toHaveBeenCalledWith('approval-1', 'approve')

    rendered.rerender(view([second]))
    expect(screen.queryByText('pnpm test')).toBeNull()
    expect(screen.getByText('pnpm build')).toBeTruthy()
  })
})

describe('design activity rows', () => {
  const marker = (id: string, text: string): Item => ({
    id,
    turnId: `turn-${id}`,
    type: 'tool_call',
    status: 'completed',
    text,
    createdAt: 1,
  })

  it('renders the design phase label instead of the internal slug', () => {
    render(
      <Thread
        frameStore={new ThreadFrameStore({ ...emptyThread, items: [marker('m1', 'design:brief')] })}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )
    expect(screen.getByText('Understanding the request')).toBeTruthy()
    expect(screen.queryByText('design:brief')).toBeNull()
  })

  it('shows Design progress, provider commands, and errors alongside the phase label', () => {
    const items: Item[] = [
      { ...marker('m1', 'design:build'), status: 'started' },
      {
        id: 'progress-1',
        turnId: 'turn-m1',
        type: 'message',
        role: 'assistant',
        phase: 'commentary',
        status: 'completed',
        text: 'I am checking the existing styles before updating the page.',
        createdAt: 1,
      },
      {
        id: 'cmd-1',
        turnId: 'turn-m1',
        type: 'command',
        status: 'completed',
        command: 'pwsh -Command Get-ChildItem',
        createdAt: 2,
      },
      { id: 'think-1', turnId: 'turn-m1', type: 'reasoning', status: 'completed', createdAt: 3 },
      {
        id: 'error-1',
        turnId: 'turn-m1',
        type: 'error',
        status: 'completed',
        text: 'Exit code 1',
        createdAt: 4,
      },
    ]
    render(
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items,
            running: true,
            activeTurn: { id: 'turn-m1', startedAt: 1 },
          })
        }
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )
    expect(
      screen.getByText('I am checking the existing styles before updating the page.'),
    ).toBeTruthy()
    expect(screen.getByText(/Get-ChildItem/)).toBeTruthy()
    expect(screen.queryByText('Thinking')).toBeNull()
    expect(screen.getByText('Exit code 1')).toBeTruthy()
    // The rail names the phase even while a tool runs inside the turn.
    expect(workLabel(items, 'turn-m1', false)).toBe('Building the website')
  })

  it('batches provider work between Design notes and phases', () => {
    const work = (id: string, createdAt: number, fields: Partial<Item>): Item =>
      ({ id, turnId: 'turn-m1', status: 'completed', createdAt, ...fields }) as Item
    renderCompleted([
      marker('m1', 'design:repair'),
      work('cmd-1', 2, { type: 'command', command: 'cat src/motion.js' }),
      work('cmd-2', 3, { type: 'command', command: 'pnpm test', exitCode: 1 }),
      work('tool-1', 4, { type: 'tool_call', text: 'read_file src/app.js' }),
      work('note-1', 5, { type: 'message', role: 'assistant', text: 'One check failed.' }),
      work('cmd-3', 6, { type: 'command', command: 'pnpm test' }),
      work('cmd-4', 7, { type: 'command', command: 'pnpm build' }),
      { ...marker('m2', 'design:review'), turnId: 'turn-m1', createdAt: 8 },
      work('cmd-5', 9, { type: 'command', command: 'pnpm preview' }),
    ])

    expect(screen.getByText('Refining the website')).toBeTruthy()
    expect(screen.getByText('One check failed.')).toBeTruthy()
    expect(screen.getByText('Reviewing the design')).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Ran 2 commands and read 1 file · 1 failed' }),
    ).toBeTruthy()
    const second = screen.getByRole('button', { name: 'Ran 2 commands' })
    expect(screen.getByRole('button', { name: 'Ran pnpm preview' })).toBeTruthy()
    expect(screen.queryByText('Ran pnpm build')).toBeNull()
    fireEvent.click(second)
    expect(screen.getByText('Ran pnpm build')).toBeTruthy()
  })

  it('collapses a repeated phase while keeping provider activity visible', () => {
    renderCompleted([
      marker('m1', 'design:page'),
      {
        id: 'cmd-1',
        turnId: 'turn-m1',
        type: 'command',
        status: 'completed',
        command: 'pnpm build',
        createdAt: 2,
      },
      {
        id: 'think-1',
        turnId: 'turn-m1',
        type: 'reasoning',
        status: 'completed',
        text: 'Planning the implementation',
        createdAt: 3,
      },
      marker('m2', 'design:page'),
      marker('m3', 'design:build'),
      marker('m4', 'design:page'),
    ])

    expect(screen.getAllByText('Planning the page')).toHaveLength(2)
    expect(screen.getByText('Building the website')).toBeTruthy()
    expect(screen.getByText(/pnpm build/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Thought' }))
    expect(screen.getByText('Planning the implementation')).toBeTruthy()
  })

  it('collapses phase markers repeated by retried provider turns', () => {
    const first = marker('m1', 'design:build')
    expect(isRepeatedDesignRow(marker('m2', 'design:build'), [first], 1)).toBe(true)
    expect(isRepeatedDesignRow(marker('m2', 'design:review'), [first], 1)).toBe(false)
    expect(isRepeatedDesignRow(marker('m2', 'some other tool'), [first], 1)).toBe(false)
    expect(isRepeatedDesignRow(first, [], 0)).toBe(false)
    expect(
      isRepeatedDesignRow(
        marker('m2', 'design:build'),
        [turnItem('note', 1, { text: 'design:build' })],
        1,
      ),
    ).toBe(false)
  })

  it('reuses repeated-design results while a transcript only streams text', () => {
    const first = marker('m1', 'design:build')
    const second = marker('m2', 'design:build')
    const lookup = createRepeatedDesignRowProjector()([first, second])

    expect(lookup(second, 1)).toBe(true)
    expect(lookup(second, 1)).toBe(true)
  })

  it('retains prefix results and invalidates a replaced tail row', () => {
    const first = marker('m1', 'design:build')
    const repeated = marker('m2', 'design:build')
    const project = createRepeatedDesignRowProjector()
    const initial = [first, repeated]

    expect(project(initial)(repeated, 1)).toBe(true)
    expect(project([...initial, turnItem('answer', 2, {})])(repeated, 1)).toBe(true)

    const changed = marker('m2', 'design:review')
    expect(project([first, changed])(changed, 1)).toBe(false)
  })
})

describe('provider activity labels', () => {
  it('uses a completed label for saved context-compaction rows', () => {
    renderCompleted([
      turnItem('compact', 1, {
        type: 'unknown',
        text: '[contextCompaction]',
      }),
    ])

    expect(screen.getByText('Compacted context window')).toBeTruthy()
    expect(screen.queryByText('unknown')).toBeNull()
  })

  it('mounts standalone activity details only when opened', () => {
    const { container } = renderCompleted([
      turnItem('unknown', 1, {
        type: 'unknown',
        text: 'provider event detail',
      }),
    ])

    expect(container.querySelector('.aux__out')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Agent activity' }))
    expect(container.querySelector('.aux__out')?.textContent).toBe('provider event detail')
  })
})

describe('find in chat', () => {
  it('reveals each Find match in a finished work section and scrolls the output into view', async () => {
    const { container } = renderCompleted([
      turnItem('prompt', 1, { role: 'user', text: 'Check the logs' }),
      turnItem('note', 2, { role: 'assistant', phase: 'commentary', text: 'Inspecting logs.' }),
      turnItem('one', 3, { type: 'command', command: 'check-one', text: 'needle-493 first' }),
      turnItem('two', 4, { type: 'command', command: 'check-two', text: 'needle-493 second' }),
      turnItem('answer', 5, { role: 'assistant', phase: 'final_answer', text: 'Done.' }),
    ])
    const viewport = container.querySelector<HTMLElement>('.thread')!
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 120 })
    const original = Element.prototype.getBoundingClientRect
    const geometry = vi
      .spyOn(Element.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: Element) {
        if (this === viewport) return new DOMRect(0, 0, 500, 120)
        const command = this.closest('.aux--command')
        if (command) {
          const offset = command.textContent?.includes('check-one') ? 450 : 740
          return new DOMRect(0, offset - viewport.scrollTop, 450, 20)
        }
        return original.call(this)
      })
    try {
      fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
      const find = await screen.findByRole('textbox', { name: 'Find in thread' })
      fireEvent.change(find, { target: { value: 'needle-493' } })
      expect(screen.getByText('1/2')).toBeTruthy()
      for (const text of ['needle-493 first', 'needle-493 second']) {
        fireEvent.keyDown(find, { key: 'Enter' })
        await waitFor(() => {
          const hits = screen.queryAllByText(text)
          expect(hits).toHaveLength(1)
          expect(hits[0]!.closest('[inert], [aria-hidden="true"]')).toBeNull()
          const box = hits[0]!.getBoundingClientRect()
          expect(box.top).toBeGreaterThanOrEqual(0)
          expect(box.bottom).toBeLessThanOrEqual(viewport.clientHeight)
        })
        expect(document.activeElement).toBe(find)
      }
      expect(screen.getByText('2/2')).toBeTruthy()
    } finally {
      geometry.mockRestore()
    }
  })

  it('leaves completed work collapsed when Find selects the visible answer', async () => {
    renderCompleted([
      turnItem('tool', 1, { type: 'command', command: 'check', text: 'Output' }),
      turnItem('answer', 2, {
        role: 'assistant',
        phase: 'final_answer',
        text: 'The visible answer.',
      }),
    ])
    const summary = screen.getByRole('button', { name: /Worked for/ })
    fireEvent.keyDown(window, { key: 'f', ctrlKey: true })
    const find = await screen.findByRole('textbox', { name: 'Find in thread' })
    fireEvent.change(find, { target: { value: 'visible answer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Next match' }))
    expect(screen.getByText('1/1')).toBeTruthy()
    expect(summary.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Output')).toBeNull()
  })

  it('opens from the message field, which usually has focus, and gives its focus back', async () => {
    render(
      <>
        <div className="composer">
          <textarea aria-label="Message" />
        </div>
        <input aria-label="Search settings" />
        <Thread
          frameStore={
            new ThreadFrameStore({
              ...emptyThread,
              items: [turnItem('prompt-1', 1, { role: 'user', text: 'Find the needle' })],
            })
          }
          onDecide={() => undefined}
          onAnswerUserInput={() => undefined}
        />
      </>,
    )
    const field = screen.getByRole('textbox', { name: 'Message' })

    // Another text field keeps the key.
    screen.getByRole('textbox', { name: 'Search settings' }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'f', metaKey: true })
    expect(screen.queryByRole('textbox', { name: 'Find in thread' })).toBeNull()

    field.focus()
    fireEvent.keyDown(field, { key: 'f', metaKey: true })
    const find = await screen.findByRole('textbox', { name: 'Find in thread' })
    await waitFor(() => expect(document.activeElement).toBe(find))

    fireEvent.keyDown(find, { key: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Find in thread' })).toBeNull(),
    )
    expect(document.activeElement).toBe(field)
  })
})

describe('empty thread', () => {
  it('explains how to start an idle thread', () => {
    const rendered = renderCompleted([])

    expect(screen.getByRole('heading').textContent).toContain(
      'Tell the agent what you want to build',
    )

    rendered.rerender(
      <Thread
        frameStore={new ThreadFrameStore(emptyThread)}
        loading
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )
    expect(screen.queryByRole('heading')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Loading conversation')
  })

  it('offers a retry instead of the new chat prompt when the transcript could not be read', () => {
    const onRetryLoad = vi.fn()
    render(
      <Thread
        frameStore={new ThreadFrameStore(emptyThread)}
        loadFailure="request timed out"
        onRetryLoad={onRetryLoad}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    expect(screen.getByRole('heading').textContent).toBe('This chat could not be loaded.')
    expect(screen.getByText('request timed out')).toBeTruthy()
    expect(screen.queryByText(/Tell the agent/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetryLoad).toHaveBeenCalledTimes(1)
  })
})

describe('completed activity disclosure', () => {
  it('groups consecutive commands within commentary and keeps output behind two reveals', () => {
    const { container } = renderCompleted([
      turnItem('prompt', 1, { role: 'user', text: 'Check this' }),
      turnItem('intro', 2, { role: 'assistant', phase: 'commentary', text: 'Checking files.' }),
      ...Array.from({ length: 8 }, (_, index) =>
        turnItem(`cmd-${index}`, index + 3, {
          type: 'command',
          command: `check-${index}`,
          text: `output-${index}`,
        }),
      ),
      turnItem('update', 11, { role: 'assistant', phase: 'commentary', text: 'Now test.' }),
      turnItem('test-1', 12, { type: 'command', command: 'test-one' }),
      turnItem('test-2', 13, { type: 'command', command: 'test-two', exitCode: 1 }),
      turnItem('answer', 14, { role: 'assistant', phase: 'final_answer', text: 'Done.' }),
    ])
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(screen.getByText('Checking files.')).toBeTruthy()
    expect(screen.getByText('Now test.')).toBeTruthy()
    const commands = screen.getByRole('button', { name: 'Ran 8 commands' })
    expect(screen.getByRole('button', { name: 'Ran 2 commands · 1 failed' })).toBeTruthy()
    expect(container.querySelectorAll('.aux--command')).toHaveLength(0)
    fireEvent.click(commands)
    expect(container.querySelectorAll('.aux--command')).toHaveLength(8)
    expect(screen.queryByText('output-0')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'check-0' }))
    expect(screen.getByText('output-0')).toBeTruthy()

    const reveal = commands.parentElement?.querySelector('.activity__reveal')
    fireEvent.click(commands)
    expect(reveal?.getAttribute('data-open')).toBe('closing')
    if (reveal) {
      fireEvent(
        reveal,
        Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'opacity' }),
      )
    }
    expect(reveal?.getAttribute('data-open')).toBe('closing')
    if (reveal) {
      fireEvent(
        reveal,
        Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'transform' }),
      )
    }
    expect(reveal?.getAttribute('data-open')).toBe('false')
    expect(container.querySelectorAll('.aux--command')).toHaveLength(0)
  })

  it('hides empty reasoning placeholders and keeps real thoughts behind a reveal', () => {
    const items: Item[] = [
      turnItem('prompt-1', 1, { role: 'user', text: 'Build a website' }),
      turnItem('reasoning-empty', 1_001, { type: 'reasoning' }),
      turnItem('reasoning-summary', 2_001, {
        type: 'reasoning',
        text: 'Planning manual multi-package checks',
        durationMs: 12_000,
      }),
    ]

    renderCompleted(items)

    expect(screen.queryByText('Thinking')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    const thought = screen.getByRole('button', { name: 'Thought for 12s' })
    const reveal = thought.parentElement?.querySelector('.aux__reveal')
    expect(reveal?.getAttribute('aria-hidden')).toBe('true')
    fireEvent.click(thought)
    expect(reveal?.getAttribute('aria-hidden')).toBe('false')
    expect(screen.getByText('Planning manual multi-package checks')).toBeTruthy()
  })

  describe('a turn the user stopped', () => {
    const stoppedItems: Item[] = [
      {
        id: 'prompt-1',
        turnId: 'turn-1',
        type: 'message',
        role: 'user',
        status: 'completed',
        text: 'Fix the duplicate charge',
        createdAt: 1_000,
      },
      {
        id: 'command-1',
        turnId: 'turn-1',
        type: 'command',
        status: 'completed',
        command: 'pnpm test',
        createdAt: 1_500,
      },
      {
        id: 'command-2',
        turnId: 'turn-1',
        type: 'command',
        status: 'started',
        command: 'pnpm vitest run',
        createdAt: 2_000,
      },
      {
        id: 'answer-1',
        turnId: 'turn-1',
        type: 'message',
        role: 'assistant',
        phase: 'final_answer',
        status: 'started',
        text: 'The handler charges the card before it',
        createdAt: 3_000,
      },
    ]
    const stoppedTiming = {
      'turn-1': { startedAt: 1_000, completedAt: 5_000, interrupted: true as const },
    }

    it('settles with a stopped summary and ends on a stopped marker', () => {
      const { container } = render(
        <Thread
          frameStore={
            new ThreadFrameStore({ ...emptyThread, items: stoppedItems, turnTiming: stoppedTiming })
          }
          onDecide={() => undefined}
          onAnswerUserInput={() => undefined}
        />,
      )

      const summary = screen.getByRole('button', { name: 'Stopped after 4s' })
      expect(summary.getAttribute('aria-expanded')).toBe('false')
      expect(summary.querySelector('.activity__glyph svg')).toBeTruthy()
      expect(screen.queryByText('Worked for 4s')).toBeNull()
      const answer = screen.getByText('The handler charges the card before it')
      const marker = screen.getByText('Stopped by you')
      expect(marker.closest('.reply')).toBe(answer.closest('.reply'))
      expect(container.querySelectorAll('.turn-stopped')).toHaveLength(1)
    })

    it('puts the stopped marker between a settled answer and its actions', () => {
      const settled = stoppedItems.map((item) =>
        item.id === 'answer-1' ? { ...item, status: 'completed' as const } : item,
      )
      const { container } = render(
        <Thread
          frameStore={
            new ThreadFrameStore({ ...emptyThread, items: settled, turnTiming: stoppedTiming })
          }
          onDecide={() => undefined}
          onAnswerUserInput={() => undefined}
        />,
      )

      const reply = container.querySelector('.reply')!
      expect([...reply.children].map((child) => child.className)).toEqual([
        expect.stringContaining('md'),
        'turn-stopped',
        expect.stringContaining('response-actions'),
      ])
    })

    it('does not credit the user with an interruption a restart explains', () => {
      const restart: Item = {
        id: 'error:restart',
        turnId: '',
        type: 'error',
        status: 'completed',
        text: 'Turn interrupted: TasteCode restarted. Send a new message to continue.',
        createdAt: 6_000,
      }
      render(
        <Thread
          frameStore={
            new ThreadFrameStore({
              ...emptyThread,
              items: [...stoppedItems, restart],
              turnTiming: stoppedTiming,
            })
          }
          onDecide={() => undefined}
          onAnswerUserInput={() => undefined}
        />,
      )

      expect(screen.getByRole('button', { name: 'Stopped after 4s' })).toBeTruthy()
      expect(screen.queryByText('Stopped by you')).toBeNull()
    })

    it('marks the prompt when the turn stopped before any output', () => {
      render(
        <Thread
          frameStore={
            new ThreadFrameStore({
              ...emptyThread,
              items: [stoppedItems[0]!],
              turnTiming: stoppedTiming,
            })
          }
          onDecide={() => undefined}
          onAnswerUserInput={() => undefined}
        />,
      )

      const prompt = screen.getByText('Fix the duplicate charge')
      expect(screen.getByText('Stopped by you').closest('.thread__row')).toBe(
        prompt.closest('.thread__row'),
      )
    })
  })

  it('keeps the content mounted while toggling the animated reveal state', () => {
    const items: Item[] = [
      {
        id: 'prompt-1',
        turnId: 'turn-1',
        type: 'message',
        role: 'user',
        status: 'completed',
        text: 'Fix it',
        createdAt: 1,
      },
      {
        id: 'update-1',
        turnId: 'turn-1',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: 'I found the cause.',
        createdAt: 1_001,
      },
      {
        id: 'command-1',
        turnId: 'turn-1',
        type: 'command',
        status: 'completed',
        command: 'pnpm test',
        createdAt: 2_001,
      },
      {
        id: 'answer-1',
        turnId: 'turn-1',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text: 'Fixed.',
        createdAt: 3_001,
      },
    ]
    const { container } = render(
      <Thread
        frameStore={new ThreadFrameStore({ ...emptyThread, items })}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    const disclosure = screen.getByRole('button', { name: 'Worked for 3s' })
    const reveal = container.querySelector('.activity__reveal')
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(reveal?.getAttribute('data-open')).toBe('false')
    expect(reveal?.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelector('.activity__body')).toBeNull()

    fireEvent.click(disclosure)

    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(reveal?.getAttribute('data-open')).toBe('opening')
    expect(reveal?.getAttribute('aria-hidden')).toBe('false')
    expect(container.querySelector('.activity__body')).toBeTruthy()

    if (reveal) {
      fireEvent(
        reveal,
        Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'transform' }),
      )
    }

    expect(reveal?.getAttribute('data-open')).toBe('true')

    fireEvent.click(disclosure)

    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(reveal?.getAttribute('data-open')).toBe('closing')
    expect(reveal?.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelector('.activity__body')).toBeTruthy()

    if (reveal) {
      fireEvent(
        reveal,
        Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'transform' }),
      )
    }

    expect(reveal?.getAttribute('data-open')).toBe('false')
    expect(container.querySelector('.activity__body')).toBeNull()
  })

  it('keeps 300 large tool outputs out of the collapsed DOM and releases opened details', () => {
    const items: Item[] = [turnItem('prompt', 1, { role: 'user', text: 'Inspect the fixture' })]
    for (let index = 0; index < 300; index++) {
      items.push(
        turnItem(`large-tool-${index}`, index + 2, {
          type: 'tool_call',
          text: `fixture.tool\n{"index":${index}}\nlarge-output-${index}:` + 'x'.repeat(128 * 1024),
        }),
      )
    }
    items.push(
      turnItem('answer', 1000, {
        role: 'assistant',
        phase: 'final_answer',
        text: 'Fixture complete.',
      }),
    )
    const { container } = renderCompleted(items)
    // Count the activity itself: this file's virtualizer mock intentionally
    // mounts one wrapper for every transcript index, including grouped items.
    const activity = container.querySelector('.activity')!
    const collapsedNodes = activity.querySelectorAll('*').length
    expect(collapsedNodes).toBeLessThan(200)
    expect(container.textContent!.length).toBeLessThan(2000)
    expect(container.querySelector('.activity__body')).toBeNull()
    expect(previewViewedImage).not.toHaveBeenCalled()

    const disclosure = screen.getByRole('button', { name: /Worked for/ })
    disclosure.focus()
    fireEvent.click(disclosure)
    const reveal = container.querySelector('.activity__reveal')!
    expect(container.querySelectorAll('.tool-detail__output')).toHaveLength(0)
    const rows = container.querySelectorAll<HTMLButtonElement>('.activity__body .aux__row')
    expect(rows).toHaveLength(300)
    fireEvent.click(rows[0]!)
    expect(container.querySelectorAll('.tool-detail__output')).toHaveLength(1)
    expect(container.querySelector('.tool-detail__output')?.textContent).toContain(
      'large-output-0:',
    )
    fireEvent.click(disclosure)
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    expect(reveal.getAttribute('aria-hidden')).toBe('true')
    fireEvent(
      reveal,
      Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'transform' }),
    )
    expect(container.querySelector('.activity__body')).toBeNull()
    expect(activity.querySelectorAll('*').length).toBeLessThanOrEqual(collapsedNodes)
    expect(container.textContent!.length).toBeLessThan(2000)
    expect(document.activeElement).toBe(disclosure)
  })

  it('reads no hidden tool output while the activity opens, closes and reopens', () => {
    const output = (text: string) => JSON.stringify({ content: [{ type: 'text', text }] })
    const items: Item[] = [turnItem('prompt', 1, { role: 'user', text: 'Inspect JSON tools' })]
    for (let index = 0; index < 40; index++) {
      items.push(
        turnItem(`json-tool-${index}`, index + 2, {
          type: 'tool_call',
          text: `fixture.mcp\n{"index":${index}}\n${output(`json-output-${index}:${'y'.repeat(32 * 1024)}`)}`,
        }),
      )
    }
    // Rows persisted in the older inline shape carry no arguments, so only
    // their output can say whether they have anything to open.
    for (let index = 0; index < 10; index++) {
      items.push(
        turnItem(`legacy-tool-${index}`, index + 100, {
          type: 'tool_call',
          text: `grep ${output(`legacy-output-${index}:${'z'.repeat(32 * 1024)}`)}`,
        }),
      )
    }
    items.push(
      turnItem('legacy-empty', 200, {
        type: 'tool_call',
        text: `grep ${output(' '.repeat(32 * 1024))}`,
      }),
      turnItem('answer', 1000, { role: 'assistant', phase: 'final_answer', text: 'Done.' }),
    )
    const parse = vi.spyOn(JSON, 'parse')
    const largeParses = () =>
      parse.mock.calls.filter(([text]) => typeof text === 'string' && text.length > 16 * 1024)
        .length
    try {
      const { container } = renderCompleted(items)
      expect(largeParses()).toBe(0)

      const disclosure = screen.getByRole('button', { name: /Worked for/ })
      const reveal = container.querySelector('.activity__reveal')!
      fireEvent.click(disclosure)
      const rows = () =>
        Array.from(container.querySelectorAll<HTMLButtonElement>('.activity__body .aux__row'))
      expect(rows()).toHaveLength(51)
      expect(rows().filter((row) => row.disabled)).toHaveLength(1)
      // Arguments already make a call openable; each argument-less row reads
      // its output once to decide, and nothing reads it again on re-render.
      expect(largeParses()).toBe(11)

      fireEvent.click(disclosure)
      fireEvent(
        reveal,
        Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'transform' }),
      )
      fireEvent.click(disclosure)
      expect(rows().filter((row) => row.disabled)).toHaveLength(1)
      expect(largeParses()).toBe(11)
      expect(container.querySelector('.tool-detail__output')).toBeNull()

      fireEvent.click(rows()[0]!)
      expect(largeParses()).toBeGreaterThan(11)
      expect(container.querySelector('.tool-detail__output')?.textContent).toContain(
        'json-output-0:',
      )
    } finally {
      parse.mockRestore()
    }
  })

  it('reads an open streaming row output no more often than it renders it', () => {
    const result = (length: number) =>
      `grep ${JSON.stringify({ content: [{ type: 'text', text: `streamed:${'s'.repeat(length)}` }] })}`
    const prompt = turnItem('prompt', 1, { role: 'user', text: 'Search it' })
    const running = (length: number) =>
      turnItem('legacy-live', 2, { type: 'tool_call', status: 'started', text: result(length) })
    const store = new ThreadFrameStore({
      ...emptyThread,
      running: true,
      activeTurn: { id: 'turn-1', startedAt: 1 },
      items: [prompt, running(32 * 1024)],
    })
    const { container } = render(
      <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />,
    )
    fireEvent.click(container.querySelector<HTMLButtonElement>('.activity__summary')!)
    fireEvent.click(container.querySelector<HTMLButtonElement>('.activity__body .aux__row')!)
    expect(container.querySelector('.tool-detail__output')?.textContent).toContain('streamed:')

    const parse = vi.spyOn(JSON, 'parse')
    try {
      for (let update = 1; update <= 3; update++) {
        act(() =>
          store.publish({ ...store.getSnapshot(), items: [prompt, running((32 + update) * 1024)] }),
        )
      }
      // Per update: one read builds the row's detail, one renders the output
      // apart from the arguments. A row without arguments must not add a third.
      expect(
        parse.mock.calls.filter(([text]) => typeof text === 'string' && text.length > 16 * 1024),
      ).toHaveLength(6)
      expect(container.querySelector('.tool-detail__output')?.textContent).toHaveLength(
        'streamed:'.length + 35 * 1024,
      )
    } finally {
      parse.mockRestore()
    }
  })

  it('names the tool and what it acted on, and opens arguments and output apart', () => {
    const { container } = renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Check the page' }),
      turnItem('tool-1', 2, {
        type: 'tool_call',
        text: 'cua_repl.js\n{"code":"await page.screenshot({ path: \'home.png\' })"}\nSaved home.png',
      }),
      turnItem('tool-2', 3, {
        type: 'tool_call',
        text: 'web search\n{"query":"vite hmr css"}',
      }),
      turnItem('tool-3', 4, {
        type: 'tool_call',
        status: 'failed',
        text: 'github.search_issues\n{"query":"is:open"}\nrate limited',
      }),
      // Claude Code's own tool, named like its Read and Glob.
      turnItem('tool-4', 5, {
        type: 'tool_call',
        text: 'Grep\n{"pattern":"focus-ring","path":"apps/web/src"}',
      }),
      // A snake_case search tool reads as the verb alone.
      turnItem('tool-5', 6, {
        type: 'tool_call',
        text: 'codebase_search\n{"query":"focus ring"}',
      }),
      turnItem('answer-1', 7, { role: 'assistant', phase: 'final_answer', text: 'Done.' }),
    ])

    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    // Labels wrap the tool name in <code>, so match on each row's whole text.
    const labels = [...container.querySelectorAll('.activity__body .aux__label')].map(
      (node) => node.textContent,
    )
    expect(labels).toEqual([
      "Used cua_repl.js · await page.screenshot({ path: 'home.png' })",
      'Searched the web for “vite hmr css”',
      'Failed github.search_issues · is:open',
      'Used Grep · apps/web/src',
      'Searched',
    ])
    expect(container.querySelector('code.activity__tool')?.textContent).toBe('cua_repl.js')
    // Each call keeps its arguments and output behind its own reveal.
    expect(container.querySelector('.tool-detail__args')).toBeNull()
    fireEvent.click(container.querySelector<HTMLButtonElement>('.activity__body .aux__row')!)

    const args = container.querySelector('.tool-detail__args')
    expect(args?.textContent).toBe("codeawait page.screenshot({ path: 'home.png' })")
    expect(container.querySelector('.tool-detail__output')?.textContent).toBe('Saved home.png')
    expect(screen.queryByText(/"code"/)).toBeNull()
  })

  it('shows a patch as its diff and counts the files it touched', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,1 +1,1 @@',
      '-old',
      '+new',
      'diff --git a/src/b.ts b/src/b.ts',
      '--- /dev/null',
      '+++ b/src/b.ts',
      '@@ -0,0 +1,2 @@',
      '+one',
      '+two',
    ].join('\n')
    const { container } = renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Edit it' }),
      turnItem('files-1', 2, {
        type: 'file_change',
        path: 'src/a.ts',
        text: diff,
        linesAdded: 3,
        linesRemoved: 1,
      }),
      turnItem('answer-1', 3, { role: 'assistant', phase: 'final_answer', text: 'Edited.' }),
    ])

    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    const row = screen.getByRole('button', { name: /Edited 2 files/ })
    expect(row.querySelector('.aux__stat')?.textContent).toBe('+3−1')
    fireEvent.click(row)
    expect(container.querySelectorAll('.change-detail__files li')).toHaveLength(2)
    expect(container.querySelectorAll('.dline--add')).toHaveLength(3)
    expect(container.querySelectorAll('.dline--del')).toHaveLength(1)
    expect(container.querySelector('.dline--meta')).toBeNull()
  })

  it('names a command without the login shell that wrapped it', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Look' }),
      turnItem('command-1', 2, { type: 'command', command: "/bin/zsh -lc 'cat src/motion.js'" }),
      turnItem('command-2', 3, { type: 'command', command: 'bash -c "pnpm test"', exitCode: 1 }),
      // The joined line quotes POSIX-style, as on Windows: both ways around a quote inside.
      turnItem('command-3', 4, {
        type: 'command',
        command: `/bin/zsh -lc 'rg -n '"'"'focus ring'"'"' src'`,
      }),
      turnItem('command-4', 5, {
        type: 'command',
        command: `/bin/bash -lc "git commit -m \\"fix: don't drop \\$HOME\\""`,
      }),
      turnItem('command-5', 6, {
        type: 'command',
        command: `/bin/zsh -lc 'echo '\\''done'\\'''`,
      }),
      turnItem('answer-1', 7, { role: 'assistant', phase: 'final_answer', text: 'Done.' }),
    ])

    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(screen.getByText('cat src/motion.js')).toBeTruthy()
    expect(screen.getByText('Command failed: pnpm test')).toBeTruthy()
    expect(screen.getByText("rg -n 'focus ring' src")).toBeTruthy()
    expect(screen.getByText(`git commit -m "fix: don't drop $HOME"`)).toBeTruthy()
    expect(screen.getByText("echo 'done'")).toBeTruthy()
  })

  it('names a command without the PowerShell that wrapped it on Windows', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Look' }),
      // As Codex reports it on Windows: the argv joined into one quoted line.
      turnItem('command-1', 2, {
        type: 'command',
        command:
          '"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command \'git diff -- public/index.html\'',
      }),
      turnItem('command-2', 3, {
        type: 'command',
        command:
          'C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe -NoProfile -Command "Get-Content \'a b.txt\'; echo \\"\\$env:PATH\\""',
      }),
      turnItem('command-3', 4, { type: 'command', command: "pwsh -c 'npm test'", exitCode: 1 }),
      // A ' inside a single-quoted payload, quoted POSIX-style both ways.
      turnItem('command-4', 5, {
        type: 'command',
        command: `pwsh.exe -Command ''"'"'{0:N4}'"'"' -f $img.Width; Write-Output '\\''done'\\'''`,
      }),
      turnItem('answer-1', 6, { role: 'assistant', phase: 'final_answer', text: 'Done.' }),
    ])

    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(screen.getByText('git diff -- public/index.html')).toBeTruthy()
    expect(screen.getByText('Get-Content \'a b.txt\'; echo "$env:PATH"')).toBeTruthy()
    expect(screen.getByText('Command failed: npm test')).toBeTruthy()
    expect(screen.getByText("'{0:N4}' -f $img.Width; Write-Output 'done'")).toBeTruthy()
  })

  it('names a command after the cd into its absolute folder', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Look' }),
      turnItem('command-1', 2, {
        type: 'command',
        command: 'cd "E:/work/coffee site" && cat package.json | head -50',
      }),
      turnItem('command-2', 3, { type: 'command', command: 'cd /d C:\\work; dir' }),
      turnItem('command-3', 4, { type: 'command', command: 'cd /srv/app && ls' }),
      turnItem('command-4', 5, { type: 'command', command: 'cd packages/web && pnpm test' }),
      turnItem('command-5', 6, { type: 'command', command: 'cd src' }),
      turnItem('answer-1', 7, { role: 'assistant', phase: 'final_answer', text: 'Done.' }),
    ])

    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(screen.getByText('cat package.json | head -50')).toBeTruthy()
    expect(screen.getByText('dir')).toBeTruthy()
    expect(screen.getByText('ls')).toBeTruthy()
    // A relative cd says where the command runs; a bare cd is the command.
    expect(screen.getByText('cd packages/web && pnpm test')).toBeTruthy()
    expect(screen.getByText('cd src')).toBeTruthy()
  })

  it('counts generated images as generated, not viewed', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Make photos' }),
      turnItem('intro', 2, { role: 'assistant', phase: 'commentary', text: 'Making them.' }),
      turnItem('image-1', 3, { type: 'tool_call', text: 'imageGeneration' }),
      turnItem('image-2', 4, { type: 'tool_call', text: 'imageGeneration' }),
      turnItem('answer-1', 5, { role: 'assistant', phase: 'final_answer', text: 'Done.' }),
    ])

    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(screen.getByRole('button', { name: 'Generated 2 images' })).toBeTruthy()
  })

  it('keeps every line of a command output, including the first', () => {
    const { container } = renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'List it' }),
      turnItem('command-1', 2, {
        type: 'command',
        command: 'ls -la',
        text: 'total 0\ndrwxr-xr-x .',
      }),
      turnItem('answer-1', 3, { role: 'assistant', phase: 'final_answer', text: 'Listed.' }),
    ])

    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    fireEvent.click(screen.getByRole('button', { name: 'ls -la' }))
    expect(container.querySelector('.aux__out')?.textContent).toBe('total 0\ndrwxr-xr-x .')
  })

  it('says the model is thinking between tool calls even without a summary', () => {
    const store = new ThreadFrameStore({
      ...emptyThread,
      running: true,
      activeTurn: { id: 'turn-1', startedAt: 1 },
      items: [
        turnItem('prompt-1', 1, { role: 'user', text: 'Check it' }),
        turnItem('tool-1', 2, { type: 'tool_call', text: 'cua_repl.js\n{"code":"page.title()"}' }),
        turnItem('reasoning-1', 3, { type: 'reasoning', status: 'started' }),
      ],
    })
    const { container } = render(
      <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />,
    )

    expect(container.querySelector('.activity__label')?.textContent).toBe('Thinking')

    act(() =>
      store.publish({
        ...store.getSnapshot(),
        items: [
          ...store.getSnapshot().items.slice(0, -1),
          turnItem('reasoning-1', 3, { type: 'reasoning', status: 'completed' }),
          turnItem('tool-2', 4, {
            type: 'tool_call',
            status: 'started',
            text: 'cua_repl.js\n{"code":"page.click(\'a\')"}',
          }),
        ],
      }),
    )
    expect(container.querySelector('.activity__label')?.textContent).toBe(
      "Using cua_repl.js · page.click('a')",
    )
  })

  it('keeps unphased narration between live tool calls until the turn ends', () => {
    const prompt = turnItem('prompt', 1, { role: 'user', text: 'Build it' })
    const first = turnItem('command-1', 2, { type: 'command', command: 'ls' })
    const update = turnItem('update', 3, { role: 'assistant', text: 'Reading the blueprint.' })
    const second = turnItem('command-2', 4, {
      type: 'command',
      status: 'started',
      command: 'cat blueprint.md',
    })
    const store = new ThreadFrameStore({
      ...emptyThread,
      running: true,
      activeTurn: { id: 'turn-1', startedAt: 1 },
      items: [prompt, first, update, second],
    })
    const view = render(
      <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />,
    )
    const visibleRows = () =>
      [...view.container.querySelectorAll('.thread__row:not(.is-suppressed)')].map((row) =>
        row.getAttribute('data-index'),
      )
    expect(visibleRows()).toEqual(['0', '1', '2', '3'])

    act(() =>
      store.publish({
        ...store.getSnapshot(),
        items: [prompt, first, update, { ...second, status: 'completed' }],
      }),
    )
    expect(visibleRows()).toEqual(['0', '1', '2', '3'])

    act(() => store.publish({ ...store.getSnapshot(), running: false, activeTurn: undefined }))
    expect(visibleRows()).toEqual(['0', '1', '2'])
    expect(screen.getByRole('button', { name: /Worked for/ })).toBeTruthy()
  })

  it('re-measures the virtual row in the commit that moves details in or out of flow', () => {
    const { container } = renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Fix it' }),
      turnItem('command-1', 2, { type: 'command', command: 'pnpm test' }),
      turnItem('answer-1', 3, { role: 'assistant', phase: 'final_answer', text: 'Fixed.' }),
    ])
    const disclosure = screen.getByRole('button', { name: 'Worked for 1s' })
    const row = disclosure.closest<HTMLElement>('.thread__row')
    expect(row?.getAttribute('data-index')).toBe('1')
    const measured = vi.spyOn(row!, 'getBoundingClientRect').mockReturnValue({
      height: 96.4,
    } as DOMRect)

    expect(resizeItem).not.toHaveBeenCalled()
    fireEvent.click(disclosure)
    expect(resizeItem).toHaveBeenCalledTimes(1)
    expect(resizeItem).toHaveBeenCalledWith(1, 96)

    const reveal = container.querySelector('.activity__reveal')
    if (reveal) {
      fireEvent(
        reveal,
        Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'transform' }),
      )
    }
    // Settling into the open state changes nothing the virtualizer must know.
    expect(resizeItem).toHaveBeenCalledTimes(1)

    measured.mockReturnValue({ height: 30 } as DOMRect)
    fireEvent.click(disclosure)
    expect(resizeItem).toHaveBeenCalledTimes(2)
    expect(resizeItem).toHaveBeenLastCalledWith(1, 30)
  })

  it('keeps a reopened command group open when its old close timer expires', () => {
    vi.useFakeTimers()
    try {
      renderCompleted([
        turnItem('prompt', 1, { role: 'user', text: 'Check it' }),
        turnItem('intro', 2, { role: 'assistant', phase: 'commentary', text: 'Checking.' }),
        turnItem('one', 3, { type: 'command', command: 'one' }),
        turnItem('two', 4, { type: 'command', command: 'two' }),
        turnItem('answer', 5, { role: 'assistant', phase: 'final_answer', text: 'Done.' }),
      ])
      fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
      const group = screen.getByRole('button', { name: 'Ran 2 commands' })
      fireEvent.click(group)
      fireEvent.click(group)
      fireEvent.click(group)
      act(() => vi.advanceTimersByTime(200))
      expect(group.getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByRole('button', { name: 'one' })).toBeTruthy()
      fireEvent.click(group)
      act(() => vi.advanceTimersByTime(200))
      expect(screen.queryByRole('button', { name: 'one' })).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('closes immediately when reduced motion is enabled', () => {
    const matchMedia = vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: query === '(prefers-reduced-motion: reduce)',
        }) as MediaQueryList,
    )
    const { container } = renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Fix it' }),
      turnItem('command-1', 2, { type: 'command', command: 'pnpm test' }),
      turnItem('answer-1', 3, {
        role: 'assistant',
        phase: 'final_answer',
        text: 'Fixed.',
      }),
    ])
    const disclosure = screen.getByRole('button', { name: 'Worked for 1s' })
    const reveal = container.querySelector('.activity__reveal')

    fireEvent.click(disclosure)
    fireEvent.click(disclosure)

    expect(reveal?.getAttribute('data-open')).toBe('false')
    matchMedia.mockRestore()
  })

  it('folds interim narration into the completed work disclosure', () => {
    const items: Item[] = [
      turnItem('prompt-1', 1, { role: 'user', text: 'Fix it' }),
      turnItem('update-1', 2, {
        role: 'assistant',
        phase: 'commentary',
        text: 'I found the cause.',
      }),
      turnItem('command-1', 3, { type: 'command', command: 'pnpm test', text: '12 passed' }),
      turnItem('update-2', 4, {
        role: 'assistant',
        phase: 'commentary',
        text: 'The focused test passes.',
      }),
      turnItem('files-1', 5, {
        type: 'file_change',
        path: 'src/chat.ts',
        text: '2 lines added',
      }),
      turnItem('answer-1', 6, {
        role: 'assistant',
        phase: 'final_answer',
        text: 'Fixed.',
      }),
    ]
    renderCompleted(items)

    const disclosure = screen.getByRole('button', { name: 'Worked for 1s' })
    const reveal = disclosure.parentElement?.querySelector('.activity__reveal')
    expect(reveal?.getAttribute('aria-hidden')).toBe('true')
    expect(screen.queryByText('I found the cause.')).toBeNull()
    expect(screen.queryByText('The focused test passes.')).toBeNull()
    expect(screen.getByText('Fixed.').closest('.activity__reveal')).toBeNull()
    fireEvent.click(disclosure)

    const firstNarration = screen.getByText('I found the cause.')
    const command = screen.getByText('pnpm test')
    const secondNarration = screen.getByText('The focused test passes.')
    const file = screen.getByText('Edited src/chat.ts')
    const answer = screen.getByText('Fixed.')
    expect(reveal?.getAttribute('aria-hidden')).toBe('false')
    expect(firstNarration.closest('.activity__reveal')).toBe(reveal)
    expect(secondNarration.closest('.activity__reveal')).toBe(reveal)
    expect(screen.queryByText(/12 passed/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'pnpm test' }))
    expect(screen.getByText(/12 passed/)).toBeTruthy()
    expect(screen.queryByText('2 lines added')).toBeNull()
    const fileDisclosure = screen.getByRole('button', { name: 'Edited src/chat.ts' })
    expect(fileDisclosure.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(fileDisclosure)
    expect(fileDisclosure.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('2 lines added')).toBeTruthy()
    expect(
      firstNarration.compareDocumentPosition(command) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0)
    expect(
      command.compareDocumentPosition(secondNarration) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0)
    expect(
      secondNarration.compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0)
    expect(file.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  })

  it('folds persisted unphased Grok text bursts while keeping the last text visible', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Continue' }),
      turnItem('update-1', 1_001, {
        role: 'assistant',
        text: 'I will inspect the recent work.',
      }),
      turnItem('update-2', 2_001, {
        role: 'assistant',
        text: 'The focused tests pass.',
      }),
      turnItem('answer-1', 3_001, {
        role: 'assistant',
        text: 'Done.',
      }),
    ])

    const disclosure = screen.getByRole('button', { name: 'Worked for 3s' })
    const reveal = disclosure.parentElement?.querySelector('.activity__reveal')
    expect(reveal?.getAttribute('aria-hidden')).toBe('true')
    expect(screen.queryByText('I will inspect the recent work.')).toBeNull()
    expect(screen.queryByText('The focused tests pass.')).toBeNull()
    expect(screen.getByText('Done.').closest('.activity__reveal')).toBeNull()

    fireEvent.click(disclosure)

    expect(screen.getByText('I will inspect the recent work.').closest('.activity__reveal')).toBe(
      reveal,
    )
    expect(screen.getByText('The focused tests pass.').closest('.activity__reveal')).toBe(reveal)
    expect(screen.getByText('Done.').closest('.activity__reveal')).toBeNull()
  })

  it('closes an expanded work batch when the turn finishes and can reveal it again', () => {
    const prompt = turnItem('prompt', 1, { role: 'user', text: 'Check it' })
    const command = turnItem('command', 2, {
      type: 'command',
      status: 'started',
      command: 'pnpm test',
    })
    const store = new ThreadFrameStore({
      ...emptyThread,
      running: true,
      activeTurn: { id: 'turn-1', startedAt: 1 },
      items: [prompt, command],
    })
    const view = render(
      <Thread frameStore={store} onDecide={() => undefined} onAnswerUserInput={() => undefined} />,
    )
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('.activity__summary')!)
    expect(view.container.querySelector('.activity__body')).toBeTruthy()

    act(() =>
      store.publish({
        ...emptyThread,
        items: [
          prompt,
          { ...command, status: 'completed' },
          turnItem('thought', 3, { type: 'reasoning', text: 'The checks passed.' }),
          turnItem('answer', 4, {
            role: 'assistant',
            phase: 'final_answer',
            text: 'All done.',
          }),
        ],
      }),
    )

    const summary = screen.getByRole('button', { name: /Worked for/ })
    expect(summary.getAttribute('aria-expanded')).toBe('false')
    expect(view.container.querySelector('.activity__body')).toBeNull()
    expect(screen.getByText('All done.')).toBeTruthy()
    fireEvent.click(summary)
    // The call and the thought after it are one batch, the thought named by its line.
    fireEvent.click(screen.getByRole('button', { name: 'Ran 1 command' }))
    expect(screen.getByRole('button', { name: 'pnpm test' })).toBeTruthy()
    const thought = screen.getByRole('button', { name: 'The checks passed.' })
    fireEvent.click(thought)
    expect(thought.parentElement?.querySelector('.aux__reveal')?.textContent).toBe(
      'The checks passed.',
    )
    fireEvent.click(summary)
    expect(summary.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText('All done.')).toBeTruthy()
  })

  it('keeps every completed activity kind accessible after replay', () => {
    const items: Item[] = [
      turnItem('prompt-1', 1, { role: 'user', text: 'Build it' }),
      turnItem('reasoning-1', 2, { type: 'reasoning', text: 'Inspecting state' }),
      turnItem('command-1', 3, { type: 'command', command: 'pnpm test' }),
      turnItem('tool-1', 4, { type: 'tool_call', text: 'Searched 4 files' }),
      turnItem('answer-1', 6, {
        role: 'assistant',
        phase: 'final_answer',
        text: 'Built.',
      }),
    ]
    renderCompleted(items.map((entry) => ({ ...entry })))

    expect(screen.queryByRole('button', { name: 'Inspecting state' })).toBeNull()
    expect(screen.getByText('Built.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    // The thought counts for nothing in the summary, but opens with the calls.
    fireEvent.click(screen.getByRole('button', { name: 'Ran 1 command and searched once' }))
    const thought = screen.getByRole('button', { name: 'Inspecting state' })
    expect(thought.parentElement?.querySelector('.aux__reveal')?.getAttribute('aria-hidden')).toBe(
      'true',
    )
    fireEvent.click(thought)
    expect(thought.parentElement?.querySelector('.aux__reveal')?.getAttribute('aria-hidden')).toBe(
      'false',
    )
    expect(screen.getByText('pnpm test')).toBeTruthy()
    expect(screen.getByText('Searched 4 files')).toBeTruthy()
  })

  it('stacks tool categories and keeps each command available on expand', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Check it' }),
      turnItem('reasoning-1', 2, {
        type: 'reasoning',
        text: 'Planning manual multi-package checks',
      }),
      turnItem('read-1', 3, { type: 'tool_call', text: 'read files' }),
      turnItem('command-1', 4, { type: 'command', command: 'git status --short' }),
      turnItem('command-2', 5, { type: 'command', command: 'pnpm test' }),
      turnItem('answer-1', 6, { role: 'assistant', text: 'Done.' }),
    ])

    expect(screen.queryByText('git status --short')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(screen.queryByText('Planning manual multi-package checks')).toBeNull()
    expect(screen.queryByText('git status --short')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Read 1 file and ran 2 commands' }))
    const thought = screen.getByRole('button', { name: 'Planning manual multi-package checks' })
    expect(thought.parentElement?.querySelector('.aux__reveal')?.getAttribute('aria-hidden')).toBe(
      'true',
    )
    const firstCommand = screen.getByText('git status --short')
    expect(firstCommand.closest('.activity__reveal')?.getAttribute('aria-hidden')).toBe('false')
    expect(screen.getByText('pnpm test')).toBeTruthy()
  })

  it('shows a human tool headline instead of dumped JSON payloads', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Look it up' }),
      turnItem('grep-1', 2, {
        type: 'tool_call',
        text: 'grep [ { "type": "content", "content": { "type": "text", "text": "found 29 matches" } } ]\n{ "type": "GrepSearch", "stdout": [60, 119, 140] }',
      }),
      turnItem('read-1', 3, {
        type: 'tool_call',
        text: 'Searched thoughtLabel\nfound 12 matches',
      }),
      turnItem('grep-empty', 4, {
        type: 'tool_call',
        text: 'grep [ { "type": "content", "content": { "type": "text", "text": "" } } ]\n{ "type": "GrepSearch", "stdout": [60, 119] }',
      }),
      turnItem('answer-1', 5, { role: 'assistant', text: 'Done.' }),
    ])

    const stack = screen.getByRole('button', { name: 'Worked for 1s' })
    expect(stack.textContent).not.toMatch(/"type": "content"/)
    fireEvent.click(stack)
    for (const row of document.querySelectorAll<HTMLButtonElement>('.activity__body .aux__row')) {
      if (!row.disabled) fireEvent.click(row)
    }
    expect(screen.queryByText(/"type": "content"/)).toBeNull()
    expect(screen.queryByText(/"type": "GrepSearch"/)).toBeNull()
    expect(screen.getByText('found 29 matches')).toBeTruthy()
    expect(screen.getByText('Searched thoughtLabel')).toBeTruthy()
    expect(screen.getByText('found 12 matches')).toBeTruthy()
  })

  it('hides empty structured output from persisted shell tool rows', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Check it' }),
      turnItem('command-1', 2, {
        type: 'command',
        command: 'git status --short',
        text: 'Bash [ { "type": "content", "content": { "type": "text", "text": "" } } ]\n{ "type": "Bash", "output": [], "exit_code": 0 }',
      }),
      turnItem('answer-1', 3, { role: 'assistant', text: 'Clean.' }),
    ])

    const stack = screen.getByRole('button', { name: 'Worked for 1s' })
    fireEvent.click(stack)
    expect(screen.queryByText(/"type": "content"/)).toBeNull()
    expect(screen.queryByText(/"type": "Bash"/)).toBeNull()
  })

  it('stacks all tool calls across empty reasoning placeholders', () => {
    const { container } = renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Check it' }),
      turnItem('reasoning-1', 2, { type: 'reasoning' }),
      turnItem('files-1', 3, {
        type: 'file_change',
        path: 'src/chat.ts',
        text: '2 files changed',
      }),
      turnItem('reasoning-2', 4, { type: 'reasoning', text: '  ' }),
      turnItem('command-1', 5, { type: 'command', command: 'git status --short' }),
      turnItem('reasoning-3', 6, { type: 'reasoning' }),
      turnItem('read-1', 7, { type: 'tool_call', text: 'read files' }),
      turnItem('answer-1', 8, { role: 'assistant', text: 'Done.' }),
    ])

    expect(container.querySelectorAll('.activity')).toHaveLength(1)
    expect(screen.queryByText('Thinking')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Worked for 1s' }))

    expect(screen.getByText('Edited src/chat.ts')).toBeTruthy()
    expect(screen.getByText('git status --short')).toBeTruthy()
    expect(screen.getByText('read files')).toBeTruthy()
  })

  it('renders sequential image inspections clearly after replay', () => {
    const { container } = renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Review the layouts' }),
      turnItem('image-1', 2, { type: 'tool_call', text: 'image view\ndesktop.png' }),
      turnItem('image-2', 3, { type: 'tool_call', text: 'image view\nmobile.png' }),
      turnItem('image-3', 4, {
        type: 'tool_call',
        status: 'failed',
        text: 'image view\nbroken.png',
      }),
      turnItem('answer-1', 5, {
        role: 'assistant',
        phase: 'final_answer',
        text: 'Reviewed.',
      }),
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Worked for 1s' }))
    expect(screen.getAllByText('Viewed image')).toHaveLength(2)
    expect(screen.getByText('Could not view image')).toBeTruthy()
    expect(screen.queryByText('desktop.png')).toBeNull()
    for (const row of container.querySelectorAll<HTMLButtonElement>('.activity__body .aux__row')) {
      fireEvent.click(row)
    }
    expect(screen.getByText('desktop.png')).toBeTruthy()
    expect(screen.getByText('mobile.png')).toBeTruthy()
    expect(screen.getByText('broken.png')).toBeTruthy()
    expect(screen.queryByText('[imageView]')).toBeNull()
    expect(
      container.querySelectorAll('.activity__body .aux__glyph .tabler-icon-library-photo'),
    ).toHaveLength(3)
  })

  it('shows sent image attachments above the user message', async () => {
    const path = '/tmp/TasteCode/pasted-files/uuid-reference.png'
    previewViewedImage.mockResolvedValueOnce({
      path,
      name: 'uuid-reference.png',
      mediaType: 'image',
      previewUrl: 'tastecode-attachment://preview/full',
      thumbnailUrl: 'tastecode-attachment://preview/thumb?thumbnail=1',
    })
    const { container } = renderCompleted([
      turnItem('prompt-1', 1, {
        role: 'user',
        text: 'Use this reference',
        attachments: [path, '/work/notes.txt'],
      }),
    ])

    const image = await screen.findByRole('img', { name: 'Preview of uuid-reference.png' })
    const attachments = container.querySelector('.said__attachments')
    const text = screen.getByText('Use this reference')
    if (!attachments) throw new Error('sent attachment preview was not rendered')
    expect(previewViewedImage).toHaveBeenCalledWith(path)
    expect(attachments.contains(image)).toBe(true)
    expect(
      attachments.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(container.querySelectorAll('.viewed-image-preview--message')).toHaveLength(1)
  })

  it('finishes a sent image preview after the Strict Mode effect replay', async () => {
    const path = '/tmp/TasteCode/pasted-files/strict-reference.png'
    previewViewedImage.mockResolvedValue({
      path,
      name: 'strict-reference.png',
      mediaType: 'image',
      previewUrl: 'tastecode-attachment://preview/strict',
    })

    render(
      <StrictMode>
        <Thread
          frameStore={
            new ThreadFrameStore({
              ...emptyThread,
              items: [
                turnItem('prompt-1', 1, {
                  role: 'user',
                  text: 'Strict preview',
                  attachments: [path],
                }),
              ],
            })
          }
          onDecide={() => undefined}
          onAnswerUserInput={() => undefined}
        />
      </StrictMode>,
    )

    expect(await screen.findByRole('img', { name: 'Preview of strict-reference.png' })).toBeTruthy()
    expect(previewViewedImage).toHaveBeenCalled()
  })

  it('finishes a missing sent image preview with an unavailable state', async () => {
    const path = '/tmp/TasteCode/pasted-files/missing-reference.png'
    previewViewedImage.mockResolvedValueOnce(undefined)

    renderCompleted([
      turnItem('prompt-1', 1, {
        role: 'user',
        text: 'Missing preview',
        attachments: [path],
      }),
    ])

    expect(
      await screen.findByRole('status', { name: 'Preview unavailable for missing-reference.png' }),
    ).toBeTruthy()
    expect(screen.getByText('missing-reference.png')).toBeTruthy()
  })

  it('finishes a rejected sent image preview after showing its loading state', async () => {
    const path = '/tmp/TasteCode/pasted-files/rejected-reference.png'
    let rejectPreview!: () => void
    previewViewedImage.mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectPreview = () => reject(new Error('preview failed'))
      }),
    )

    renderCompleted([
      turnItem('prompt-1', 1, {
        role: 'user',
        text: 'Rejected preview',
        attachments: [path],
      }),
    ])

    expect(screen.getByRole('status', { name: 'Loading preview of rejected-reference.png' }))
    await act(async () => rejectPreview())
    expect(
      await screen.findByRole('status', { name: 'Preview unavailable for rejected-reference.png' }),
    ).toBeTruthy()
  })

  it('shows a safe image preview when completed work is revealed', async () => {
    previewViewedImage.mockResolvedValueOnce({
      path: '/tmp/TasteCode/pasted-files/uuid-layout.png',
      name: 'uuid-layout.png',
      mediaType: 'image',
      previewUrl: 'tastecode-attachment://preview/full',
      thumbnailUrl: 'tastecode-attachment://preview/thumb?thumbnail=1',
    })
    render(
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items: [
              turnItem('prompt-1', 1, { role: 'user', text: 'Review it' }),
              turnItem('image-1', 2, {
                type: 'tool_call',
                text: 'image view\nuuid-layout.png',
              }),
              turnItem('answer-1', 3, { role: 'assistant', text: 'Reviewed.' }),
            ],
          })
        }
        projectPath="/work/site"
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Worked for 1s' }))
    fireEvent.click(screen.getByRole('button', { name: 'Viewed image' }))

    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'Preview of uuid-layout.png' })).toBeTruthy(),
    )
    expect(previewViewedImage).toHaveBeenCalledWith('uuid-layout.png')
    expect(screen.getByRole('button', { name: 'Open preview of uuid-layout.png' })).toBeTruthy()
  })

  const layoutPreview = {
    path: '/tmp/TasteCode/pasted-files/uuid-layout.png',
    name: 'uuid-layout.png',
    mediaType: 'image',
    previewUrl: 'tastecode-attachment://preview/full',
  }

  function revealImageView() {
    const { container } = renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Review it' }),
      turnItem('image-1', 2, { type: 'tool_call', text: 'image view\nuuid-layout.png' }),
      turnItem('answer-1', 3, { role: 'assistant', text: 'Reviewed.' }),
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 1s' }))
    fireEvent.click(screen.getByRole('button', { name: 'Viewed image' }))
    return container
  }

  it('reveals a loading image in the frame the image will fill', async () => {
    // The reveal is measured in the commit that opens it. A short text box
    // swapped for the image a frame later resized it mid-wipe.
    let resolvePreview!: (preview: unknown) => void
    previewViewedImage.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePreview = resolve
      }),
    )
    const container = revealImageView()

    const loading = screen.getByRole('status', { name: 'Loading preview of uuid-layout.png' })
    expect(loading.classList.contains('viewed-image-preview')).toBe(true)
    expect(loading.querySelector('.viewed-image-preview__placeholder')).toBeTruthy()
    expect(loading.querySelector('.viewed-image-preview__name')?.textContent).toBe(
      'uuid-layout.png',
    )
    expect(container.querySelector('.aux__reveal .aux__out')).toBeNull()

    await act(async () => resolvePreview(layoutPreview))

    expect(screen.getByRole('img', { name: 'Preview of uuid-layout.png' })).toBeTruthy()
  })

  it('keeps the image frame when a revealed preview is unavailable', async () => {
    const container = revealImageView()

    expect(
      await screen.findByRole('status', { name: 'Preview unavailable for uuid-layout.png' }),
    ).toBeTruthy()
    expect(screen.getByText('Preview unavailable')).toBeTruthy()
    expect(container.querySelector('.aux__reveal .aux__out')).toBeNull()
  })

  it('shows an image previewed earlier in the first frame of its reveal', () => {
    knownViewedImagePreview.mockReturnValue(layoutPreview)
    previewViewedImage.mockReturnValue(new Promise(() => undefined))

    revealImageView()

    expect(screen.getByRole('img', { name: 'Preview of uuid-layout.png' })).toBeTruthy()
    expect(screen.queryByRole('status', { name: /uuid-layout\.png/ })).toBeNull()
  })

  it('does not claim an interrupted image inspection completed', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Review the layout' }),
      turnItem('image-1', 2, {
        type: 'tool_call',
        status: 'started',
        text: 'image view\ndesktop.png',
      }),
    ])

    expect(screen.getByRole('button', { name: 'Image inspection interrupted' })).toBeTruthy()
    expect(screen.queryByText('Viewed image')).toBeNull()
  })

  it('shows work the user stopped as interrupted, not failed or still running', () => {
    // How the server closes a stopped turn's open work: still `started`.
    const { container } = renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Make the hero and run the tests' }),
      turnItem('image-1', 2, { type: 'tool_call', status: 'started', text: 'image generation' }),
      turnItem('command-1', 3, { type: 'command', status: 'started', command: 'npm test' }),
    ])

    fireEvent.click(screen.getByRole('button', { name: /Worked for|Stopped after|Ran|Generat/ }))
    expect(screen.getByRole('button', { name: 'Image generation interrupted' })).toBeTruthy()
    expect(screen.getByText('Command interrupted: npm test')).toBeTruthy()
    expect(screen.queryByText('Could not generate an image')).toBeNull()
    expect(screen.queryByText(/Command failed/)).toBeNull()
    expect(container.querySelectorAll('.aux--live')).toHaveLength(0)
    // Nothing still spins next to "interrupted".
    expect(container.querySelectorAll('.aux__row .spinner')).toHaveLength(0)
  })

  it('keeps image inspection status honest live and after replay', () => {
    const startedImage = turnItem('image-1', 2, {
      type: 'tool_call',
      status: 'started',
      text: 'image view\ndesktop.png',
    })
    const completedImage = { ...startedImage, status: 'completed' as const }
    const failedImage = { ...startedImage, status: 'failed' as const }
    const view = (image: Item) => (
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items: [image],
            running: true,
            activeTurn: { id: 'turn-1', startedAt: 1 },
          })
        }
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />
    )

    const rendered = render(view(startedImage))
    const stack = rendered.container.querySelector('.activity')
    expect(screen.getByRole('button', { name: 'Viewing image' })).toBeTruthy()
    expect(rendered.container.querySelector('[data-index="0"]')?.className).not.toContain(
      'is-suppressed',
    )
    expect(screen.queryByRole('button', { name: 'Image inspection interrupted' })).toBeNull()
    expect(rendered.container.querySelectorAll('.aux--live')).toHaveLength(0)

    rendered.rerender(view(completedImage))
    expect(rendered.container.querySelector('.activity')).toBe(stack)
    expect(rendered.container.querySelector('[data-index="0"]')?.className).not.toContain(
      'is-suppressed',
    )
    expect(screen.getByRole('button', { name: 'Viewed image' })).toBeTruthy()
    expect(rendered.container.querySelectorAll('.aux--live')).toHaveLength(0)

    rendered.rerender(view(failedImage))
    expect(rendered.container.querySelector('.activity')).toBe(stack)
    expect(screen.getByRole('button', { name: 'Could not view image' })).toBeTruthy()
    expect(rendered.container.querySelectorAll('.aux--live')).toHaveLength(0)

    rendered.unmount()
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Review the layout' }),
      completedImage,
      turnItem('answer-1', 3, { role: 'assistant', text: 'Reviewed.' }),
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Worked for 1s' }))
    expect(screen.getByText('Viewed image')).toBeTruthy()
  })

  it('names context compaction while running and after replay', () => {
    const startedCompaction = turnItem('compaction-1', 2, {
      type: 'tool_call',
      status: 'started',
      text: 'context compaction',
    })

    expect(workLabel([startedCompaction], 'turn-1', false)).toBe('Compacting context window…')

    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Continue' }),
      { ...startedCompaction, status: 'completed' },
      turnItem('answer-1', 3, { role: 'assistant', text: 'Done.' }),
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Worked for 1s' }))
    expect(screen.getAllByText('Compacted context window')).toHaveLength(1)
    expect(screen.queryByText('context compaction')).toBeNull()
    expect(screen.queryByText('[contextCompaction]')).toBeNull()
  })

  it('does not repeat identical file path and output details', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Fix it' }),
      turnItem('files-1', 2, {
        type: 'file_change',
        path: 'src/chat.ts',
        text: 'src/chat.ts',
      }),
      turnItem('answer-1', 3, { role: 'assistant', text: 'Fixed.' }),
    ])

    fireEvent.click(screen.getByRole('button', { name: 'Worked for 1s' }))
    expect(screen.getByText('Edited src/chat.ts')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edited src/chat.ts' })).toHaveProperty(
      'disabled',
      true,
    )
  })

  it('shows response actions only on the explicit final answer', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Fix it' }),
      turnItem('update-1', 2, {
        role: 'assistant',
        phase: 'commentary',
        text: 'Checking.',
      }),
      turnItem('answer-1', 3, {
        role: 'assistant',
        phase: 'final_answer',
        text: 'Fixed.',
      }),
    ])

    expect(screen.getAllByRole('button', { name: 'Copy response' })).toHaveLength(1)
  })

  it('keeps one copy action at the end of persisted Design history', () => {
    renderCompleted([
      turnItem('prompt-1', 1, { role: 'user', text: 'Design a site' }),
      turnItem('design-activity-1', 2, { type: 'tool_call', text: 'design:brief' }),
      turnItem('design-note-first', 3, {
        role: 'assistant',
        text: 'I have a few questions before designing.',
      }),
      turnItem('design-activity-2', 4, {
        turnId: 'turn-2',
        type: 'tool_call',
        text: 'design:brand',
      }),
      turnItem('design-note-second', 5, {
        turnId: 'turn-2',
        role: 'assistant',
        text: 'Brief locked in. Starting the design.',
      }),
      turnItem('design-complete-old', 6, {
        turnId: 'turn-3',
        role: 'assistant',
        text: 'Website built. Preview ready.',
      }),
    ])

    expect(screen.getAllByRole('button', { name: 'Copy response' })).toHaveLength(1)
    expect(
      screen
        .getByText('Website built. Preview ready.')
        .closest('.reply')
        ?.querySelector('[aria-label="Copy response"]'),
    ).toBeTruthy()
  })

  it('puts the turn revert beside the completed response', () => {
    const onRevertCheckpoint = vi.fn()
    const checkpoint = { id: 9, seq: 1, label: 'Fix it', createdAt: 1 }
    render(
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items: [
              turnItem('local:prompt-1', 1, { role: 'user', text: 'Fix it' }),
              turnItem('answer-1', 2, {
                role: 'assistant',
                phase: 'final_answer',
                text: 'Fixed.',
              }),
            ],
          })
        }
        checkpoints={[checkpoint]}
        onRevertCheckpoint={onRevertCheckpoint}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    const restore = screen.getByRole('button', { name: 'Restore to before this turn' })
    // The checkpoint predates the prompt; restoring also removes this reply.
    expect(restore.title).toBe('Restore to before this turn')
    // A history clock, not the circular arrow that reads as "regenerate".
    expect(restore.querySelector('.tabler-icon-history')).toBeTruthy()
    expect(restore.querySelector('.tabler-icon-rotate')).toBeNull()
    fireEvent.click(restore)
    expect(onRevertCheckpoint).toHaveBeenCalledWith(checkpoint)
  })

  it('hides work when stopping and keeps checkpoints hidden until the turn ends', () => {
    const checkpoint = { id: 9, seq: 1, label: 'Fix it', createdAt: 1 }
    const store = new ThreadFrameStore({
      ...emptyThread,
      items: [
        turnItem('local:prompt-1', 1, { role: 'user', text: 'Fix it' }),
        turnItem('answer-1', 2, { role: 'assistant', text: 'Fixed.' }),
      ],
      running: true,
      activeTurn: { id: 'turn-2', startedAt: 3 },
    })
    const props = {
      frameStore: store,
      checkpoints: [checkpoint],
      onRevertCheckpoint: vi.fn(),
      onDecide: () => undefined,
      onAnswerUserInput: () => undefined,
    }
    const view = render(<Thread {...props} />)
    expect(view.container.querySelector('.activity--working')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Restore to before this turn' })).toBeNull()

    view.rerender(<Thread {...props} stopping />)

    expect(view.container.querySelector('.activity--working')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Restore to before this turn' })).toBeNull()

    act(() => store.publish({ ...store.getSnapshot(), running: false, activeTurn: undefined }))

    fireEvent.click(screen.getByRole('button', { name: 'Restore to before this turn' }))
    expect(props.onRevertCheckpoint).toHaveBeenCalledWith(checkpoint)
  })

  it('keeps completed response actions visible while a later turn is running', () => {
    render(
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items: [
              turnItem('prompt-1', 1, { role: 'user', text: 'Start designing' }),
              turnItem('answer-1', 2, {
                role: 'assistant',
                phase: 'final_answer',
                text: 'Got it, thanks.',
              }),
              turnItem('work-2', 3, {
                turnId: 'turn-2',
                type: 'tool_call',
                status: 'started',
                text: 'design:brief',
              }),
            ],
            running: true,
            activeTurn: { id: 'turn-2', startedAt: 3 },
          })
        }
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    expect(screen.getByRole('button', { name: 'Copy response' })).toBeTruthy()
  })
})

describe('collapsed row disclosure', () => {
  it('reveals a tool row through the animated disclosure', () => {
    const items: Item[] = [
      {
        id: 'prompt-1',
        turnId: 'turn-1',
        type: 'message',
        role: 'user',
        status: 'completed',
        text: 'Fix it',
        createdAt: 1,
      },
      {
        id: 'command-1',
        turnId: 'turn-1',
        type: 'command',
        status: 'completed',
        command: 'pnpm test',
        text: '1 failed, 12 passed',
        createdAt: 2_001,
      },
    ]
    const { container } = render(
      <Thread
        frameStore={new ThreadFrameStore({ ...emptyThread, items })}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    // A lone call is its own row rather than a batch of one.
    const command = screen.getByRole('button', { name: 'Ran pnpm test' })
    const reveal = container.querySelector('.aux__reveal')
    expect(container.querySelector('.activity__reveal')).toBeNull()
    expect(command.getAttribute('aria-expanded')).toBe('false')
    expect(reveal?.getAttribute('data-open')).toBe('false')
    expect(reveal?.hasAttribute('inert')).toBe(true)
    expect(screen.queryByText('1 failed, 12 passed')).toBeNull()

    fireEvent.click(command)

    expect(command.getAttribute('aria-expanded')).toBe('true')
    expect(reveal?.getAttribute('data-open')).toBe('opening')
    expect(reveal?.hasAttribute('inert')).toBe(false)
    expect(screen.getByText('1 failed, 12 passed')).toBeTruthy()
  })
})

describe('thread error surface', () => {
  it('keeps errors out of the transcript when the composer shows them', () => {
    const items: Item[] = [
      turnItem('error-1', 1, { type: 'error', text: 'Request failed' }),
      turnItem('answer-1', 2, { role: 'assistant', text: 'Existing reply' }),
    ]
    render(
      <Thread
        frameStore={new ThreadFrameStore({ ...emptyThread, items })}
        errorsInComposer
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )
    expect(screen.queryByText('Request failed')).toBeNull()
    expect(screen.getByText('Existing reply')).toBeTruthy()
  })

  it('states the failure as text instead of a collapsible tool row', () => {
    const items: Item[] = [
      {
        id: 'error-1',
        turnId: 'turn-1',
        type: 'error',
        status: 'completed',
        text: 'Turn interrupted: TasteCode restarted. Send a new message to continue.',
        createdAt: 1,
      },
    ]
    const { container } = render(
      <Thread
        frameStore={new ThreadFrameStore({ ...emptyThread, items })}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    // A thread-level failure is a statement: the alert and the reason, not an
    // operational row with a disclosure affordance.
    expect(container.querySelector('.turn-error__text')?.textContent).toBe(
      'Turn interrupted: TasteCode restarted. Send a new message to continue.',
    )
    expect(screen.queryByRole('button')).toBeNull()
    expect(container.querySelector('.aux')).toBeNull()
  })
})

describe('thread message actions', () => {
  it('copies the user prompt through the platform bridge', async () => {
    render(
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items: [
              {
                id: 'prompt-1',
                turnId: 'turn-1',
                type: 'message',
                role: 'user',
                status: 'completed',
                text: 'Keep my exact prompt',
                createdAt: 1,
              },
            ],
          })
        }
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    const copyButton = screen.getByRole('button', { name: 'Copy prompt' })
    const layers = copyButton.querySelectorAll('.icon-morph__layer')
    expect(layers).toHaveLength(3)
    expect(layers[0]?.hasAttribute('data-active')).toBe(true)

    fireEvent.click(copyButton)
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith('Keep my exact prompt'))
    await waitFor(() => expect(layers[1]?.hasAttribute('data-active')).toBe(true))
  })

  it('copies a prompt of page comments as the comments alone', async () => {
    const text = browserCommentBlock({
      id: 'c1',
      comment: 'Make this smaller',
      title: 'Coffee',
      url: 'http://127.0.0.1:6445/',
      selector: 'h1',
      text: 'Coffee',
    })
    render(
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items: [
              {
                id: 'prompt-1',
                turnId: 'turn-1',
                type: 'message',
                role: 'user',
                status: 'completed',
                text,
                createdAt: 1,
              },
            ],
          })
        }
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }))
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith('Make this smaller'))
  })

  it('shows visible accessible feedback when copying fails', async () => {
    writeClipboardText.mockRejectedValueOnce(new Error('Invalid clipboard text'))
    render(
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items: [
              {
                id: 'prompt-1',
                turnId: 'turn-1',
                type: 'message',
                role: 'user',
                status: 'completed',
                text: 'A prompt too large for the clipboard bridge',
                createdAt: 1,
              },
            ],
          })
        }
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Copy failed')
    expect(screen.getByRole('button', { name: 'Copy prompt' }).getAttribute('title')).toBe(
      'Copy failed — click to retry',
    )
  })

  it('sends a previous prompt back to the composer for editing', () => {
    const onEditMessage = vi.fn()
    render(
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items: [
              {
                id: 'prompt-1',
                turnId: 'turn-1',
                type: 'message',
                role: 'user',
                status: 'completed',
                text: 'Revise this prompt',
                attachments: ['/images/shot.png'],
                createdAt: 1,
              },
            ],
          })
        }
        onEditMessage={onEditMessage}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Edit as new prompt' }))
    expect(onEditMessage).toHaveBeenCalledWith('Revise this prompt', ['/images/shot.png'])
  })

  it('opens the checkpoint attached to that exact prompt', () => {
    const onRevertCheckpoint = vi.fn()
    const checkpoint = {
      id: 7,
      seq: 1,
      label: 'Undo this turn',
      createdAt: 150,
    }
    render(
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items: [
              {
                id: 'local:prompt-1',
                turnId: 'turn-1',
                type: 'message',
                role: 'user',
                status: 'completed',
                text: 'Undo this turn',
                createdAt: 100,
              },
            ],
          })
        }
        checkpoints={[checkpoint]}
        onRevertCheckpoint={onRevertCheckpoint}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    const restore = screen.getByRole('button', { name: 'Restore to before this prompt' })
    expect(restore.title).toBe('Restore to before this prompt')
    expect(restore.querySelector('.tabler-icon-history')).toBeTruthy()
    fireEvent.click(restore)
    expect(onRevertCheckpoint).toHaveBeenCalledWith(checkpoint)
  })

  it('opens the truncated checkpoint attached to a long prompt', () => {
    const onRevertCheckpoint = vi.fn()
    const prompt = `  ${'Restore this long prompt exactly. '.repeat(3)}  `
    const checkpoint = {
      id: 8,
      seq: 2,
      label: prompt.trim().slice(0, 60),
      createdAt: 150,
    }
    render(
      <Thread
        frameStore={
          new ThreadFrameStore({
            ...emptyThread,
            items: [
              {
                id: 'local:prompt-2',
                turnId: 'turn-2',
                type: 'message',
                role: 'user',
                status: 'completed',
                text: prompt,
                createdAt: 100,
              },
            ],
          })
        }
        checkpoints={[checkpoint]}
        onRevertCheckpoint={onRevertCheckpoint}
        onDecide={() => undefined}
        onAnswerUserInput={() => undefined}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Restore to before this prompt' }))
    expect(onRevertCheckpoint).toHaveBeenCalledWith(checkpoint)
  })
})

describe('long chat paging cost', () => {
  it('formats every reply time without building a formatter per row', () => {
    const localeTime = vi.spyOn(Date.prototype, 'toLocaleTimeString')
    const items: Item[] = []
    for (let turn = 0; turn < 40; turn++) {
      const createdAt = Date.UTC(2026, 9, 14, 8, turn)
      items.push(
        turnItem(`prompt-${turn}`, createdAt, {
          turnId: `turn-${turn}`,
          role: 'user',
          text: 'Next',
        }),
        turnItem(`answer-${turn}`, createdAt + 1, {
          turnId: `turn-${turn}`,
          role: 'assistant',
          phase: 'final_answer',
          text: `Answer ${turn}`,
        }),
      )
    }
    const view = renderCompleted(items)

    const times = [...view.container.querySelectorAll('.response-actions time')]
    expect(times).toHaveLength(40)
    const expected = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
    expect(times[7]?.textContent).toBe(expected.format(Date.UTC(2026, 9, 14, 8, 7) + 1))
    expect(localeTime).not.toHaveBeenCalled()
    localeTime.mockRestore()
  })
})
