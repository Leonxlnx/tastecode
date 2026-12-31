import type { ChatSummary, Place } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import {
  foldChats,
  latestChats,
  listed,
  organize,
  placesNow,
  projectsOf,
  rowAge,
  rowTime,
  type Chat,
  type ChatStatus,
  type View,
} from './chats'

const M = 60_000
const H = 60 * M
const D = 24 * H
const NOW = new Date(2026, 11, 30, 14, 20).getTime()

const summary = (id: string, ago: number, more: Partial<ChatSummary> = {}): ChatSummary =>
  ({
    id,
    title: id,
    cwd: '/app',
    agent: 'codex',
    created: NOW - ago - H,
    updated: NOW - ago,
    state: 'idle',
    unread: false,
    ...more,
  }) as ChatSummary
const chat = (id: string, ago: number, more: Partial<ChatSummary> = {}) =>
  listed(summary(id, ago, more))

const view = (organized: View['organize'], sort: View['sort'] = 'updated'): View => ({
  organize: organized,
  sort,
  collapsed: [],
  more: [],
})
const drawn = (chats: Chat[], as: View, ...rest: [held?: ReturnType<typeof placesNow> | null]) =>
  organize(chats, [], as, NOW, null, projectsOf(chats, false, null, [], as.sort), {}, ...rest)
const ids = (chats: readonly { id: string }[]) => chats.map((one) => one.id)

describe('a chat the app’s closing cut off', () => {
  it('reads as stopped, but as at work where it goes on by itself in a moment', () => {
    expect(chat('cut', M, { stopped: true }).status).toBe('stopped')
    expect(chat('cut', M, { stopped: true, goesOnSoon: true }).status).toBe('running')
  })
})

describe('what goes on now', () => {
  const long = chat('long', 10 * H, { state: 'running' })
  const asks = chat('asks', 95 * M, {
    state: 'waiting',
    waiting: [{ id: 'a', kind: 'approval', text: 'pnpm test', since: NOW - 4 * M }],
  })
  const chats = [chat('old', 3 * D), long, chat('new', 2 * M), asks]

  it('stands above the chats that ended since it began', () => {
    expect(ids(drawn(chats, view('list')).sections[0]!.chats)).toEqual([
      'asks',
      'long',
      'new',
      'old',
    ])
    expect(ids(drawn(chats, view('project')).sections[0]!.chats)).toEqual([
      'asks',
      'long',
      'new',
      'old',
    ])
  })

  it('is today’s, also when it began the day before', () => {
    const since = chat('since', 30 * H, { state: 'running' })
    const { sections } = drawn([since, chat('new', 2 * M)], view('date'))
    expect(sections.map((one) => one.kind === 'group' && one.label)).toEqual(['Today'])
    expect(ids(sections[0]!.chats)).toEqual(['since', 'new'])
  })

  it('says now, or since when it waits', () => {
    expect(rowAge(long, 'updated', NOW)).toBe('now')
    expect(rowAge(asks, 'updated', NOW)).toBe('4m')
    expect(rowAge(long, 'created', NOW)).toBe('11h')
    // A day's name or a date would take its room from the chat's name.
    expect(rowAge(chat('late', 30 * H), 'updated', NOW)).toBe('1d')
    expect(rowAge(chat('last', 400 * 24 * H), 'updated', NOW)).toBe('1y')
    // Its hint says the day: none while it works.
    expect(rowTime(long, 'updated')).toBeUndefined()
    expect(rowTime(chats[0]!, 'updated')).toBe(chats[0]!.updated)
  })

  it('moves nothing in a list by creation', () => {
    expect(ids(drawn(chats, view('list', 'created')).sections[0]!.chats)).toEqual([
      'new',
      'asks',
      'long',
      'old',
    ])
  })

  it('is no server left running after a turn', () => {
    const serves = chat('serves', 5 * H, {
      background: { agents: 0, commands: 1, since: NOW - 5 * H, busy: true },
    })
    expect(serves.status).toBe('running')
    expect(ids(drawn([serves, chat('new', 2 * M)], view('list')).sections[0]!.chats)).toEqual([
      'new',
      'serves',
    ])
    expect(rowAge(serves, 'updated', NOW)).toBe('5h')
  })

  it('brings its project up, whatever ended elsewhere since', () => {
    const elsewhere = chat('elsewhere', M, { cwd: '/site' })
    expect(ids(projectsOf([elsewhere, long], false))).toEqual(['/app', '/site'])
    // Unless you put them in an order of your own.
    expect(ids(projectsOf([elsewhere, long], false, null, ['/site', '/app']))).toEqual([
      '/site',
      '/app',
    ])
  })

  it('leaves an order you made as it is', () => {
    const { sections } = organize(chats, [], view('project'), NOW, null, projectsOf(chats, false), {
      '/app': ['old', 'new', 'long', 'asks'],
    })
    expect(ids(sections[0]!.chats)).toEqual(['old', 'new', 'long', 'asks'])
  })

  it('comes first in the search window and the menus too', () => {
    const list = [summary('new', 2 * M), summary('long', 10 * H, { state: 'running' })]
    expect(ids(latestChats(list))).toEqual(['long', 'new'])
  })
})

