// @vitest-environment happy-dom
import type { ChatSummary, ChatWaiting } from '@yolren/contracts'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { homeChat, type HomeEntry } from './data'
import { askOf, lineOf, SmallLine } from './entry'
import type { HomeChat } from './order'

const room = { width: 600, family: 'Inter', size: 13 }

// What lays a command out on a ground of its own is this mark (styles/features/home.css).
it('marks the line that has a command in it, and no other', () => {
  const entry = (chat: Partial<HomeChat>): HomeEntry => ({
    kind: 'chat',
    id: 'a',
    title: 'A chat',
    reason: 'waiting',
    age: '2h',
    away: false,
    old: false,
    chat: chat as HomeChat,
  })
  const line = (chat: Partial<HomeChat>) => {
    const page = document.createElement('div')
    page.innerHTML = renderToStaticMarkup(<SmallLine entry={entry(chat)} facts={0} room={room} />)
    return page.querySelector<HTMLElement>('.f-home__line')!
  }
  const asks = line({ ask: 'approval', line: 'pnpm test' })
  expect(asks.querySelector('code')?.textContent).toBe('pnpm test')
  expect(asks.dataset['code']).toBe('true')
  expect(line({ line: 'All tests pass.' }).dataset['code']).toBeUndefined()
})

it('says of a helper that waits which one it is, not that its task is asked for', () => {
  const waits = (over: Partial<ChatWaiting>) => {
    const item: ChatWaiting = { id: 'a', kind: 'approval', text: 'Beans: Count them', since: 1 }
    const chat = homeChat(
      {
        id: 'a',
        title: 'A chat',
        cwd: 'E:/work/app',
        agent: 'codex',
        created: 1,
        updated: 1,
        state: 'running',
        unread: false,
        waiting: [{ ...item, ...over }],
      } as ChatSummary,
      new Map(),
    )
    const entry: HomeEntry = {
      kind: 'chat',
      id: 'a',
      title: 'A chat',
      reason: 'waiting',
      age: '2h',
      away: false,
      old: false,
      chat,
    }
    return { asks: askOf(chat), line: lineOf(entry) }
  }
  expect(waits({ helper: 'c1' })).toEqual({ asks: null, line: 'Beans: Count them' })
  // The chat's own ask is a command or a file.
  expect(waits({ text: 'npm test' }).line).toBe('Asks for npm test')
})
