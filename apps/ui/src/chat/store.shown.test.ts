// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'

const sent = vi.hoisted((): { type: string; chat?: string; shown?: boolean }[] => [])

vi.mock('../host', () => ({
  host: {
    available: true,
    engine: true,
    on: () => () => {},
    send: (message: { type: string }) => sent.push(message),
  },
  request: vi.fn(),
}))

const told = () =>
  sent.filter((one) => one.type === 'chat.shown').map(({ chat, shown }) => ({ chat, shown }))

beforeEach(() => {
  vi.resetModules()
  sent.length = 0
})

it('says when the last place that shows a chat is gone, and when one is back', async () => {
  const store = await import('./store')
  const view = renderHook(({ id }: { id: string | null }) => store.useChat(id), {
    initialProps: { id: 'a' as string | null },
  })
  const index = renderHook(() => store.useChat('a'))
  // Shown is what the engine takes a chat for that it was told nothing about.
  expect(told()).toEqual([])
  view.rerender({ id: 'b' })
  expect(told()).toEqual([])
  index.unmount()
  expect(told()).toEqual([{ chat: 'a', shown: false }])
  view.rerender({ id: 'a' })
  expect(told().slice(1)).toEqual([
    { chat: 'b', shown: false },
    { chat: 'a', shown: true },
  ])
})

it('takes a view that holds what it drew for one that shows nothing', async () => {
  const store = await import('./store')
  const view = renderHook(({ on }) => store.useChat('a', undefined, on), {
    initialProps: { on: true },
  })
  view.rerender({ on: false })
  view.rerender({ on: true })
  expect(told()).toEqual([
    { chat: 'a', shown: false },
    { chat: 'a', shown: true },
  ])
})