it('keeps chats of the same moment the same way round, however they came', () => {
  const same = ['b', 'c', 'a'].map((id) => summary(id, H))
  expect(ids(latestChats(same))).toEqual(['a', 'b', 'c'])
  expect(ids(latestChats(same.toReversed()))).toEqual(['a', 'b', 'c'])
})

describe('while the pointer is at the list', () => {
  const before = [
    chat('a', M),
    chat('works', H, { state: 'running', cwd: '/site' }),
    chat('b', 2 * H),
  ]
  const after = [
    chat('a', M),
    chat('works', 0, { cwd: '/site', unread: true }),
    chat('b', 0, { state: 'running' }),
  ]
  const held = placesNow(before)

  it('every chat and project stays where it was', () => {
    expect(ids(drawn(after, view('list'), held).sections[0]!.chats)).toEqual(['works', 'a', 'b'])
    expect(ids(drawn(after, view('list')).sections[0]!.chats)).toEqual(['b', 'works', 'a'])
    expect(ids(projectsOf(after, false, null, [], 'updated', held))).toEqual(['/site', '/app'])
    expect(ids(projectsOf(after, false))).toEqual(['/app', '/site'])
  })

  it('folds none of the rows in sight away', () => {
    const quiet = ['q1', 'q2', 'q3', 'q4', 'q5'].map((id, i) => chat(id, (i + 1) * M))
    const list = [chat('works', H, { state: 'running' }), ...quiet]
    const then = placesNow(list)
    const inSight = (chats: Chat[], keep: typeof held | null) =>
      foldChats(
        drawn(chats, view('project'), keep).sections[0]!.chats,
        4,
        'works',
        true,
        keep,
      ).rows.flatMap((row) => (Array.isArray(row) ? [] : row.id))
    const rows = ['works', 'q1', 'q2', 'q3', 'q4']
    expect(inSight(list, null)).toEqual(rows)
    const ended = [chat('works', 0), ...quiet]
    expect(inSight(ended, then)).toEqual(rows)
    expect(inSight(ended, null)).toEqual(['works', 'q1', 'q2', 'q3'])
  })

  it('also in Activity, but your own mark acts at once', () => {
    const groups = (chats: Chat[], keep: typeof held | null) =>
      Object.fromEntries(
        drawn(chats, view('activity'), keep).sections.map((one) => [one.key, ids(one.chats)]),
      )
    expect(groups(after, held)).toEqual({
      'activity:running': ['works'],
      'activity:earlier': ['a', 'b'],
    })
    expect(groups(after, null)).toEqual({
      'activity:running': ['b'],
      'activity:ready': ['works'],
      'activity:earlier': ['a'],
    })
    const marked = [{ ...before[0]!, status: 'ready' as ChatStatus }, ...before.slice(1)]
    expect(groups(marked, held)['activity:ready']).toEqual(['a'])
  })
})

it('puts the projects of one moment by name, the pinned first', () => {
  const places = [
    { path: '/b', name: 'b' },
    { path: '/a', name: 'a' },
    { path: '/z', name: 'z', pinned: true },
  ] as Place[]
  expect(ids(projectsOf([], false, places))).toEqual(['/z', '/a', '/b'])
})

it('puts folders just opened first, in the order given, until they have chats', () => {
  const places = [
    { path: '/pinned', name: 'pinned', pinned: true },
    { path: '/a', name: 'a' },
    { path: '/new-b', name: 'new-b' },
    { path: '/new-a', name: 'new-a' },
  ] as Place[]
  const fresh = ['/new-b', '/new-a']
  const listed = (chats: Chat[], order: string[] = []) =>
    ids(projectsOf(chats, false, places, order, 'updated', null, fresh))
  expect(listed([])).toEqual(['/pinned', '/new-b', '/new-a', '/a'])
  // With a chat in it a folder stands where its chats put it, as any other.
  const chat = { id: 'c', title: 'c', project: '/new-a', updated: NOW } as Chat
  expect(listed([chat])).toEqual(['/pinned', '/new-b', '/new-a', '/a'])
  expect(listed([{ ...chat, project: '/a' }])).toEqual(['/pinned', '/new-b', '/new-a', '/a'])
  expect(listed([{ ...chat, project: '/new-b' }])).toEqual(['/pinned', '/new-a', '/new-b', '/a'])
})
