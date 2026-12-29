import { expect, it, vi } from 'vitest'
import type { Connection } from '../link/connection'
import { checkSaved } from './delivery'

it.each([true, false])('checks saved ids without sending, received=%s', async (received) => {
  const request = vi.fn().mockResolvedValue({ items: [], received })
  const link = { request } as unknown as Connection
  expect(await checkSaved(link, 'thread', 'local:1')).toEqual({ received })
  expect(request.mock.calls).toEqual([
    ['thread.queue', { threadId: 'thread', checkSubmission: 'local:1' }],
  ])
})

it('treats a receipt beyond the available history as unknown and accepts an exact match', async () => {
  const request = vi.fn().mockImplementation(async (method: string) =>
    method === 'thread.queue'
      ? { items: [] }
      : {
          events: [{ event: { type: 'item.completed', item: { id: 'local:seen', role: 'user' } } }],
        },
  )
  const link = { request } as unknown as Connection
  expect(await checkSaved(link, 'thread', 'local:older')).toEqual({ received: null })
  expect(await checkSaved(link, 'thread', 'local:seen')).toEqual({ received: true })
  expect(
    request.mock.calls.every(([method]) => ['thread.queue', 'thread.history'].includes(method)),
  ).toBe(true)
})
it('never asks the replacement computer for the old history', async () => {
  const link = {
    pairing: { key: 'a' },
    request: vi.fn().mockImplementation(async () => {
      link.pairing.key = 'b'
      return { items: [] }
    }),
  }
  await expect(checkSaved(link as unknown as Connection, 'thread', 'local:1')).rejects.toThrow(
    'another computer',
  )
  expect(link.request).toHaveBeenCalledTimes(1)
})
