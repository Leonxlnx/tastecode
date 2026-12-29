import { afterEach, expect, it, vi } from 'vitest'
import type { Connection } from '../link/connection'
import { Store } from '../store'
import { SessionSearch } from './search'

function setup() {
  vi.useFakeTimers()
  const status = new Store({ phase: 'open' })
  const request = vi.fn()
  const search = new SessionSearch({ status, request } as unknown as Connection)
  return { search, request, status }
}

afterEach(() => {
  vi.useRealTimers()
})

it('debounces titles as the query changes and follows only the current opaque cursor', async () => {
  const { search, request } = setup()
  request
    .mockResolvedValueOnce({ results: [], nextCursor: 'second' })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ results: [], nextCursor: null })
  const first = search.page('a')
  const current = search.page(' ab ', '/p')
  expect(await first).toBeNull()
  await vi.advanceTimersByTimeAsync(249)
  expect(request).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect((await current)?.nextCursor).toBe('second')
  const failed = expect(search.page('ab', '/p', true)).rejects.toThrow('offline')
  await vi.runAllTimersAsync()
  await failed
  const retry = search.page('ab', '/p', true)
  await vi.runAllTimersAsync()
  expect((await retry)?.nextCursor).toBeNull()
  expect(request).toHaveBeenLastCalledWith('search.sessions', {
    query: 'ab',
    projectPath: '/p',
    cursor: 'second',
    limit: 30,
  })
  expect(await search.page('ab', '/p', true)).toBeNull()
  expect(request).toHaveBeenCalledTimes(3)
})

it('drops late replies and cancels pending work on disconnect', async () => {
  const { search, request, status } = setup()
  let finish!: (value: unknown) => void
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const old = search.page('old')
  await vi.runAllTimersAsync()
  const current = search.page('new')
  expect(await old).toBeNull()
  finish({ results: [], nextCursor: 'stale' })
  await Promise.resolve()
  status.set({ phase: 'waiting' })
  expect(await current).toBeNull()
  await vi.runAllTimersAsync()
  expect(request).toHaveBeenCalledTimes(1)
})

it('starts over when more is asked for after a reconnect', async () => {
  const { search, request, status } = setup()
  request.mockResolvedValue({ results: [], nextCursor: 'second' })
  const first = search.page('ab')
  await vi.runAllTimersAsync()
  await first
  status.set({ phase: 'waiting' })
  status.set({ phase: 'open' })
  const more = search.page('ab', undefined, true)
  await vi.runAllTimersAsync()
  expect((await more)?.nextCursor).toBe('second')
  expect(request).toHaveBeenLastCalledWith(
    'search.sessions',
    expect.objectContaining({ query: 'ab', cursor: undefined }),
  )
})
