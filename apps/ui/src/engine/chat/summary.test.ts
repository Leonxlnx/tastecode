import { describe, expect, it } from 'vitest'
import type { ServerProject, ServerSession } from '../core/types'
import { summaryOf } from './summary'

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
