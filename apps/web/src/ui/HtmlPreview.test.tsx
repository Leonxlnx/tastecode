// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Item } from '@harness/contracts'
import type { Transport } from '../transport.js'
import { ThreadFrameStore } from '../thread-frame-store.js'
import { emptyThread } from '../thread-store.js'
import { Thread } from './Thread.js'

vi.mock('../bridge.js', () => ({
  canPreviewViewedImages: false,
  knownViewedImagePreview: () => undefined,
  previewViewedImage: async () => undefined,
  revealPath: async () => undefined,
  writeClipboardText: async () => undefined,
}))

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 72 })),
    getTotalSize: () => count * 72,
    measureElement: () => undefined,
    indexFromElement: (node: Element) => Number(node.getAttribute('data-index')),
    resizeItem: () => undefined,
    measurementsCache: [],
    getOffsetForIndex: () => [0],
    scrollToIndex: () => undefined,
  }),
}))

afterEach(cleanup)

const PAGE = '/tmp/scratch/iterations.html'
const URL = 'http://127.0.0.1:4311/html-preview/abc/iterations.html'

function item(id: string, fields: Partial<Item>): Item {
  return { id, turnId: 'turn-1', type: 'message', status: 'completed', createdAt: 1, ...fields }
}

function renderThread(items: Item[], open = vi.fn(async () => ({ url: URL }))) {
  const transport = { request: open } as unknown as Transport
  const view = render(
    <Thread
      frameStore={new ThreadFrameStore({ ...emptyThread, items })}
      transport={transport}
      threadId="thread-1"
      onDecide={() => undefined}
      onAnswerUserInput={() => undefined}
    />,
  )
  return { ...view, open }
}

const shown = (status: Item['status'] = 'completed', output = 'Shown in the chat.') =>
  item('show', {
    type: 'tool_call',
    status,
    text: `mcp__tastecode__show_html\n{"path":"${PAGE}","title":"Five directions"}\n${output}`,
    createdAt: 3,
  })

describe('HTML preview in the thread', () => {
  it('shows the page as its own row next to the folded work, sandboxed', async () => {
    const { container, open } = renderThread([
      item('prompt', { role: 'user', text: 'Five iterations' }),
      item('cmd', { type: 'command', command: 'ls', createdAt: 2 }),
      shown(),
      item('answer', { role: 'assistant', text: 'Here they are.', createdAt: 4 }),
    ])

    const frame = await waitFor(() => {
      const found = container.querySelector<HTMLIFrameElement>('iframe.html-preview__frame')
      expect(found).not.toBeNull()
      return found!
    })
    expect(open).toHaveBeenCalledWith('htmlPreview.open', { threadId: 'thread-1', path: PAGE })
    expect(frame.getAttribute('src')).toBe(URL)
    expect(frame.getAttribute('sandbox')).toContain('allow-scripts')
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin')
    expect(screen.getByText('Five directions')).toBeTruthy()
    // The page is not one of the folded work rows.
    expect(container.querySelector('.activity .html-preview')).toBeNull()
  })

  it('opens full size, zooms, and closes on Escape', async () => {
    const { container } = renderThread([
      item('prompt', { role: 'user', text: 'Show it' }),
      shown(),
      item('answer', { role: 'assistant', text: 'Done.', createdAt: 4 }),
    ])
    fireEvent.click(await screen.findByRole('button', { name: 'Open full size' }))
    const dialog = screen.getByRole('dialog', { name: 'Preview Five directions' })
    expect(dialog.querySelector('iframe')?.getAttribute('src')).toBe(URL)
    fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }))
    expect(screen.getByRole('button', { name: /Zoom 75%/ })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.ownerDocument.querySelector('.html-preview-dialog')).toBeNull()
  })

  it('says why when the tool refused the page', async () => {
    renderThread([
      item('prompt', { role: 'user', text: 'Show it' }),
      shown('failed', 'No file at /tmp/scratch/iterations.html.'),
    ])
    expect(await screen.findByText('No file at /tmp/scratch/iterations.html.')).toBeTruthy()
  })
})
