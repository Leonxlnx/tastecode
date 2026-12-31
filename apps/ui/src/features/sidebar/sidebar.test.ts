import type { ChatSummary, Place } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import { listed, marked, organize, pinsOf, projectsOf, type Chat, type View } from '../../chats'
import { archivable } from '../../desktopMenu'
import { deleteChatsDetail, removeDetail } from './words'

// The icons' running marks are drawn by a worker the page bundles; nothing here draws.
vi.mock('../../running', () => ({ drawRunning: () => {} }))

const summary = (over: Partial<ChatSummary> & { id: string }): ChatSummary => ({
  title: over.id,
  cwd: 'E:/work/app',
  agent: 'codex',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
  ...over,
})

const VIEW: View = { organize: 'project', sort: 'updated', collapsed: [], more: [] }

describe('listed', () => {
  it('carries the server’s pin and archiving, and nothing where the host says none', () => {
    expect(listed(summary({ id: 'a', pinned: true, archived: false }))).toMatchObject({
      pinned: true,
      archived: false,
    })
    const plain = listed(summary({ id: 'b' }))
    expect('pinned' in plain || 'archived' in plain).toBe(false)
  })

  it('reads a chat cut when the app closed as stopped, not new, until something else happens', () => {
    expect(listed(summary({ id: 'a', stopped: true, unread: true })).status).toBe('stopped')
    expect(listed(summary({ id: 'b', stopped: true })).status).toBe('stopped')
    // A turn running or failing since says more than the cut.
    expect(listed(summary({ id: 'c', stopped: true, state: 'running' })).status).toBe('running')
    expect(listed(summary({ id: 'd', stopped: true, state: 'failed' })).status).toBe('failed')
    expect(listed(summary({ id: 'e', unread: true })).status).toBe('ready')
  })

  it('keeps a chat at work while its helpers go on after the turn', () => {
    const status = (over: Partial<ChatSummary>) => listed(summary({ id: 'a', ...over })).status
    const helpers = { agents: 1, commands: 0, since: 1, busy: true }
    expect(status({ background: helpers })).toBe('running')
    expect(status({ background: helpers, unread: true })).toBe('running')
    // What asks for you comes first.
    expect(status({ background: helpers, state: 'waiting' })).toBe('waiting')
    expect(status({ background: helpers, state: 'failed' })).toBe('failed')
    // A command says less than an answer you have not read, and nothing once it is old.
    const command = { agents: 0, commands: 1, since: 1, newestCommandAt: 1, busy: true }
    expect(status({ background: command, unread: true })).toBe('ready')
    expect(status({ background: command })).toBe('running')
    expect(status({ background: { ...command, busy: false } })).toBe('idle')
  })

  it('reads a chat whose background work was lost as stopped, once its answer was read', () => {
    const lost = { count: 1, names: ['pnpm test'] }
    expect(listed(summary({ id: 'a', lost })).status).toBe('stopped')
    // The only sign of an answer you have not read, also after a restart.
    expect(listed(summary({ id: 'a', lost, unread: true })).status).toBe('ready')
    // A turn that was cut has no answer to read.
    expect(listed(summary({ id: 'a', lost, unread: true, stopped: true })).status).toBe('stopped')
  })

  it('says a chat needs you while a helper of it asks, at work or at rest', () => {
    const waiting = [
      { id: 'helper:h', kind: 'approval' as const, text: 'Beans', helper: 'h', since: 1 },
    ]
    const background = { agents: 1, commands: 0, since: 1, busy: true }
    for (const over of [{ state: 'running' as const }, { background }, { unread: true }]) {
      const chat = listed(summary({ id: 'a', ...over, waiting }))
      expect(chat.status).toBe('waiting')
      // The chat's own state stays what it is: its box and its Stop go by that.
      expect(chat.state).toBe(over.state ?? 'idle')
    }
    // A plan that waits is no question of a helper.
    const plan = [{ id: 'plan:t', kind: 'plan' as const, text: 'Plan', since: 1 }]
    expect(listed(summary({ id: 'a', waiting: plan })).status).toBe('idle')
  })

  it('lets a chat at rest be archived and marked, whatever goes on after its turn', () => {
    const offers = (over: Partial<ChatSummary>) => {
      const chat = listed(summary({ id: 'a', archived: false, ...over }))
      return [archivable(chat, false), marked(chat)]
    }
    const command = { agents: 0, commands: 1, since: 1, newestCommandAt: 1, busy: true }
    const helpers = { agents: 1, commands: 0, since: 1, busy: true }
    expect(offers({ background: command })).toEqual([true, 'unread'])
    expect(offers({ background: helpers })).toEqual([true, 'unread'])
    // Its row still shows the helper at work; the menu knows it is unread.
    expect(offers({ background: helpers, unread: true })).toEqual([true, 'read'])
    expect(offers({ lost: { count: 1, names: ['pnpm test'] } })).toEqual([true, 'unread'])
    // Not in a turn or waiting for you: the server turns those down.
    expect(offers({ background: helpers, state: 'running' })).toEqual([false, undefined])
    expect(offers({ background: helpers, state: 'waiting' })).toEqual([false, undefined])
    expect(offers({ stopped: true, unread: true })).toEqual([true, undefined])
  })
})

