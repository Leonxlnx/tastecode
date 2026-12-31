import { describe, expect, it } from 'vitest'
import type { ServerProject, ServerSession } from '../core/types'
import { atWork, renewed, summaryOf, touchesActivity, track, type Live } from './summary'

const project: ServerProject = {
  path: 'E:/work/app',
  name: 'app',
  pinned: false,
  createdAt: 1,
  sessions: [],
}
const session = (over: Partial<ServerSession> = {}): ServerSession => ({
  id: 'th-1',
  title: 'A chat',
  provider: 'codex',
  createdAt: 1,
  running: false,
  ...over,
})
const more = { id: 'th-1', live: undefined, unread: false, kind: undefined, archived: false }

describe('summaryOf: a chat the app’s closing cut off', () => {
  it('says that it goes on by itself, until something is heard of it', () => {
    const cut = session({ stopped: true, goesOnSoon: true })
    expect(summaryOf(project, cut, more)).toMatchObject({ stopped: true, goesOnSoon: true })
    expect(summaryOf(project, session({ stopped: true }), more)).not.toHaveProperty('goesOnSoon')
    const lives = new Map<string, Live>()
    const turn = { id: 't2', threadId: 'th-1', status: 'running' as const, createdAt: 5 }
    track(lives, 'th-1', { type: 'turn.started', turn }, 5)
    const live = lives.get('th-1')
    expect(summaryOf(project, cut, { ...more, live })).not.toHaveProperty('goesOnSoon')
  })
})

describe('atWork: whether a chat’s agent has its program in use', () => {
  const now = 10_000_000
  const behind = (commands: number, newestCommandAt: number, agents = 0) =>
    session({ status: 'idle', background: { agents, commands, newestCommandAt } as never })

  it('says so while a turn runs or waits for you, whichever of list and events is newer', () => {
    expect(atWork(session({ status: 'working' }), undefined, now)).toBe(true)
    expect(atWork(session({ status: 'approval' }), undefined, now)).toBe(true)
    expect(atWork(session({ status: 'idle' }), undefined, now)).toBe(false)
    expect(atWork(session({ status: 'idle' }), renewed(undefined, true), now)).toBe(true)
    expect(atWork(session({ status: 'working', running: true }), renewed(undefined), now)).toBe(
      false,
    )
  })

  it('counts helpers and a young command after the turn, not a server left running', () => {
    expect(atWork(behind(0, 0, 1), undefined, now)).toBe(true)
    expect(atWork(behind(1, now - 60_000), undefined, now)).toBe(true)
    expect(atWork(behind(1, now - 3 * 3_600_000), undefined, now)).toBe(false)
  })
})

describe('summaryOf: the folder a chat works in', () => {
  it('names a chat’s own checkout, with its branch, beside the project folder', () => {
    const own = summaryOf(
      project,
      session({ worktreeBranch: 'tastecode/th-1', worktreePath: 'E:/checkouts/th-1/app' }),
      more,
    )
    expect(own).toMatchObject({
      cwd: 'E:/work/app',
      branch: 'tastecode/th-1',
      checkout: 'E:/checkouts/th-1/app',
    })
  })

  it('names no checkout for a chat in the project folder, or from a server that does not say', () => {
    expect(summaryOf(project, session(), more)).not.toHaveProperty('checkout')
    expect(
      summaryOf(project, session({ worktreeBranch: 'tastecode/th-1' }), more),
    ).not.toHaveProperty('checkout')
  })
})

describe('summaryOf: live turn activity time (S074)', () => {
  it('raises updated from turn.started and turn.completed so a replied chat moves to the top', () => {
    const lives = new Map<string, Live>()
    const older = session({ id: 'older', lastActiveAt: 1_000 })
    const newer = session({ id: 'newer', lastActiveAt: 2_000 })

    track(
      lives,
      'older',
      {
        type: 'turn.started',
        turn: { id: 't1', threadId: 'older', status: 'running', createdAt: 5_000 },
      },
      5_000,
    )
    const during = summaryOf(project, older, { ...more, id: 'older', live: lives.get('older') })
    const other = summaryOf(project, newer, { ...more, id: 'newer', live: undefined })
    expect(during.updated).toBe(5_000)
    expect(during.updated).toBeGreaterThan(other.updated)

    track(lives, 'older', { type: 'turn.completed', turnId: 't1', status: 'completed' }, 6_000)
    const after = summaryOf(project, older, { ...more, id: 'older', live: lives.get('older') })
    expect(after.updated).toBe(6_000)
    expect(renewed(lives.get('older')).updated).toBe(6_000)
  })

  it('uses separately tracked live activity time even after transient live state clears', () => {
    const older = session({ id: 'older', lastActiveAt: 1_000 })
    const withSeparate = summaryOf(project, older, { ...more, id: 'older', updated: 7_500 })
    expect(withSeparate.updated).toBe(7_500)

    const caughtUp = session({ id: 'older', lastActiveAt: 9_000 })
    expect(summaryOf(project, caughtUp, { ...more, id: 'older', updated: 7_500 }).updated).toBe(
      9_000,
    )
  })

  it('identifies turn activity events that advance sidebar time', () => {
    expect(
      touchesActivity({
        type: 'turn.started',
        turn: { id: 't1', threadId: 'th-1', status: 'running', createdAt: 1 },
      }),
    ).toBe(true)
    expect(touchesActivity({ type: 'turn.completed', turnId: 't1', status: 'completed' })).toBe(
      true,
    )
    expect(touchesActivity({ type: 'thread.error', threadId: 'th-1', message: 'boom' })).toBe(true)
    expect(touchesActivity({ type: 'approval.resolved', id: 'a1' })).toBe(false)
  })
})
