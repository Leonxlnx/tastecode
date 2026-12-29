import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { SessionDiff } from '@harness/contracts'
import { actions } from '../bridge/git'
import { changed, checkoutView, fileRows, gitError, pullRequestText } from '../view/git'
import { pathsFor } from './git'

const mock = vi.hoisted(() => ({ request: vi.fn(), phase: 'open' }))
vi.mock('./app', () => ({
  connection: { status: { get: () => ({ phase: mock.phase }) }, request: mock.request },
  projects: {
    state: {
      get: () => ({
        projects: [{ path: '/repo', sessions: [{ id: 'one', worktreePath: '/checkout' }] }],
      }),
    },
    refresh: vi.fn(),
  },
}))

const diff: SessionDiff = {
  threadId: 'workspace-x',
  version: 'first',
  files: [
    { path: 'new', previousPath: 'old', status: 'renamed', binary: false, hunks: [] },
    { path: 'other', status: 'added', binary: false, hunks: [] },
  ],
}
const repo = {
  available: true,
  headOid: 'hash',
  branch: 'fix',
  repository: 'me/repo',
  upstream: 'origin/fix',
  defaultBranch: 'main',
  ahead: 0,
  fetchedAt: 1,
}
const call = (type: string, fields: Record<string, unknown> = {}) =>
  actions['git.' + type]!({ type: 'git.' + type, threadId: 'one', ...fields })
beforeEach(() => {
  mock.phase = 'open'
  mock.request.mockReset().mockImplementation(async (method: string) => {
    if (method === 'workspace.branches') return { branches: ['fix', 'good'], tips: { good: 'tip' } }
    if (method === 'workspace.diff') return diff
    if (method === 'workspace.commitFiles') return { commit: 'hash', branch: 'fix' }
    if (method === 'pullRequests.forCheckout') return repo
    return {}
  })
})

describe('checkout', () => {
  it('starts with all files and carries only previously selected paths across a refresh', () => {
    expect(fileRows(diff).map((f) => f.selected)).toEqual([true, true])
    expect(fileRows(diff, ['gone', 'new']).map((f) => f.selected)).toEqual([true, false])
    expect(fileRows(diff, []).map((f) => f.selected)).toEqual([false, false])
    expect(pathsFor(diff, ['new'])).toEqual(['new', 'old'])
    expect(() => pathsFor(diff, ['gone'])).toThrow('selection')
    expect(() => pathsFor(diff, [])).toThrow('selection')
  })
  it('commits explicit paths even for Select All in a private checkout', async () => {
    const info = (await call('status')) as { version: string; path: string }
    expect(info.path).toBe('/checkout')
    await call('commit', { version: info.version, files: ['new', 'other'], message: 'test' })
    expect(mock.request).toHaveBeenLastCalledWith('workspace.commitFiles', {
      projectPath: '/repo',
      threadId: 'one',
      files: ['new', 'old', 'other'],
      expectedCheckout: { branch: 'fix', headOid: 'hash', version: 'first' },
      message: 'test',
    })
  })
  it('keeps the message when entering from chat and clears it on undo', async () => {
    const info = (await call('status')) as { version: string }
    await call('commit', { version: info.version, files: ['new'], message: 'Subject\n\nBody' })
    expect(await call('checkout')).toMatchObject({
      title: 'Subject',
      body: 'Body',
      last: { undo: 'hash' },
    })
    await call('undo', { version: info.version, commit: 'hash' })
    expect(await call('checkout')).toMatchObject({ title: '', body: '' })
  })
  it('retires Undo when the computer says the commit was already pushed', async () => {
    const info = (await call('status')) as { version: string }
    await call('commit', { version: info.version, files: ['new'], message: 'test' })
    mock.request
      .mockResolvedValueOnce(repo)
      .mockResolvedValueOnce(diff)
      .mockRejectedValueOnce(Error('This commit is pushed already, so it stays.'))
    await expect(call('undo', { version: info.version, commit: 'hash' })).rejects.toThrow(
      'pushed already',
    )
    expect(await call('status')).not.toHaveProperty('last.undo')
  })
  it('drafts only the checked files and validates branch input', async () => {
    const info = (await call('status')) as { version: string }
    await call('draft', { version: info.version, files: ['other'] })
    expect(mock.request).toHaveBeenLastCalledWith('backgroundModel.generateCommitMessage', {
      projectPath: '/repo',
      threadId: 'one',
      files: ['other'],
    })
    const branches = (await call('branches')) as { version: string }
    await expect(
      call('branch', { version: branches.version, branch: 'bad', create: 42 }),
    ).rejects.toThrow('Choose')
    await call('branch', { version: branches.version, branch: 'good', create: false })
    expect(mock.request).toHaveBeenLastCalledWith('workspace.switchBranch', {
      path: '/checkout',
      branch: 'good',
      expectedCheckout: { branch: 'fix', headOid: 'hash', version: 'first', targetOid: 'tip' },
    })
  })
  it('does not write after a new diff or a branch switch', async () => {
    const info = (await call('status')) as { version: string }
    for (const [checkout, files] of [
      [repo, { ...diff, version: 'later' }],
      [{ ...repo, branch: 'main' }, diff],
    ]) {
      mock.request.mockResolvedValueOnce(checkout).mockResolvedValueOnce(files)
      await expect(
        call('commit', { version: info.version, files: ['new'], message: 'test' }),
      ).rejects.toThrow(changed)
    }
    expect(
      mock.request.mock.calls.every(
        ([method]) => method === 'workspace.diff' || method === 'pullRequests.forCheckout',
      ),
    ).toBe(true)
  })
  it('refuses writes offline or when the push destination changed', async () => {
    const info = (await call('status')) as { key: string }
    mock.request.mockResolvedValueOnce({ ...repo, ahead: 1, upstream: 'other/fix' })
    await expect(call('push', { key: info.key, destination: 'origin/fix' })).rejects.toThrow(
      changed,
    )
    mock.phase = 'waiting'
    await expect(call('push', { key: info.key })).rejects.toThrow('Reconnect')
    expect(mock.request.mock.calls.some(([m]) => m === 'workspace.push')).toBe(false)
  })
  it('offers publish, push, then a pull request into the fork parent', () => {
    expect(checkoutView({ ...repo, upstream: 'origin/main' })).toMatchObject({
      destination: 'origin/fix',
      push: true,
      create: undefined,
    })
    expect(checkoutView({ ...repo, ahead: 2 })).toMatchObject({
      destination: 'origin/fix',
      push: true,
      create: undefined,
    })
    expect(
      checkoutView({ ...repo, target: { repository: 'up/repo', defaultBranch: 'dev' } }),
    ).toMatchObject({ push: false, create: { repository: 'up/repo', base: 'dev' } })
    expect(
      checkoutView({ ...repo, branch: 'main', upstream: 'origin/main' }).create,
    ).toBeUndefined()
    expect(checkoutView({ ...repo, available: false, reason: 'signed_out' }).notice).toContain(
      'sign in',
    )
    expect(pullRequestText('Title\r\n\r\nBody\n')).toEqual({ title: 'Title', body: 'Body' })
  })
  it('keeps git failures and explains identity and old servers', () => {
    expect(gitError(new Error('hook refused'))).toBe('hook refused')
    expect(gitError('Author identity unknown')).toContain('git config --global user.name')
    expect(gitError('unknown method workspace.commitFiles')).toBe(
      'Syntax’s server can’t do this yet.',
    )
  })
})

