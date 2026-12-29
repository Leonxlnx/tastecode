import { describe, expect, it, vi } from 'vitest'
import type { Connection } from '../link/connection'
import { checkoutRisk, deleteChat, review, sameFiles } from './changes'

const open = { phase: 'open' }
const link = (request: ReturnType<typeof vi.fn>) =>
  ({ request, status: { get: () => open } }) as unknown as Connection

describe('versioned review', () => {
  const file = { threadId: 't', path: 'a', version: 'v1', decision: 'reject' as const }
  it('uses the displayed version and the server block id', async () => {
    const request = vi.fn().mockResolvedValue({ diff: { version: 'v2' }, undo: 'token' })
    const block = { ...file, hunkId: 'h' }
    expect(await review(link(request), block)).toHaveProperty('undo', 'token')
    expect(request).toHaveBeenCalledWith('thread.reviewHunk', block)
    await review(link(request), { ...file, decision: 'accept' })
    expect(request).toHaveBeenCalledWith('thread.reviewFile', { ...file, decision: 'accept' })
  })
  it('reloads a moved file without repeating the rejection', async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error('Refresh the diff and try again.'))
      .mockResolvedValueOnce({ version: 'v2' })
    expect(await review(link(request), file)).toEqual({ stale: true, diff: { version: 'v2' } })
    expect(request.mock.calls).toEqual([
      ['thread.reviewFile', file],
      ['thread.diff', { threadId: 't' }],
    ])
  })
  it('reports the server refusal without fetching or writing again', async () => {
    const request = vi.fn().mockRejectedValue(new Error('File cannot be read.'))
    await expect(review(link(request), file)).rejects.toThrow('File cannot be read.')
    expect(request).toHaveBeenCalledTimes(1)
  })
})

describe('discard only what was confirmed', () => {
  it.each([
    ['clean', false, false, { threadId: 't' }],
    ['dirty', true, false, { threadId: 't', force: true }],
    ['unchecked', true, true, { threadId: 't', force: true }],
  ] as const)(
    'handles a %s private checkout before deleting',
    async (risk, uncommitted, unchecked, params) => {
      const request = vi.fn().mockResolvedValueOnce({ isolated: true, uncommitted, unchecked })
      await deleteChat(link(request), 't', risk)
      expect(request.mock.calls).toEqual([
        ['thread.unsavedWork', { threadId: 't' }],
        ['thread.discardWorktree', params],
        ['thread.delete', { threadId: 't' }],
      ])
    },
  )
  it('never discards a shared folder', async () => {
    const request = vi.fn().mockResolvedValueOnce({ isolated: false, uncommitted: true })
    await deleteChat(link(request), 't', 'shared')
    expect(request.mock.calls.map((call) => call[0])).toEqual([
      'thread.unsavedWork',
      'thread.delete',
    ])
  })
  it('requires a new answer when work appeared or could not be checked', async () => {
    expect(checkoutRisk({ isolated: true, uncommitted: false, unchecked: true })).toBe('unchecked')
    const request = vi.fn().mockResolvedValueOnce({ isolated: true, uncommitted: true })
    await expect(deleteChat(link(request), 't', 'clean')).rejects.toThrow('changed')
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('stops after a discard refusal', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ isolated: true, uncommitted: false })
      .mockRejectedValueOnce(new Error('New edits'))
    await expect(deleteChat(link(request), 't', 'clean')).rejects.toThrow('New edits')
    expect(request).toHaveBeenCalledTimes(2)
  })
  it('treats a new connection during the question as unsafe', async () => {
    const request = vi.fn().mockResolvedValueOnce({ isolated: true, uncommitted: true })
    const connection = {
      request,
      status: { get: () => ({ phase: 'open' }) },
    } as unknown as Connection
    await expect(deleteChat(connection, 't', 'dirty')).rejects.toThrow('connection changed')
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('checks the complete restore list independently of order', () => {
    expect(sameFiles(['a', 'b'], ['b', 'a'])).toBe(true)
    expect(sameFiles(['a', 'b'], ['b', 'c'])).toBe(false)
    expect(sameFiles(['a'], ['a', 'b'])).toBe(false)
  })
})
