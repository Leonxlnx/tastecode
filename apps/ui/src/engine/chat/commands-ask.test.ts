import { describe, expect, it } from 'vitest'
import type { ServerProject, ServerSession } from '../core/types'
import { commandAskKey, commandEcho, commandKey, resolveCommandTarget } from './commands-ask'

const session = (id: string, over: Partial<ServerSession> = {}): ServerSession => ({
  id,
  title: id,
  provider: 'codex',
  createdAt: 1,
  running: false,
  lastActiveAt: 1,
  ...over,
})

const project = (path: string, sessions: ServerSession[]): ServerProject => ({
  path,
  name: path,
  pinned: false,
  createdAt: 1,
  sessions,
})

describe('commands-ask (S075)', () => {
  it('keys caches distinctly by folder, agent, account, and chat', () => {
    expect(commandKey('/app', 'codex', 'default', 'c1')).not.toBe(
      commandKey('/app', 'claude-code', 'default', 'c1'),
    )
    expect(commandKey('/app', 'codex', 'acc-1', 'c1')).not.toBe(
      commandKey('/app', 'codex', 'acc-2', 'c1'),
    )
    expect(commandAskKey({ cwd: '/app', agent: 'codex' })).toBe(commandKey('/app', 'codex'))
    expect(commandEcho({ cwd: '/app', agent: 'codex', account: 'work', chat: 'c1' })).toEqual({
      cwd: '/app',
      agent: 'codex',
      account: 'work',
      chat: 'c1',
    })
  })

  it('uses the explicit selected agent instead of the folder’s newest chat', () => {
    const codexOld = session('th-codex', { provider: 'codex', lastActiveAt: 10 })
    const claudeNew = session('th-claude', { provider: 'claude-code', lastActiveAt: 200 })
    const projects = [project('/app', [codexOld, claudeNew])]

    // Older Codex chat in a folder whose newest chat is Claude Code.
    const olderChat = resolveCommandTarget(
      { cwd: '/app', agent: 'codex', chat: 'th-codex' },
      {
        projectsKnown: true,
        rosterKnown: true,
        projects,
        sessionByUiId: (id) => (id === 'th-codex' ? codexOld : undefined),
        defaultSource: 'claude-code',
      },
    )
    expect(olderChat).toEqual({
      status: 'ready',
      source: 'codex',
      provider: 'codex',
      threadId: 'th-codex',
    })

    // New chat with Codex picked while Claude Code is newest in folder.
    const newChat = resolveCommandTarget(
      { cwd: '/app', agent: 'codex' },
      {
        projectsKnown: true,
        rosterKnown: true,
        projects,
        sessionByUiId: () => undefined,
        defaultSource: 'claude-code',
      },
    )
    expect(newChat).toEqual({ status: 'ready', source: 'codex', provider: 'codex' })
  })

  it('resolves a worktree checkout chat to its own agent and threadId instead of the default agent', () => {
    const claudeWorktree = session('th-wt', {
      provider: 'claude-code',
      worktreePath: '/worktrees/th-wt',
      lastActiveAt: 50,
    })
    const projects = [project('/app', [claudeWorktree])]

    // With chat id (and even if agent wasn't passed explicitly):
    const byChat = resolveCommandTarget(
      { cwd: '/worktrees/th-wt', chat: 'th-wt' },
      {
        projectsKnown: true,
        rosterKnown: true,
        projects,
        sessionByUiId: (id) => (id === 'th-wt' ? claudeWorktree : undefined),
        defaultSource: 'codex',
      },
    )
    expect(byChat).toEqual({
      status: 'ready',
      source: 'claude-code',
      provider: 'claude-code',
      threadId: 'th-wt',
    })

    // Even with only the worktree path, matching worktreePath finds the right session:
    const byPath = resolveCommandTarget(
      { cwd: '/worktrees/th-wt' },
      {
        projectsKnown: true,
        rosterKnown: true,
        projects,
        sessionByUiId: () => undefined,
        defaultSource: 'codex',
      },
    )
    expect(byPath).toEqual({
      status: 'ready',
      source: 'claude-code',
      provider: 'claude-code',
      threadId: 'th-wt',
    })
  })

  it('omits threadId when the picker switches an open chat to another agent', () => {
    const codexChat = session('th-codex', { provider: 'codex' })
    const result = resolveCommandTarget(
      { cwd: '/app', agent: 'claude-code', chat: 'th-codex' },
      {
        projectsKnown: true,
        rosterKnown: true,
        projects: [project('/app', [codexChat])],
        sessionByUiId: () => codexChat,
        defaultSource: 'codex',
      },
    )
    expect(result).toEqual({ status: 'ready', source: 'claude-code', provider: 'claude-code' })
  })

  it('holds startup requests as pending until projects and roster are known', () => {
    expect(
      resolveCommandTarget(
        { cwd: '/app' },
        {
          projectsKnown: false,
          rosterKnown: false,
          projects: [],
          sessionByUiId: () => undefined,
          defaultSource: undefined,
        },
      ),
    ).toEqual({ status: 'pending' })

    expect(
      resolveCommandTarget(
        { cwd: '/app', agent: 'codex', chat: 'th-1' },
        {
          projectsKnown: false,
          rosterKnown: true,
          projects: [],
          sessionByUiId: () => undefined,
          defaultSource: 'codex',
        },
      ),
    ).toEqual({ status: 'pending' })

    expect(
      resolveCommandTarget(
        { cwd: '' },
        {
          projectsKnown: false,
          rosterKnown: false,
          projects: [],
          sessionByUiId: () => undefined,
          defaultSource: undefined,
        },
      ),
    ).toEqual({ status: 'none' })
  })
})