it('sends the displayed pull request and local revisions, and refuses an older host or changed head', async () => {
  const ref = { repository: 'me/repo', number: 1 }
  const detail = {
    ...ref,
    checksCheckout: true,
    localProjectPath: '/repo',
    state: 'OPEN',
    headRefOid: 'a'.repeat(40),
    permissions: {},
    mergeMethods: {},
    author: { login: 'test' },
    comments: [],
    reviews: [],
    reviewThreads: [],
    reviewers: [],
    requestedReviewers: [],
    checks: [],
  }
  const run = mock.request.getMockImplementation()!
  mock.request.mockImplementation(async (method: string) =>
    method === 'pullRequests.detail' ? detail : run(method),
  )
  const result = (await call('detail', ref)) as { localCheckout: Record<string, unknown> }
  const shown = { ...ref, ...result.localCheckout, head: detail.headRefOid }
  expect(result.localCheckout).toMatchObject({
    path: '/repo',
    version: 'first',
    branch: 'fix',
    headOid: 'hash',
  })
  await call('checkoutPull', shown)
  expect(mock.request).toHaveBeenLastCalledWith('pullRequests.checkout', {
    ...ref,
    path: '/repo',
    expectedHeadOid: shown.head,
    expectedCheckout: { branch: 'fix', headOid: 'hash', version: 'first' },
  })
  detail.headRefOid = 'b'.repeat(40)
  await expect(call('checkoutPull', shown)).rejects.toThrow('changed')
  detail.checksCheckout = false
  expect(await call('detail', ref)).not.toHaveProperty('localCheckout')
  await expect(call('checkoutPull', { ...shown, head: detail.headRefOid })).rejects.toThrow(
    'changed',
  )
  expect(
    mock.request.mock.calls.filter(([method]) => method === 'pullRequests.checkout'),
  ).toHaveLength(1)
})
