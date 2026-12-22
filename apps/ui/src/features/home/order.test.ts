import { describe, expect, it } from 'vitest'
import type { ChatStatus } from '../../chats'
import { FAILED_FOR, heldOrder, homeOrder, reasonOf, wantsYou, type HomeChat } from './order'

const NOW = 1_800_000_000_000
const HOUR = 3_600_000

const chat = (
  id: string,
  status: ChatStatus,
  hours: number,
  more: Partial<HomeChat> = {},
): HomeChat => ({
  id,
  title: id,
  project: '/work/a',
  created: NOW - hours * HOUR,
  updated: NOW - hours * HOUR,
  status,
  real: true,
  ...more,
})

const order = (chats: HomeChat[], folder: string | null = null, most = 5) =>
  homeOrder(chats, { folder, now: NOW, most }).map((one) => one.id)

describe('the order of New chat’s chats', () => {
  it('puts what waits for you first, then the latest', () => {
    expect(
      order([
        chat('old', 'idle', 50),
        chat('latest', 'idle', 1),
        chat('runs', 'running', 0),
        chat('news', 'ready', 9),
        chat('failed', 'failed', 8),
        chat('asks', 'waiting', 30),
      ]),
    ).toEqual(['asks', 'failed', 'news', 'runs', 'latest'])
  })

  it('has the newest first among equals, always the same way', () => {
    const chats = [chat('b', 'ready', 2), chat('a', 'ready', 2), chat('c', 'ready', 1)]
    expect(order(chats)).toEqual(['c', 'a', 'b'])
    expect(order([...chats].reverse())).toEqual(['c', 'a', 'b'])
  })

  it('brings the chosen folder’s chats before all others', () => {
    const chats = [
      chat('there', 'ready', 1),
      chat('here', 'idle', 40, { project: '/work/b' }),
      chat('here news', 'ready', 60, { project: '/work/b' }),
    ]
    expect(order(chats, '/work/b')).toEqual(['here news', 'here', 'there'])
    expect(order(chats)).toEqual(['there', 'here news', 'here'])
  })

  it('never leaves out a chat elsewhere that waits for an answer', () => {
    const here = Array.from({ length: 7 }, (_, i) =>
      chat(`here ${i}`, 'idle', i, { project: '/work/b' }),
    )
    const shown = order([...here, chat('asks', 'waiting', 90)], '/work/b')
    expect(shown).toEqual(['here 0', 'here 1', 'here 2', 'here 3', 'asks'])
  })

  it('leaves out archived chats and takes a stopped one as any other', () => {
    expect(
      order([chat('away', 'ready', 1, { archived: true }), chat('stopped', 'stopped', 2)]),
    ).toEqual(['stopped'])
  })

  it('lets an old failure you have seen go', () => {
    const old = FAILED_FOR / HOUR + 1
    expect(reasonOf(chat('x', 'failed', 1), NOW)).toBe('failed')
    expect(reasonOf(chat('x', 'failed', old), NOW)).toBe('latest')
    expect(reasonOf(chat('x', 'failed', old, { unread: true }), NOW)).toBe('failed')
  })

  it('knows which of them want you', () => {
    expect((['waiting', 'failed', 'news', 'running', 'latest'] as const).filter(wantsYou)).toEqual([
      'waiting',
      'failed',
      'news',
    ])
  })

  it('shows nothing when there is no room or no chat', () => {
    expect(order([chat('a', 'idle', 1)], null, 0)).toEqual([])
    expect(order([])).toEqual([])
  })
})

describe('the order while you are picking', () => {
  const a = chat('a', 'idle', 1)
  const b = chat('b', 'idle', 2)
  const c = chat('c', 'idle', 3)

  it('stays, with what is new on each chat', () => {
    const news = { ...b, status: 'ready' as const }
    const held = heldOrder(['a', 'b'], [news, a], [a, news])
    expect(held?.map((one) => one.id)).toEqual(['a', 'b'])
    expect(held?.[1]!.status).toBe('ready')
  })

  it('follows when a chat is gone, put away, or there are more', () => {
    expect(heldOrder(['a', 'b'], [a, c], [a, c])).toBeNull()
    expect(heldOrder(['a', 'b'], [a, c], [a, { ...b, archived: true }, c])).toBeNull()
    expect(heldOrder(['a'], [a, b], [a, b])).toBeNull()
    expect(heldOrder([], [], [])).toBeNull()
  })
})
