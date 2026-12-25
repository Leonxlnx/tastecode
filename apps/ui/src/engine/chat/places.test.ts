import type { HostMessage } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { MethodName, ResultOf } from '../core/dev'
import { createProjectsStore } from '../core/projects'
import type { Kept, RosterStore } from '../core/types'
import {
  createPlacesService,
  isArchived,
  NOT_REMOVED,
  NOT_RENAMED,
  placesOf,
  type SidebarSettings,
} from './places'
import {
  createChatService,
  NOT_ARCHIVED,
  DISK_FULL,
  NOT_DELETED,
  NOT_DELETED_UNCHECKED,
  NOT_DELETED_WORK,
  NOT_PINNED,
  NOT_SNOOZED,
} from './service'

type Projects = ResultOf<'projects.list'>['projects']
type Session = Projects[number]['sessions'][number]

const session = (over: Partial<Session> & { id: string }): Session => ({
  title: 'A chat',
  provider: 'codex',
  createdAt: 100,
  running: false,
  status: 'idle',
  ...over,
})

const ACTIVE = { state: 'active', keepActive: false } as const

function projectsList(): Projects {
  return [
    {
      path: 'E:/work/app',
      name: 'app',
      pinned: false,
      createdAt: 1,
      sessions: [
        session({ id: 'th-1', title: 'First', lastActiveAt: 300, lifecycle: ACTIVE }),
        session({
          id: 'th-quiet',
          title: 'Quiet for days',
          lastActiveAt: 200,
          lifecycle: { state: 'settled', settledAt: 50, reason: 'inactivity' },
        }),
        session({
          id: 'th-put',
          title: 'Put away',
          lastActiveAt: 100,
          lifecycle: { state: 'settled', settledAt: 60, reason: 'manual' },
        }),
      ],
    },
    { path: 'E:/work/empty', name: 'empty', pinned: false, createdAt: 2, sessions: [] },
    {
      path: 'E:/work/site',
      name: 'Site',
      pinned: true,
      createdAt: 3,
      sessions: [session({ id: 'th-2', title: 'Second', lastActiveAt: 250, pinned: true })],
    },
    {
      path: 'E:/data/chats/2026-12-08-quiet-fox',
      name: 'quiet fox',
      pinned: false,
      createdAt: 4,
      chat: true,
      sessions: [session({ id: 'th-3', title: 'No folder' })],
    },
  ]
}

const roster: RosterStore = {
  known: true,
  sources: () => [],
  source: () => undefined,
  defaults: () => ({ source: 'codex', model: '' }),
  activeAccount: () => undefined,
  subscribe: () => () => {},
}

