import { describe, expect, it, vi } from 'vitest'
import type { Source } from '../state/catalog'
import type { Session } from '../state/projects'

vi.mock('../../modules/tastecode-link', () => ({ TasteLink: {} }))

const { chatsView } = await import('./chats')

const session = (id: string, patch: Partial<Session> = {}): Session => ({
  id,
  title: id,
  provider: 'codex',
  createdAt: 1_000,
  running: false,
  ...patch,
})

describe('chat list', () => {
  it('keeps private folders separate on disk and out of project headings', () => {
    const view = chatsView({
      status: 'ready',
      error: undefined,
      activity: {},
      projects: ['one', 'two', 'No project'].map((name, index) => ({
        path: '/' + name,
        name,
        chat: index < 2,
        pinned: false,
        createdAt: 1,
        sessions: [session(name)],
      })),
    })
    expect(view.chats.map((chat) => [chat.projectPath, chat.projectName])).toEqual([
      ['/one', ''],
      ['/two', ''],
      ['/No project', 'No project'],
    ])
  })

  it('puts chats waiting for you first, then the most recent', () => {
    const view = chatsView({
      status: 'ready',
      error: undefined,
      activity: { recent: 9_000 },
      projects: [
        {
          path: '/p',
          name: 'p',
          pinned: false,
          createdAt: 1,
          sessions: [
            session('old'),
            session('recent'),
            session('asks', { status: 'approval' }),
            session('snoozed', { lifecycle: { state: 'snoozed', snoozedAt: 1, wakeAt: 99 } }),
            session('done', {
              createdAt: 5_000,
              lifecycle: { state: 'settled', settledAt: 6_000, reason: 'manual' },
            }),
          ],
        },
      ],
    })
    expect(view.chats.map((chat) => [chat.id, chat.state, chat.archived])).toEqual([
      ['asks', 'approval', false],
      ['recent', 'idle', false],
      ['done', 'idle', true],
      ['old', 'idle', false],
      ['snoozed', 'idle', false],
    ])
    expect(view.chats.at(-1)?.wakeAt).toBe(99)
    expect(view.projects).toEqual([{ path: '/p', name: 'p', pinned: false, chats: 4 }])
  })

  it('archives quiet chats only when the computer is set to, as the desktop does', () => {
    const state = {
      status: 'ready' as const,
      error: undefined,
      activity: {},
      projects: [
        {
          path: '/p',
          name: 'p',
          pinned: false,
          createdAt: 1,
          sessions: [
            session('quiet', {
              pinned: true,
              lifecycle: { state: 'settled', settledAt: 2, reason: 'inactivity' },
            }),
            session('put away', {
              lifecycle: { state: 'settled', settledAt: 2, reason: 'manual' },
            }),
          ],
        },
      ],
    }
    const archived = (sidebar?: 'classic' | 'inbox') =>
      chatsView({ ...state, sidebar }).chats.map((chat) => [chat.id, chat.archived, chat.quiet])
    expect(archived()).toEqual([
      ['quiet', false, true],
      ['put away', true, true],
    ])
    expect(archived('classic')).toEqual(archived())
    expect(archived('inbox').map((chat) => chat[1])).toEqual([true, true])
    expect(chatsView({ ...state, sidebar: 'classic' }).projects[0]?.chats).toBe(1)
    expect(chatsView({ ...state, sidebar: 'inbox' }).projects[0]?.chats).toBe(0)
  })

  it('puts waiting chats first, then pinned, working and the most recent within each', () => {
    const view = chatsView({
      status: 'ready',
      error: undefined,
      activity: {},
      projects: [
        {
          path: '/p',
          name: 'p',
          pinned: false,
          createdAt: 1,
          sessions: [
            session('quiet'),
            session('pinned-asks', { pinned: true, status: 'approval' }),
            session('desktop', { lastActiveAt: 8_000 }),
            session('works', { running: true }),
            session('asks', { status: 'input' }),
            session('pinned-old', { pinned: true }),
            session('pinned-works', { pinned: true, status: 'working' }),
          ],
        },
      ],
    })
    expect(view.chats.map((chat) => chat.id)).toEqual([
      'pinned-asks',
      'asks',
      'pinned-works',
      'pinned-old',
      'works',
      'desktop',
      'quiet',
    ])
  })

  it('keeps each chat once across projects, including pinned requests and sleeping chats', () => {
    const view = chatsView({
      status: 'ready',
      error: undefined,
      activity: {},
      previews: new Map([
        ['3', { kind: 'input', text: 'Which folder?' }],
        ['4', { kind: 'approval', text: 'Stale command' }],
      ]),
      projects: Array.from({ length: 10 }, (_, project) => ({
        path: '/' + project,
        name: 'Same name',
        pinned: false,
        createdAt: 1,
        sessions: Array.from({ length: 100 }, (_, index) => {
          const id = String(project * 100 + index)
          return session(id, {
            pinned: index < 4,
            status: index === 3 ? 'input' : 'idle',
            lifecycle:
              index === 0 ? { state: 'snoozed', snoozedAt: 1, wakeAt: 100 - project } : undefined,
          })
        }),
      })),
    })
    expect(new Set(view.chats.map((chat) => chat.id)).size).toBe(1000)
    expect(view.chats.slice(0, 10).every((chat) => chat.state === 'input')).toBe(true)
    expect(view.chats.slice(10, 30).every((chat) => chat.pinned)).toBe(true)
    expect(view.chats.slice(30, 990).every((chat) => !chat.pinned)).toBe(true)
    expect(view.chats.slice(-10).map((chat) => chat.wakeAt)).toEqual([
      91, 92, 93, 94, 95, 96, 97, 98, 99, 100,
    ])
    expect(view.chats.find((chat) => chat.id === '3')?.requestPreview).toBe('Which folder?')
    expect(view.chats.find((chat) => chat.id === '4')?.requestPreview).toBeNull()
  })

  it('reads a running chat without an inbox status as working', () => {
    const view = chatsView({
      status: 'ready',
      error: undefined,
      activity: {},
      projects: [
        {
          path: '/p',
          name: 'p',
          pinned: false,
          createdAt: 1,
          sessions: [session('x', { running: true, title: ' ' })],
        },
      ],
    })
    expect(view.chats[0]).toMatchObject({ state: 'working', title: 'New chat' })
  })
})