describe('pinsOf', () => {
  it('keeps local moves first and restores the source order for the other pins', () => {
    const pinned = ['aa', 'aZ', 'ac', 'ab'].map((id) =>
      listed(summary({ id, pinned: true, pinOrder: id })),
    )
    expect(pinsOf(['ac'], pinned)).toEqual(['ac', 'aZ', 'aa', 'ab'])
  })
  const chats: Chat[] = [
    listed(summary({ id: 'a', pinned: true })),
    listed(summary({ id: 'b', pinned: false })),
    listed(summary({ id: 'c', pinned: true })),
    { id: 'example', title: 'An example', project: 'demo', created: 1, updated: 1, status: 'idle' },
  ]
  it('keeps your order for what the server says is pinned, and adds what it pinned elsewhere', () => {
    expect(pinsOf(['c', 'b', 'example', 'gone'], chats)).toEqual(['c', 'example', 'a'])
  })
})

describe('projectsOf', () => {
  const places: Place[] = [
    { path: 'E:/work/app', name: 'The app', pinned: false, created: 1 },
    { path: 'E:/work/empty', name: 'empty', pinned: false, created: 2 },
    { path: 'E:/work/site', name: 'Site', pinned: true, created: 3 },
  ]
  it('lists the server’s projects, pinned first, then by their newest chat, empty ones last', () => {
    const chats = [listed(summary({ id: 'a' })), listed(summary({ id: 'b', cwd: '' }))]
    expect(projectsOf(chats, false, places).map((one) => one.name)).toEqual([
      'Site',
      'The app',
      'empty',
      'No folder',
    ])
  })
  it('orders projects by the sort, without counting archived chats', () => {
    const chats = [
      listed(summary({ id: 'a', cwd: '/alpha', created: 1, updated: 9 })),
      listed(summary({ id: 'b', cwd: '/beta', created: 5, updated: 5 })),
      listed(summary({ id: 'c', cwd: '/gamma', created: 3, updated: 3 })),
      listed(summary({ id: 'd', cwd: '/gamma', created: 99, updated: 99, archived: true })),
    ]
    const names = (sort: 'updated' | 'created') =>
      projectsOf(chats, false, null, [], sort).map((one) => one.name)
    expect(names('updated')).toEqual(['alpha', 'beta', 'gamma'])
    expect(names('created')).toEqual(['beta', 'gamma', 'alpha'])
  })
  it('without them, lists the chats’ folders as before', () => {
    const chats = [listed(summary({ id: 'a' }))]
    expect(projectsOf(chats, false).map((one) => one.name)).toEqual(['app'])
  })
})

