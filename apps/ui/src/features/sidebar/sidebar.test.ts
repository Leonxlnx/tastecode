import type { ChatSummary, Place } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import { listed, organize, pinsOf, projectsOf, type Chat, type View } from '../../chats'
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
})

describe('pinsOf', () => {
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
  it('lists the server’s projects by their names there, pinned first, empty ones too', () => {
    const chats = [listed(summary({ id: 'a' })), listed(summary({ id: 'b', cwd: '' }))]
    expect(projectsOf(chats, false, places).map((one) => one.name)).toEqual([
      'Site',
      'empty',
      'The app',
      'No folder',
    ])
  })
  it('without them, lists the chats’ folders as before', () => {
    const chats = [listed(summary({ id: 'a' }))]
    expect(projectsOf(chats, false).map((one) => one.name)).toEqual(['app'])
  })
})

describe('organize', () => {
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