describe('what a chat runs on', () => {
  it('names the agent and the model, as the picker does', () => {
    const sources = [
      {
        provider: 'claude-code',
        key: 'claude-code',
        name: 'Claude Code',
        capabilities: undefined,
        status: 'ready',
        models: [{ id: 'claude-opus-5-5', displayName: 'Opus 5.5', isDefault: true }],
      },
    ] as unknown as Source[]
    const view = chatsView(
      {
        status: 'ready',
        error: undefined,
        activity: {},
        projects: [
          {
            path: '/p',
            name: 'p',
            pinned: false,
            createdAt: 1,
            sessions: [
              session('listed', { provider: 'claude-code', model: 'claude-opus-5-5' }),
              session('own', { provider: 'claude-code', model: 'my-model', accountId: 'work' }),
              session('default', { provider: 'claude-code' }),
              session('unknown', { provider: 'codex' }),
            ],
          },
        ],
      },
      sources,
    )
    const named = Object.fromEntries(
      view.chats.map((chat) => [chat.id, [chat.sourceName, chat.modelName, chat.mark]]),
    )
    expect(named).toEqual({
      listed: ['Claude Code', 'Opus 5.5', 'anthropic'],
      own: ['Claude Code', 'My-Model', 'anthropic'],
      default: ['Claude Code', 'Opus 5.5', 'anthropic'],
      unknown: ['Codex', null, 'openai'],
    })
  })
})
