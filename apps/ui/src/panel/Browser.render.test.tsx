// @vitest-environment happy-dom
import type { HostMessage } from '@yolren/contracts'
import { act, Profiler, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setCurrentChat } from '../chat/store'
import { BrowserPane } from './Browser'

// The Browser beside a chat that streams: the real chat store, fed as the host feeds it.
const wire = vi.hoisted(() => ({ listeners: new Set<(message: unknown) => void>() }))
vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    send: () => undefined,
    on: (listener: (message: unknown) => void) => {
      wire.listeners.add(listener)
      return () => wire.listeners.delete(listener)
    },
  },
  listPorts: async () => [],
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./parts', () => ({
  Tool: ({
    label,
    onClick,
    children,
  }: {
    label: string
    onClick: () => void
    children: ReactNode
  }) => (
    <button aria-label={label} onClick={onClick}>
      {children}
    </button>
  ),
  Empty: ({ title }: { title: string }) => <p>{title}</p>,
}))
vi.mock('./AgentBrowser', async (original) => ({
  ...(await original<typeof import('./AgentBrowser')>()),
  useAgentBrowser: () => ({ use: null, stop: () => {} }),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const hear = (message: unknown) => {
  for (const listener of wire.listeners) listener(message as HostMessage)
}

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the Browser beside a chat that streams', () => {
  it('does not re-render on each streamed batch', async () => {
    let renders = 0
    await act(async () => {
      hear({
        type: 'chat.history',
        chat: 'c1',
        items: [],
        info: { since: 0, doing: '', can: { images: true } },
      })
      setCurrentChat('c1')
    })
    await act(async () =>
      root.render(
        <Profiler id="pane" onRender={() => renders++}>
          <BrowserPane active />
        </Profiler>,
      ),
    )
    renders = 0
    for (let n = 0; n < 50; n++) {
      await act(async () =>
        hear({
          type: 'chat.events',
          chat: 'c1',
          events: [{ item: { id: 'reply', kind: 'text', text: `word ${n}` } }],
        }),
      )
    }
    expect(renders).toBeLessThanOrEqual(1)
  })

  it('still follows the chat when its agent stops taking pictures', async () => {
    await act(async () => {
      hear({ type: 'chat.history', chat: 'c2', items: [], info: { since: 0, doing: '' } })
      setCurrentChat('c2')
    })
    let renders = 0
    await act(async () =>
      root.render(
        <Profiler id="pane" onRender={() => renders++}>
          <BrowserPane active />
        </Profiler>,
      ),
    )
    renders = 0
    await act(async () =>
      hear({ type: 'chat.events', chat: 'c2', events: [{ info: { can: { images: false } } }] }),
    )
    expect(renders).toBe(1)
  })
})
