// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatInfo, ClientMessage, HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const wire = vi.hoisted(() => ({
  sent: [] as unknown[],
  heard: new Set<(message: unknown) => void>(),
}))
vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    send: (message: unknown) => wire.sent.push(message),
    on: (listener: (message: unknown) => void) => {
      wire.heard.add(listener)
      return () => wire.heard.delete(listener)
    },
  },
  request: vi.fn(),
}))

const { Nothing } = await import('./Nothing')
const { useChat } = await import('./store')

function Column() {
  const data = useChat('c1')
  return data.items.length === 0 ? <Nothing chat="c1" data={data} /> : <p>rows</p>
}

const tell = (over: Partial<Extract<HostMessage, { type: 'chat.history' }>>) =>
  act(() =>
    wire.heard.forEach((hear) =>
      hear({
        type: 'chat.history',
        chat: 'c1',
        items: [],
        info: { turns: 0 } as ChatInfo,
        ...over,
      } satisfies HostMessage),
    ),
  )
const opens = () => (wire.sent as ClientMessage[]).filter((one) => one.type === 'chat.open').length

let host: HTMLElement
let root: Root
beforeEach(() => {
  wire.sent.length = 0
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(<Column />))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it('says that a chat is being read, why it could not be, and reads it again on Try again', () => {
  expect(host.querySelector('[role=status]')!.textContent).toBe('Reading this chat…')
  const before = opens()
  tell({ failed: 'The saved session file is damaged.' })
  expect(host.querySelector('.yl-empty__title')!.textContent).toBe('This chat couldn’t be read')
  expect(host.querySelector('.yl-empty__detail')!.textContent).toBe(
    'The saved session file is damaged.',
  )
  act(() => host.querySelector<HTMLElement>('.yl-button')!.click())
  expect(opens()).toBe(before + 1)
  expect(host.textContent).toBe('Reading this chat…')
  tell({ items: [{ id: 'x', kind: 'text', text: 'Here' }] })
  expect(host.textContent).toBe('rows')
  tell({})
  expect(host.textContent).toBe('No messages in this chat')
})
