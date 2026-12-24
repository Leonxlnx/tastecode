/**
 * Paginated, multi-chat search hit collector for `chat.search` (S073).
 *
 * Follows `nextCursor` across pages when a single long chat fills the first page, stops early
 * once enough distinct chats and hits are found or the query is superseded, and orders one hit
 * per chat before repeat hits so the palette's visible rows cover as many matching chats as
 * possible.
 */
import type { ChatHit } from '@yolren/contracts'
import type { ResultOf } from '../core/dev'

export type SearchPage = ResultOf<'search.sessions'>
export type SearchResult = SearchPage['results'][number]

export const SEARCH_PAGE_SIZE = 100
export const SEARCH_MAX_HITS = 30
export const SEARCH_MAX_PER_CHAT = 3
/** Matches the palette's visible message row count so distinct chats fill the visible list first. */
export const SEARCH_PALETTE_ROWS = 12
export const SEARCH_MAX_PAGES = 10

export async function collectSearchHits(deps: {
  query: string
  fetchPage: (cursor: string | undefined) => Promise<SearchPage>
  isCurrent: () => boolean
  skipThread: (threadId: string) => boolean
  toHit: (result: SearchResult) => ChatHit
  maxHits?: number
  maxPerChat?: number
  distinctTarget?: number
  maxPages?: number
}): Promise<{ hits: ChatHit[]; stale: boolean }> {
  const maxHits = deps.maxHits ?? SEARCH_MAX_HITS
  const maxPerChat = deps.maxPerChat ?? SEARCH_MAX_PER_CHAT
  const distinctTarget = deps.distinctTarget ?? SEARCH_PALETTE_ROWS
  const maxPages = deps.maxPages ?? SEARCH_MAX_PAGES

  const perChat = new Map<string, number>()
  const firstPerChat: ChatHit[] = []
  const repeats: ChatHit[] = []

  let cursor: string | undefined
  for (let page = 0; page < maxPages; page += 1) {
    const answer = await deps.fetchPage(cursor)
    if (!deps.isCurrent()) return { hits: [], stale: true }

    for (const result of answer.results) {
      if (deps.skipThread(result.threadId)) continue
      const count = perChat.get(result.threadId) ?? 0
      if (count >= maxPerChat) continue
      perChat.set(result.threadId, count + 1)
      const hit = deps.toHit(result)
      if (count === 0) firstPerChat.push(hit)
      else repeats.push(hit)
    }

    const enoughDistinct = firstPerChat.length >= maxHits
    const enoughRows =
      firstPerChat.length >= distinctTarget && firstPerChat.length + repeats.length >= maxHits
    if (enoughDistinct || enoughRows || !answer.nextCursor) break
    cursor = answer.nextCursor
  }

  return {
    hits: [...firstPerChat, ...repeats].slice(0, maxHits),
    stale: false,
  }
}
