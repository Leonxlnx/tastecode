import { describe, expect, it, vi } from 'vitest'
import { collectSearchHits, type SearchPage, type SearchResult } from './search-hits'

const row = (threadId: string, text: string, turnId = 't1'): SearchResult => ({
  resultId: `${threadId}:${text}`,
  projectPath: '/work/app',
  projectName: 'app',
  threadId,
  threadTitle: threadId,
  turnId,
  provider: 'codex',
  createdAt: 1,
  snippet: [{ text, highlighted: false }],
})

const toHit = (result: SearchResult) => ({
  chat: result.threadId,
  item: '',
  who: 'agent' as const,
  text: result.snippet
    .map((part) => part.text)
    .join('')
    .trim(),
  turn: result.turnId,
  result: result.resultId,
})

describe('collectSearchHits (S073)', () => {
  it('follows nextCursor past a long chat filling page 1 and puts one hit per chat first', async () => {
    const pages: Record<string, SearchPage> = {
      '': {
        results: Array.from({ length: 100 }, (_, i) => row('long', `long hit ${i + 1}`)),
        nextCursor: 'page-2',
      },
      'page-2': {
        results: [
          ...Array.from({ length: 30 }, (_, i) => row('long', `long hit ${i + 101}`)),
          row('other-1', 'auth match in other 1'),
          row('other-2', 'auth match in other 2'),
        ],
        nextCursor: null,
      },
    }
    const fetchPage = vi.fn(async (cursor: string | undefined) => pages[cursor ?? '']!)

    const { hits, stale } = await collectSearchHits({
      query: 'auth',
      fetchPage,
      isCurrent: () => true,
      skipThread: () => false,
      toHit,
    })

    expect(stale).toBe(false)
    expect(fetchPage.mock.calls).toEqual([[undefined], ['page-2']])
    expect(hits.map((hit) => `${hit.chat}:${hit.text}`)).toEqual([
      'long:long hit 1',
      'other-1:auth match in other 1',
      'other-2:auth match in other 2',
      'long:long hit 2',
      'long:long hit 3',
    ])
  })

  it('covers 12 distinct chats in the first 12 visible palette rows before repeat hits', async () => {
    const results: SearchResult[] = []
    for (let chat = 1; chat <= 15; chat += 1) {
      results.push(row(`c${chat}`, `first-${chat}`))
      results.push(row(`c${chat}`, `second-${chat}`))
      results.push(row(`c${chat}`, `third-${chat}`))
    }
    const fetchPage = vi.fn(async () => ({ results, nextCursor: 'unused-page-2' }))

    const { hits } = await collectSearchHits({
      query: 'auth',
      fetchPage,
      isCurrent: () => true,
      skipThread: () => false,
      toHit,
    })

    // Already found 15 distinct chats and 45 total rows on page 1 -> no second page needed.
    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(hits).toHaveLength(30)
    expect(hits.slice(0, 12).map((hit) => hit.chat)).toEqual(
      Array.from({ length: 12 }, (_, i) => `c${i + 1}`),
    )
  })

  it('stops paginating immediately when superseded by a newer query', async () => {
    let current = true
    const fetchPage = vi.fn(async (cursor: string | undefined) => {
      if (cursor === undefined) {
        current = false
        return { results: [row('long', 'hit 1')], nextCursor: 'page-2' }
      }
      return { results: [row('other', 'hit 2')], nextCursor: null }
    })

    const result = await collectSearchHits({
      query: 'au',
      fetchPage,
      isCurrent: () => current,
      skipThread: () => false,
      toHit,
    })

    expect(result).toEqual({ hits: [], stale: true })
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })

  it('bounds pagination when a single chat spans many pages and skips side chats', async () => {
    const fetchPage = vi.fn(async (cursor: string | undefined) => {
      const page = cursor ? Number(cursor) : 1
      return {
        results: [row('side', `side-${page}`), row('long', `long-${page}`)],
        nextCursor: String(page + 1),
      }
    })

    const { hits, stale } = await collectSearchHits({
      query: 'auth',
      fetchPage,
      isCurrent: () => true,
      skipThread: (threadId) => threadId === 'side',
      toHit,
      maxPages: 4,
    })

    expect(stale).toBe(false)
    expect(fetchPage).toHaveBeenCalledTimes(4)
    expect(hits.map((hit) => hit.text)).toEqual(['long-1', 'long-2', 'long-3'])
  })
})