function memory(): Kept {
  const all = new Map<string, string>()
  return {
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

type Answers = Partial<{ [M in MethodName]: (params: never) => unknown }>

function engine(
  answers: Answers = {},
  settings: SidebarSettings = { mode: 'classic', autoSettleDays: 3 },
) {
  let list = projectsList()
  let kept = settings
  const base: Answers = {
    'projects.list': () => ({ projects: list }),
    'sidebar.settings': () => kept,
    'sidebar.updateSettings': (change: Partial<SidebarSettings>) => (kept = { ...kept, ...change }),
    'projects.rename': () => ({}),
    'projects.pin': () => ({}),
    'projects.remove': () => ({}),
    'thread.pin': () => ({}),
    'thread.settle': () => ({ lifecycle: { state: 'settled', settledAt: 999, reason: 'manual' } }),
    'thread.unsettle': () => ({ lifecycle: { state: 'active', keepActive: false } }),
    'thread.snooze': ({ wakeAt }: { wakeAt: number }) => ({
      lifecycle: { state: 'snoozed', snoozedAt: 999, wakeAt },
    }),
    'thread.unsnooze': () => ({ lifecycle: { state: 'active', keepActive: false } }),
  }
  const all = { ...base, ...answers }
  const resolver: TestRequestResolver = (method, params) => {
    const answer = all[method]
    if (!answer) throw new Error(`Unhandled test request: ${method}`)
    return answer(params as never)
  }
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const projects = createProjectsStore(connection)
  const out: HostMessage[] = []
  const emit = (m: HostMessage) => out.push(m)
  const places = createPlacesService({ connection, projects, emit })
  const chat = createChatService({ connection, projects, roster, emit, kept: memory(), places })
  const of = <T extends HostMessage['type']>(type: T) =>
    out.filter((message): message is Extract<HostMessage, { type: T }> => message.type === type)
  const asked = (method: MethodName) =>
    transport.requests.filter((one) => one.method === method).map((one) => one.params)
  const lastList = () => of('chat.list').at(-1)?.chats ?? []
  const row = (id: string) => lastList().find((one) => one.id === id)
  return {
    transport,
    places,
    chat,
    out,
    of,
    asked,
    row,
    setList: (next: Projects) => (list = next),
  }
}

const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('placesOf', () => {
  it('lists the server’s projects, pinned first, those with no chats too, not chat folders', () => {
    expect(placesOf(projectsList())).toEqual([
      { path: 'E:/work/site', name: 'Site', pinned: true, created: 3 },
      { path: 'E:/work/app', name: 'app', pinned: false, created: 1 },
      { path: 'E:/work/empty', name: 'empty', pinned: false, created: 2 },
    ])
  })

  it('says which project folder is gone', () => {
    const [first, ...rest] = projectsList()
    const places = placesOf([{ ...first!, missing: true }, ...rest])
    expect(places.find((one) => one.path === first!.path)?.gone).toBe(true)
    expect(places.filter((one) => one.gone)).toHaveLength(1)
  })
})

describe('isArchived', () => {
  const [put, quiet, active] = [
    session({ id: 'a', lifecycle: { state: 'settled', settledAt: 1, reason: 'manual' } }),
    session({ id: 'b', lifecycle: { state: 'settled', settledAt: 1, reason: 'inactivity' } }),
    session({ id: 'c', lifecycle: ACTIVE }),
  ]
  it('puts away what you archived; what the server settled by itself only in Inbox mode', () => {
    const classic = { mode: 'classic', autoSettleDays: 3 } as const
    const inbox = { mode: 'inbox', autoSettleDays: 3 } as const
    expect([put, quiet, active].map((one) => isArchived(one, classic))).toEqual([
      true,
      false,
      false,
    ])
    expect([put, quiet, active].map((one) => isArchived(one, inbox))).toEqual([true, true, false])
  })
})

describe('places.watch', () => {
  it('tells the projects and the archive setting, and again when a project changes', async () => {
    const e = engine()
    e.places.handle({ type: 'places.watch' })
    await wait()
    expect(e.of('places.settings').at(-1)).toEqual({ type: 'places.settings', archiveAfter: null })
    expect(
      e
        .of('places.list')
        .at(-1)
        ?.places.map((one) => one.name),
    ).toEqual(['Site', 'app', 'empty'])
    // A chat changing isn't news for the projects.
    const told = e.of('places.list').length
    e.transport.emit('thread.lifecycle', { threadId: 'th-1', lifecycle: ACTIVE })
    await wait()
    expect(e.of('places.list')).toHaveLength(told)
  })

  it('adds a folder opened here as a project, once, and not one the server has', async () => {
    const e = engine({
      'projects.add': (params: { path: string }) => ({
        path: params.path,
        name: 'new',
        pinned: false,
        createdAt: 9,
      }),
    })
    await wait()
    e.places.handle({ type: 'places.add', path: 'E:/work/new' })
    e.places.handle({ type: 'places.add', path: 'E:/work/new' })
    e.places.handle({ type: 'places.add', path: 'E:/work/app' })
    await wait()
    expect(e.asked('projects.add')).toEqual([{ path: 'E:/work/new' }])
  })

  it('renames a project at once, and puts the name back when the server refuses', async () => {
    const e = engine({
      'projects.rename': () => {
        throw new Error('no')
      },
    })
    e.places.handle({ type: 'places.watch' })
    await wait()
    e.places.handle({ type: 'places.rename', path: 'E:/work/app', name: '  The   app ' })
    expect(e.of('places.list').at(-1)?.places[1]?.name).toBe('The app')
    await wait()
    expect(e.asked('projects.rename')).toEqual([{ path: 'E:/work/app', name: 'The app' }])
    expect(e.of('places.list').at(-1)?.places[1]?.name).toBe('app')
    expect(e.of('engine.notice').at(-1)?.text).toBe(NOT_RENAMED)
  })

  it('pins a project: pinned ones first, each in the server’s order', async () => {
    const e = engine()
    e.places.handle({ type: 'places.watch' })
    await wait()
    e.places.handle({ type: 'places.pin', path: 'E:/work/empty', pinned: true })
    expect(
      e
        .of('places.list')
        .at(-1)
        ?.places.map((one) => one.name),
    ).toEqual(['empty', 'Site', 'app'])
    await wait()
    expect(e.asked('projects.pin')).toEqual([{ path: 'E:/work/empty', pinned: true }])
  })

  it('removes a project with its chats at once; refused, both come back', async () => {
    const e = engine({
      'projects.remove': () => {
        throw new Error('no')
      },
    })
    e.places.handle({ type: 'places.watch' })
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.places.handle({ type: 'places.remove', path: 'E:/work/site' })
    await wait()
    expect(e.asked('projects.remove')).toEqual([{ path: 'E:/work/site' }])
    expect(e.of('engine.notice').at(-1)?.text).toBe(NOT_REMOVED)
    expect(
      e
        .of('places.list')
        .at(-1)
        ?.places.map((one) => one.name),
    ).toContain('Site')
    expect(e.row('th-2')).toBeDefined()
    // While it was gone, it was gone with its chat.
    const lists = e.of('chat.list')
    expect(lists.some((one) => !one.chats.some((chat) => chat.id === 'th-2'))).toBe(true)
  })
})

describe('places.archiveAfter', () => {
  it('turns the server’s Inbox mode on with the days, and off for never', async () => {
    const e = engine()
    e.places.handle({ type: 'places.watch' })
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    expect(e.row('th-quiet')?.archived).toBe(false)
    expect(e.row('th-put')?.archived).toBe(true)

    e.places.handle({ type: 'places.archiveAfter', days: 7 })
    await wait()
    expect(e.asked('sidebar.updateSettings')).toEqual([{ mode: 'inbox', autoSettleDays: 7 }])
    expect(e.of('places.settings').at(-1)?.archiveAfter).toBe(7)
    // What the server settled by itself is put away now.
    expect(e.row('th-quiet')?.archived).toBe(true)

    e.places.handle({ type: 'places.archiveAfter', days: null })
    await wait()
    expect(e.asked('sidebar.updateSettings').at(-1)).toEqual({ mode: 'classic' })
    expect(e.of('places.settings').at(-1)?.archiveAfter).toBe(null)
    expect(e.row('th-quiet')?.archived).toBe(false)
  })

  it('reads the setting the server has', async () => {
    const e = engine({}, { mode: 'inbox', autoSettleDays: 14 })
    e.places.handle({ type: 'places.watch' })
    await wait()
    expect(e.of('places.settings').at(-1)?.archiveAfter).toBe(14)
  })
})

describe('engine.watch', () => {
  it('says how the line to the server is doing, and every change', async () => {
    const e = engine()
    e.places.handle({ type: 'engine.watch' })
    expect(e.of('engine.state').map((one) => one.state)).toEqual(['open'])
    e.transport.emitState('reconnecting')
    e.transport.emitState('open')
    expect(e.of('engine.state').map((one) => one.state)).toEqual(['open', 'reconnecting', 'open'])
  })
})

describe('chat.pin and chat.archive', () => {
  it('lists every chat with the server’s pin, and pins one at once', async () => {
    const e = engine()
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    expect(e.row('th-2')?.pinned).toBe(true)
    expect(e.row('th-1')?.pinned).toBe(false)
    e.chat.handle({ type: 'chat.pin', chat: 'th-1', pinned: true })
    await wait()
    expect(e.asked('thread.pin')).toEqual([{ threadId: 'th-1', pinned: true }])
    expect(e.row('th-1')?.pinned).toBe(true)
  })

  it('takes a pin the server refused back, and says so', async () => {
    const e = engine({
      'thread.pin': () => {
        throw new Error('no')
      },
    })
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.chat.handle({ type: 'chat.pin', chat: 'th-1', pinned: true })
    await wait()
    expect(e.row('th-1')?.pinned).toBe(false)
    expect(e.of('engine.notice').at(-1)?.text).toBe(NOT_PINNED)
  })

  it('archives a chat at once, and a message to it brings it back', async () => {
    const e = engine()
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.chat.handle({ type: 'chat.archive', chat: 'th-1', archived: true })
    await wait()
    expect(e.asked('thread.settle')).toEqual([{ threadId: 'th-1' }])
    expect(e.row('th-1')?.archived).toBe(true)
    // The server woke it (a message was sent to it).
    e.transport.emit('thread.lifecycle', { threadId: 'th-1', lifecycle: ACTIVE })
    await wait()
    expect(e.row('th-1')?.archived).toBe(false)
  })

  it('brings an archived chat back', async () => {
    const e = engine()
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.chat.handle({ type: 'chat.archive', chat: 'th-put', archived: false })
    await wait()
    expect(e.asked('thread.unsettle')).toEqual([{ threadId: 'th-put' }])
    expect(e.row('th-put')?.archived).toBe(false)
  })

  it('takes an archiving the server refused back, and says so', async () => {
    const e = engine({
      'thread.settle': () => {
        throw new Error('cannot hide a thread while its status is working')
      },
    })
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.chat.handle({ type: 'chat.archive', chat: 'th-1', archived: true })
    await wait()
    expect(e.row('th-1')?.archived).toBe(false)
    expect(e.of('engine.notice').at(-1)?.text).toBe(NOT_ARCHIVED)
  })

  it('snoozes a chat at once; back at its time it is unread and first', async () => {
    const e = engine()
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    const until = Date.now() + 3_600_000
    e.chat.handle({ type: 'chat.snooze', chat: 'th-1', until })
    await wait()
    expect(e.asked('thread.snooze')).toEqual([{ threadId: 'th-1', wakeAt: until }])
    expect(e.row('th-1')).toMatchObject({ snoozed: until, archived: false })
    const before = e.of('chat.list').length
    e.transport.emit('thread.lifecycle', {
      threadId: 'th-1',
      lifecycle: { state: 'active', keepActive: false, wokeAt: until },
      unread: true,
      lastActiveAt: until,
    })
    await wait()
    // In one list: it does not come back in its old place first.
    expect(e.of('chat.list')).toHaveLength(before + 1)
    expect(e.row('th-1')).toMatchObject({ unread: true, updated: until })
    expect(e.row('th-1')).not.toHaveProperty('snoozed')
  })

  it('marks a chat that comes back also when you read it before you snoozed it', async () => {
    const list = projectsList()
    Object.assign(list[0]!.sessions[0]!, { unread: true, status: 'ready' })
    const e = engine({ 'projects.list': () => ({ projects: list }), 'thread.history': () => ({}) })
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.chat.handle({ type: 'chat.read', chat: 'th-1', unread: false })
    await wait()
    expect(e.row('th-1')?.unread).toBe(false)
    const woken = (unread: boolean, lastActiveAt: number) =>
      e.transport.emit('thread.lifecycle', {
        threadId: 'th-1',
        lifecycle: ACTIVE,
        unread,
        lastActiveAt,
      })
    // Woken by hand it stays read, whatever the list read before said.
    woken(false, 400)
    await wait()
    expect(e.row('th-1')?.unread).toBe(false)
    woken(true, 500)
    await wait()
    expect(e.row('th-1')?.unread).toBe(true)
  })

  it('wakes a chat now, and says when it could not snooze one', async () => {
    const e = engine({
      'thread.snooze': () => {
        throw new Error('cannot hide a thread while its status is working')
      },
    })
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.chat.handle({ type: 'chat.snooze', chat: 'th-1', until: Date.now() + 1000 })
    await wait()
    expect(e.row('th-1')).not.toHaveProperty('snoozed')
    expect(e.of('engine.notice').at(-1)?.text).toBe(NOT_SNOOZED)
    e.transport.emit('thread.lifecycle', {
      threadId: 'th-1',
      lifecycle: { state: 'snoozed', snoozedAt: 1, wakeAt: 5000 },
    })
    e.chat.handle({ type: 'chat.snooze', chat: 'th-1', until: null })
    await wait()
    expect(e.asked('thread.unsnooze')).toEqual([{ threadId: 'th-1' }])
    expect(e.row('th-1')).not.toHaveProperty('snoozed')
  })

  it('tells the server when an archiving or a snooze is taken back', async () => {
    const e = engine()
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.chat.handle({ type: 'chat.archive', chat: 'th-put', archived: false, undo: true })
    e.chat.handle({ type: 'chat.snooze', chat: 'th-1', until: Date.now() + 1000 })
    await wait()
    e.chat.handle({ type: 'chat.snooze', chat: 'th-1', until: null, undo: true })
    await wait()
    expect(e.asked('thread.unsettle')).toEqual([{ threadId: 'th-put', undo: true }])
    expect(e.asked('thread.unsnooze')).toEqual([{ threadId: 'th-1', undo: true }])
  })

  it('says that chats cannot be saved on a full disk', async () => {
    const e = engine()
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.transport.emit('storage.full', {})
    await wait()
    expect(e.of('engine.notice').map((one) => one.text)).toEqual([DISK_FULL])
  })

  it('says why a chat was not deleted', async () => {
    const e = engine({
      'thread.unsavedWork': () => ({ isolated: true, uncommitted: true }),
    })
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.chat.handle({ type: 'chat.delete', chat: 'th-1' })
    await wait(200)
    expect(e.asked('thread.delete')).toEqual([])
    expect(e.of('engine.notice').at(-1)?.text).toBe(NOT_DELETED_WORK)
    expect(e.row('th-1')).toBeDefined()
    expect(e.of('chat.deleted')).toEqual([{ type: 'chat.deleted', chat: 'th-1', gone: false }])
  })

  it('does not speak of changes when nobody could look for them', async () => {
    const e = engine({
      'thread.unsavedWork': () => ({ isolated: true, uncommitted: true, unchecked: true }),
    })
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.chat.handle({ type: 'chat.delete', chat: 'th-1' })
    await wait(200)
    expect(e.asked('thread.delete')).toEqual([])
    expect(e.of('engine.notice').at(-1)?.text).toBe(NOT_DELETED_UNCHECKED)
  })

  it('names the server’s reason when it keeps the chat', async () => {
    const reason = 'The chat “Tests” works in its checkout. Delete that chat first.'
    const e = engine({
      'thread.unsavedWork': () => ({ isolated: true, uncommitted: false }),
      'thread.discardWorktree': () => {
        throw new Error(reason)
      },
    })
    e.chat.handle({ type: 'chat.watch' })
    await wait()
    e.chat.handle({ type: 'chat.delete', chat: 'th-1' })
    await wait(200)
    expect(e.asked('thread.delete')).toEqual([])
    expect(e.of('engine.notice').at(-1)?.text).toBe(`${NOT_DELETED} ${reason}`)
    expect(e.row('th-1')).toBeDefined()
  })
})