describe('organize', () => {
  it('omits a folder only while its last visible chat is in Pinned', () => {
    const chats = [
      listed(summary({ id: 'first', pinned: true })),
      listed(summary({ id: 'last', pinned: true })),
      listed(summary({ id: 'later', snoozed: 500 })),
      listed(summary({ id: 'old', archived: true })),
      listed(summary({ id: 'other', cwd: 'E:/other' })),
    ]
    const projects = projectsOf(chats, false, [
      { path: 'E:/work/app', name: 'App', pinned: true, created: 1 },
      { path: 'E:/new', name: 'New', pinned: false, created: 2 },
    ])
    const draw = (pins: string[]) => organize(chats, pins, VIEW, 10, null, projects)
    const allPinned = draw(['last', 'first'])
    expect(allPinned.pinned.map((one) => one.id)).toEqual(['last', 'first'])
    expect(allPinned.sections.map((one) => one.key)).toEqual(['project:E:/other', 'project:E:/new'])
    expect(allPinned.snoozed.map((one) => one.id)).toEqual(['later'])
    expect(allPinned.archived.map((one) => one.id)).toEqual(['old'])
    expect(draw(['first']).sections[0]).toMatchObject({
      project: { name: 'App' },
      chats: [{ id: 'last' }],
    })
  })

  it('can leave only pins, including a chat with no folder, without a placeholder group', () => {
    const chats = [listed(summary({ id: 'solo', cwd: '' })), listed(summary({ id: 'work' }))]
    const projects = projectsOf(chats, false)
    const drawn = organize(chats, ['solo', 'work'], VIEW, 10, null, projects)
    expect(drawn.sections).toEqual([])
    expect(drawn.pinned).toEqual(chats)
    expect(organize(chats, ['work'], VIEW, 10, null, projects).sections[0]).toMatchObject({
      project: { name: 'No folder' },
    })
  })

  it('puts archived chats at the end, out of their project; a pinned one stays pinned', () => {
    const chats = [
      listed(summary({ id: 'live', updated: 5, pinned: false, archived: false })),
      listed(summary({ id: 'away', updated: 4, pinned: false, archived: true })),
      listed(summary({ id: 'kept', updated: 3, pinned: true, archived: true })),
    ]
    const drawn = organize(chats, ['kept'], VIEW, 10, null, projectsOf(chats, false))
    expect(drawn.pinned.map((one) => one.id)).toEqual(['kept'])
    expect(drawn.sections.flatMap((one) => one.chats.map((chat) => chat.id))).toEqual(['live'])
    expect(drawn.archived.map((one) => one.id)).toEqual(['away'])
  })

  it('slots a chat that isn’t in your order in by the date the list sorts by', () => {
    // An old chat with an answer just now, and a new one nothing happened in since.
    const chats = [
      listed(summary({ id: 'old', created: 1, updated: 90 })),
      listed(summary({ id: 'x', created: 50, updated: 60 })),
      listed(summary({ id: 'y', created: 40, updated: 50 })),
    ]
    const ids = (sort: View['sort']) =>
      organize(chats, [], { ...VIEW, sort }, 100, null, projectsOf(chats, false), {
        [chats[0]!.project]: ['x', 'y'],
      }).sections.flatMap((one) => one.chats.map((chat) => chat.id))
    expect(ids('updated')).toEqual(['old', 'x', 'y'])
    expect(ids('created')).toEqual(['x', 'y', 'old'])
  })

  it('groups days by the calendar, also when the clocks change', () => {
    const at = (day: number, hour: number) => new Date(2026, 9, day, hour, 30).getTime()
    const chats = [
      listed(summary({ id: 'today', updated: at(26, 0) })),
      listed(summary({ id: 'yesterday', updated: at(25, 0) })),
      listed(summary({ id: 'before', updated: at(24, 23) })),
    ]
    const drawn = organize(chats, [], { ...VIEW, organize: 'date' }, at(26, 12), null, [])
    expect(drawn.sections.map((one) => [one.key, one.chats.map((chat) => chat.id)])).toEqual([
      ['date:Today', ['today']],
      ['date:Yesterday', ['yesterday']],
      ['date:Previous 7 days', ['before']],
    ])
  })
})

describe('the project menu’s words', () => {
  const chat = (status: Chat['status']): Chat => ({
    id: status,
    title: status,
    project: 'E:/work/app',
    created: 1,
    updated: 1,
    status,
    real: true,
  })
  it('explains how to restore a removed project without implying data loss', () => {
    expect(removeDetail([])).toBe('Nothing is deleted. You can reopen the folder at any time.')
    expect(removeDetail([chat('idle')])).toBe(
      'Nothing is deleted. Reopen the folder to see your chat again.',
    )
    expect(removeDetail(Array(39).fill(chat('idle')))).toBe(
      'Nothing is deleted. Reopen the folder to see all 39 chats again.',
    )
  })
  it('warns separately about running chats and chats waiting for input', () => {
    expect(removeDetail([chat('idle'), chat('running')])).toBe(
      'Nothing is deleted. Reopen the folder to see both chats again.\n1 active chat will stop.',
    )
    expect(removeDetail([chat('waiting'), chat('running'), chat('idle')])).toMatch(
      /\n2 active chats will stop\.$/,
    )
  })
  it('counts the chats a delete takes', () => {
    expect(deleteChatsDetail(1)).toMatch(/^Its chat goes, with its messages./)
    expect(deleteChatsDetail(3)).toMatch(/^All 3 of its chats go/)
  })
})
