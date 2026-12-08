// @vitest-environment happy-dom
import { parsePatchFiles } from '@pierre/diffs'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CheckoutPullRequestResult, PullRequestTarget, SessionDiff } from '@harness/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TestTransport } from '../../../../ui/src/engine/lib/test-transport.js'
import { WorkspaceReview } from './WorkspaceReview.js'

vi.mock('@pierre/diffs', { spy: true })
vi.mock('@pierre/diffs/react', () => ({
  CodeView: ({ items }: { items: Array<{ fileDiff: { name: string } }> }) => (
    <div>{items.map((item) => item.fileDiff.name).join(', ')}</div>
  ),
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('WorkspaceReview', () => {
  it('reuses parsed files across filter edits until the next diff arrives', async () => {
    const files = ['src/a.ts', 'docs/b.md'].map((path) => ({
      path,
      status: 'added' as const,
      binary: false,
      hunks: [],
    }))
    let diff: SessionDiff = { threadId: 'w', version: 'first', files }
    const parse = vi.mocked(parsePatchFiles)
    parse.mockClear()
    render(
      <WorkspaceReview
        transport={
          new TestTransport(async (method: string) => {
            if (method === 'workspace.diff') return diff
            throw new Error(method)
          })
        }
        projectPath="/repo"
        branch="main"
        theme="dark"
      />,
    )
    const input = await screen.findByRole('textbox', { name: 'Filter changed files' })
    expect(parse).toHaveBeenCalledTimes(2)
    for (const value of ['s', ' SRC ', 'missing', 'd', '']) {
      fireEvent.change(input, { target: { value } })
    }
    expect(screen.getByText('src/a.ts, docs/b.md')).toBeTruthy()
    expect(parse).toHaveBeenCalledTimes(2)
    diff = { ...diff, version: 'second', files: [files[0]!] }
    fireEvent.click(screen.getByRole('button', { name: 'Refresh diff' }))
    await screen.findByText('src/a.ts')
    expect(parse).toHaveBeenCalledTimes(3)
  })

  it('loads the active checkout diff without requiring an isolated thread', async () => {
    const diff = {
      threadId: 'workspace-checkout',
      version: 'tree-1',
      files: [
        {
          path: 'src/index.ts',
          status: 'modified',
          binary: false,
          hunks: [
            {
              id: 'hunk-1',
              header: '@@ -1 +1 @@',
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: [
                { kind: 'deletion', oldLine: 1, text: 'old' },
                { kind: 'addition', newLine: 1, text: 'new' },
              ],
            },
          ],
        },
      ],
    } satisfies SessionDiff
    const request = vi.fn(async () => diff)

    render(
      <WorkspaceReview
        transport={new TestTransport(request)}
        projectPath="/repo"
        branch="main"
        theme="dark"
      />,
    )

    expect(await screen.findByText('src/index.ts')).toBeTruthy()
    expect(request).toHaveBeenCalledWith('workspace.diff', { projectPath: '/repo' })
    expect(screen.queryByText(/isolated session/i)).toBeNull()
  })

  it('shows no change counts until the checkout’s diff has arrived', async () => {
    let answer!: (diff: SessionDiff) => void
    const pending = new Promise<SessionDiff>((resolve) => (answer = resolve))
    render(
      <WorkspaceReview
        transport={
          new TestTransport((method: string) =>
            method === 'workspace.diff' ? pending : Promise.reject(new Error(method)),
          )
        }
        projectPath="/repo"
        branch="main"
        theme="dark"
      />,
    )

    expect(await screen.findByText('main')).toBeTruthy()
    // Unknown, not zero: no "+0 −0, 0 files" while the diff is on its way.
    expect(screen.queryByLabelText('Diff statistics')).toBeNull()
    expect(screen.queryByText('0 files')).toBeNull()

    await act(async () => answer({ threadId: 'w', version: 'v', files: [] }))
    expect(screen.getByLabelText('Diff statistics').textContent).toBe('+0−0')
    expect(screen.getByText('0 files')).toBeTruthy()
  })

  it('names the whole branch on its truncated toolbar label', async () => {
    const branch = 'feature/a-branch-name-long-enough-to-truncate-in-a-narrow-panel'
    render(
      <WorkspaceReview
        transport={new TestTransport(async () => ({ threadId: 'w', version: 'v', files: [] }))}
        projectPath="/repo"
        branch={branch}
        theme="dark"
      />,
    )

    expect((await screen.findByText(branch)).getAttribute('title')).toBe(branch)
  })

  it('drafts a commit message through the configured background model', async () => {
    const diff = {
      threadId: 'thread-1',
      version: 'tree-1',
      files: [
        {
          path: 'src/index.ts',
          status: 'modified',
          binary: false,
          hunks: [],
        },
      ],
    } satisfies SessionDiff
    const request = vi.fn(async (method: string) => {
      if (method === 'workspace.diff') return diff
      if (method === 'backgroundModel.generateCommitMessage') {
        return { message: 'fix(review): keep commit drafts cheap' }
      }
      throw new Error(`unexpected method ${method}`)
    })

    render(
      <WorkspaceReview
        transport={new TestTransport(request)}
        projectPath="/repo"
        threadId="thread-1"
        branch="main"
        theme="dark"
      />,
    )

    await screen.findByText('src/index.ts')
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Draft commit message' }))

    expect(await screen.findByDisplayValue('fix(review): keep commit drafts cheap')).toBeTruthy()
    expect(request).toHaveBeenCalledWith('backgroundModel.generateCommitMessage', {
      projectPath: '/repo',
      threadId: 'thread-1',
    })
  })

  it('shows changes that could not be read as the empty state, with the reason', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'workspace.diff')
        throw new Error('/repo is not a git repository, so there is nothing to snapshot')
      throw new Error(`unexpected method ${method}`)
    })

    render(
      <WorkspaceReview
        transport={new TestTransport(request)}
        projectPath="/repo"
        threadId="thread-1"
        branch="main"
        theme="dark"
      />,
    )

    const alert = await screen.findByRole('alert')
    expect(alert.classList.contains('empty-state')).toBe(true)
    expect(within(alert).getByText('Changes could not be read')).toBeTruthy()
    expect(alert.textContent).toContain('is not a git repository')
  })

  it('reviews a provisional chat in the project checkout until its real id arrives', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'workspace.diff')
        return {
          threadId: 'workspace-checkout',
          version: 'tree-1',
          files: [{ path: 'src/index.ts', status: 'modified', binary: false, hunks: [] }],
        } satisfies SessionDiff
      if (method === 'backgroundModel.generateCommitMessage') return { message: 'chore: draft' }
      throw new Error(`unexpected method ${method}`)
    })

    render(
      <WorkspaceReview
        transport={new TestTransport(request)}
        projectPath="/repo"
        threadId="pending:new"
        branch="main"
        theme="dark"
      />,
    )

    expect(await screen.findByText('src/index.ts')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Draft commit message' }))
    expect(await screen.findByDisplayValue('chore: draft')).toBeTruthy()
    expect(request.mock.calls).toEqual([
      ['pullRequests.forCheckout', { projectPath: '/repo' }],
      ['workspace.diff', { projectPath: '/repo' }],
      ['backgroundModel.generateCommitMessage', { projectPath: '/repo' }],
    ])
  })

  it('drops a draft still being written when a refresh finds other changes', async () => {
    let diff: SessionDiff = {
      threadId: 'workspace-checkout',
      version: 'tree-1',
      files: [
        {
          path: 'src/index.ts',
          status: 'modified',
          binary: false,
          hunks: [],
        },
      ],
    }
    let finishDraft!: (value: { message: string }) => void
    const draft = new Promise<{ message: string }>((resolve) => {
      finishDraft = resolve
    })
    const request = vi.fn((method: string) => {
      if (method === 'workspace.diff') return Promise.resolve(diff)
      if (method === 'backgroundModel.generateCommitMessage') return draft
      return Promise.reject(new Error(`unexpected method ${method}`))
    })

    render(
      <WorkspaceReview
        transport={new TestTransport(request)}
        projectPath="/repo"
        branch="main"
        theme="dark"
      />,
    )

    await screen.findByText('src/index.ts')
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    const generate = screen.getByRole('button', { name: 'Draft commit message' })
    fireEvent.click(generate)
    diff = { ...diff, version: 'tree-2' }
    fireEvent.click(screen.getByRole('button', { name: 'Refresh diff' }))
    await waitFor(() => expect((generate as HTMLButtonElement).disabled).toBe(false))
    await act(async () => finishDraft({ message: 'stale draft' }))

    expect(screen.queryByDisplayValue('stale draft')).toBeNull()
  })

  it('refreshes after a turn in this chat completes and after a reconnect', async () => {
    vi.useFakeTimers()
    let diff: SessionDiff = { threadId: 'thread-1', version: 'tree-1', files: [] }
    const transport = new TestTransport((method) => {
      if (method === 'workspace.diff') return diff
      throw new Error(`unexpected method ${method}`)
    })
    const completeTurn = (threadId: string) =>
      transport.emit('thread.event', {
        threadId,
        event: { type: 'turn.completed', turnId: 'turn', status: 'completed' },
      })
    const diffRequests = () =>
      transport.requests.filter((request) => request.method === 'workspace.diff').length

    render(
      <WorkspaceReview
        transport={transport}
        projectPath="/repo"
        threadId="thread-1"
        branch="main"
        theme="dark"
      />,
    )
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByText('Working tree is clean')).toBeTruthy()

    diff = {
      threadId: 'thread-1',
      version: 'tree-2',
      files: [{ path: 'src/index.ts', status: 'modified', binary: false, hunks: [] }],
    }
    act(() => completeTurn('thread-2'))
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(diffRequests()).toBe(1)

    act(() => completeTurn('thread-1'))
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(diffRequests()).toBe(2)
    expect(screen.getByText('src/index.ts')).toBeTruthy()
    expect(screen.queryByText('Working tree is clean')).toBeNull()

    act(() => transport.emitState('open'))
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(diffRequests()).toBe(3)
  })

  it('keeps a commit draft across an automatic refresh until the changes differ', async () => {
    vi.useFakeTimers()
    const file: SessionDiff['files'][number] = {
      path: 'src/index.ts',
      status: 'modified',
      binary: false,
      hunks: [],
    }
    let diff: SessionDiff = { threadId: 'thread-1', version: 'tree-1', files: [file] }
    let finishDraft!: (value: { message: string }) => void
    const transport = new TestTransport((method) => {
      if (method === 'workspace.diff') return diff
      if (method === 'backgroundModel.generateCommitMessage')
        return new Promise((resolve) => {
          finishDraft = resolve
        })
      throw new Error(`unexpected method ${method}`)
    })
    render(
      <WorkspaceReview
        transport={transport}
        projectPath="/repo"
        threadId="thread-1"
        branch="main"
        theme="dark"
      />,
    )
    await act(() => vi.advanceTimersByTimeAsync(0))

    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Draft commit message' }))
    act(() => transport.emitState('open'))
    await act(() => vi.advanceTimersByTimeAsync(200))
    await act(async () => finishDraft({ message: 'fix: keep this draft' }))
    expect(screen.getByDisplayValue('fix: keep this draft')).toBeTruthy()

    act(() =>
      transport.emit('thread.event', {
        threadId: 'thread-1',
        event: { type: 'turn.completed', turnId: 'turn', status: 'completed' },
      }),
    )
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(screen.getByDisplayValue('fix: keep this draft')).toBeTruthy()

    diff = { threadId: 'thread-1', version: 'tree-2', files: [file] }
    act(() => transport.emitState('open'))
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(screen.queryByDisplayValue('fix: keep this draft')).toBeNull()

    // A message the user wrote is theirs: other changes do not erase it.
    fireEvent.change(screen.getByRole('textbox', { name: 'Commit message' }), {
      target: { value: 'fix: my own words' },
    })
    diff = { threadId: 'thread-1', version: 'tree-3', files: [file] }
    act(() => transport.emitState('open'))
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(screen.getByDisplayValue('fix: my own words')).toBeTruthy()
  })
})

const changed: SessionDiff = {
  threadId: 'thread-1',
  version: 'tree-1',
  files: [
    { path: 'src/index.ts', status: 'modified', binary: false, hunks: [] },
    { path: 'src/new.ts', status: 'added', binary: false, hunks: [] },
  ],
}
const clean: SessionDiff = { threadId: 'thread-1', version: 'tree-2', files: [] }
/** What the lookup answers for a HEAD that is on no branch. */
const detached: CheckoutPullRequestResult = { available: false, reason: 'detached', fetchedAt: 1 }

function lookup(overrides: Partial<CheckoutPullRequestResult> = {}): CheckoutPullRequestResult {
  return {
    available: true,
    branch: 'feature/review',
    repository: 'Leonxlnx/tastecode',
    defaultBranch: 'main',
    fetchedAt: 1,
    ...overrides,
  }
}

/** A checkout whose answers the test changes as git and GitHub would. */
function gitCheckout(initial: { diff: SessionDiff; checkout: CheckoutPullRequestResult }) {
  const state = { ...initial }
  const answers: Partial<Record<string, (params: unknown) => unknown>> = {}
  const transport = new TestTransport(async (method, params) => {
    if (method === 'workspace.diff') return state.diff
    if (method === 'pullRequests.forCheckout') return state.checkout
    const answer = answers[method]
    if (!answer) throw new Error(`unexpected method ${method}`)
    return answer(params)
  })
  const calls = (method: string) =>
    transport.requests.filter((request) => request.method === method).map((r) => r.params)
  return { state, answers, transport, calls }
}

function renderReview(
  transport: TestTransport,
  props: { turnRunning?: boolean; onOpenPullRequest?: (target: PullRequestTarget) => void } = {},
) {
  return render(
    <WorkspaceReview
      transport={transport}
      projectPath="/repo"
      threadId="thread-1"
      branch="feature/review"
      theme="dark"
      {...props}
    />,
  )
}

describe('WorkspaceReview git actions', () => {
  it.each([
    [true, false],
    [false, false],
    [false, true],
  ])(
    'discards edits when switching branch (commit pending: %s, discovered on refresh: %s)',
    async (pending, refreshed) => {
      const { state, transport, answers, calls } = gitCheckout({
        diff: changed,
        checkout: lookup({ branch: 'feature/a' }),
      })
      let finish!: () => void
      const gate = new Promise<void>((resolve) => {
        finish = resolve
      })
      answers['workspace.commit'] = async () => {
        await gate
        return { commit: 'c'.repeat(40) }
      }
      const review = (branch: string) => (
        <WorkspaceReview
          transport={transport}
          projectPath="/repo"
          threadId="thread-1"
          branch={branch}
          theme="dark"
        />
      )
      const view = render(review('feature/a'))
      await screen.findByText('src/index.ts, src/new.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      const field = screen.getByRole('textbox', { name: 'Commit message' })
      fireEvent.change(field, { target: { value: 'Submitted' } })
      fireEvent.click(screen.getByRole('button', { name: 'Commit 2 files' }))
      fireEvent.change(field, { target: { value: 'Only for A' } })
      const switchBranch = async () => {
        state.checkout = lookup({ branch: 'feature/b' })
        if (refreshed) {
          fireEvent.click(screen.getByRole('button', { name: 'Refresh diff' }))
          await screen.findByRole('button', { name: 'Publish feature/b to origin' })
        } else {
          view.rerender(review('feature/b'))
        }
      }
      if (pending) await switchBranch()
      await act(async () => finish())
      expect(calls('workspace.commit')[0]).toMatchObject({ message: 'Submitted' })
      // The commit happened in this checkout; only the edit stays behind.
      await screen.findByText('Committed ccccccc')
      if (!pending) await switchBranch()
      await screen.findByText('src/index.ts, src/new.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      expect(
        (screen.getByRole('textbox', { name: 'Commit message' }) as HTMLTextAreaElement).value,
      ).toBe('')
    },
  )

  it.each([
    ['a named branch to a detached HEAD', 'feature/a', lookup({ branch: 'feature/a' }), detached],
    ['a detached HEAD to a named branch', undefined, detached, lookup({ branch: 'feature/a' })],
    ['a detached HEAD to its old branch', 'feature/a', detached, lookup({ branch: 'feature/a' })],
    ['one detached revision to another', undefined, detached, detached],
  ] as const)(
    'drops an edit made during a commit when the checkout moves from %s',
    async (_name, branch, before, after) => {
      const { state, transport, answers } = gitCheckout({ diff: changed, checkout: before })
      let finish!: () => void
      const gate = new Promise<void>((resolve) => {
        finish = resolve
      })
      answers['workspace.commit'] = async () => {
        await gate
        state.diff = { ...changed, version: 'tree-next' }
        return { commit: 'c'.repeat(40) }
      }
      render(
        <WorkspaceReview
          transport={transport}
          projectPath="/repo"
          threadId="thread-1"
          branch={branch}
          theme="dark"
        />,
      )
      await screen.findByText('src/index.ts, src/new.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      const field = screen.getByRole('textbox', { name: 'Commit message' })
      fireEvent.change(field, { target: { value: 'Submitted' } })
      fireEvent.click(screen.getByRole('button', { name: 'Commit 2 files' }))
      fireEvent.change(field, { target: { value: 'Only for this checkout' } })
      await act(async () => finish())
      await screen.findByText('Committed ccccccc')
      state.checkout = after
      state.diff = { ...changed, version: 'tree-moved' }
      const lookups = () =>
        transport.requests.filter((request) => request.method === 'pullRequests.forCheckout')
      const seen = lookups().length
      fireEvent.click(screen.getByRole('button', { name: 'Refresh diff' }))
      await waitFor(() => expect(lookups()).toHaveLength(seen + 1))
      await act(async () => {})
      await screen.findByText('src/index.ts, src/new.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      expect(
        (screen.getByRole('textbox', { name: 'Commit message' }) as HTMLTextAreaElement).value,
      ).toBe('')
    },
  )

  it('keeps an edit made during a commit when a later lookup fails', async () => {
    const { state, transport, answers } = gitCheckout({
      diff: changed,
      checkout: lookup({ branch: 'feature/a' }),
    })
    answers['workspace.commit'] = async () => {
      fireEvent.change(screen.getByRole('textbox', { name: 'Commit message' }), {
        target: { value: 'Still mine' },
      })
      return { commit: 'c'.repeat(40) }
    }
    render(
      <WorkspaceReview
        transport={transport}
        projectPath="/repo"
        threadId="thread-1"
        branch="feature/a"
        theme="dark"
      />,
    )
    await screen.findByText('src/index.ts, src/new.ts')
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Commit message' }), {
      target: { value: 'Submitted' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Commit 2 files' }))
    await screen.findByText('Committed ccccccc')
    state.checkout = { available: false, reason: 'failed', fetchedAt: 2 }
    fireEvent.click(screen.getByRole('button', { name: 'Refresh diff' }))
    await screen.findByText('src/index.ts, src/new.ts')
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    expect(screen.getByDisplayValue('Still mine')).toBeTruthy()
  })

  it.each([
    ['during the commit', true],
    ['after the commit', false],
  ] as const)(
    'keeps a message typed after a commit across a branch change when the box was cleared %s',
    async (_name, clearedDuringCommit) => {
      const { state, transport, answers } = gitCheckout({
        diff: changed,
        checkout: lookup({ branch: 'feature/a' }),
      })
      let finish!: () => void
      const gate = new Promise<void>((resolve) => {
        finish = resolve
      })
      answers['workspace.commit'] = async () => {
        await gate
        state.diff = { ...changed, version: 'tree-next' }
        return { commit: 'c'.repeat(40) }
      }
      const review = (branch: string) => (
        <WorkspaceReview
          transport={transport}
          projectPath="/repo"
          threadId="thread-1"
          branch={branch}
          theme="dark"
        />
      )
      const view = render(review('feature/a'))
      await screen.findByText('src/index.ts, src/new.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      const field = () => screen.getByRole('textbox', { name: 'Commit message' })
      fireEvent.change(field(), { target: { value: 'first' } })
      fireEvent.click(screen.getByRole('button', { name: 'Commit 2 files' }))
      fireEvent.change(field(), { target: { value: 'x' } })
      if (clearedDuringCommit) fireEvent.change(field(), { target: { value: '' } })
      await act(async () => finish())
      await screen.findByText('Committed ccccccc')
      await screen.findByText('src/index.ts, src/new.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      if (!clearedDuringCommit) fireEvent.change(field(), { target: { value: '' } })
      // A message nobody submitted stays across a branch change, as it does on dev.
      fireEvent.change(field(), { target: { value: 'wip' } })
      state.checkout = lookup({ branch: 'feature/b' })
      view.rerender(review('feature/b'))
      await act(async () => {})
      expect((field() as HTMLTextAreaElement).value).toBe('wip')
    },
  )

  it.each([
    ['New chat', undefined, false],
    ['New chat', undefined, true],
    ['another starting chat', 'pending:b', false],
    ['another starting chat', 'pending:b', true],
  ] as const)(
    'drops an edit made during a commit in a starting chat on leaving for %s (%s, still committing: %s)',
    async (_name, next, stillCommitting) => {
      const { state, transport, answers } = gitCheckout({ diff: changed, checkout: lookup() })
      let finish!: () => void
      const gate = new Promise<void>((resolve) => {
        finish = resolve
      })
      answers['workspace.commit'] = async () => {
        await gate
        state.diff = { ...changed, version: 'tree-next' }
        return { commit: 'c'.repeat(40) }
      }
      const review = (threadId: string | undefined) => (
        <WorkspaceReview
          transport={transport}
          projectPath="/repo"
          threadId={threadId}
          branch="feature/review"
          theme="dark"
        />
      )
      const view = render(review('pending:a'))
      await screen.findByText('src/index.ts, src/new.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      const field = screen.getByRole('textbox', { name: 'Commit message' })
      fireEvent.change(field, { target: { value: 'Submitted' } })
      fireEvent.click(screen.getByRole('button', { name: 'Commit 2 files' }))
      fireEvent.change(field, { target: { value: 'Only for chat A' } })
      if (stillCommitting) view.rerender(review(next))
      await act(async () => finish())
      // The commit ran in the checkout both chats show, so it still reports there.
      await screen.findByText('Committed ccccccc')
      if (!stillCommitting) view.rerender(review(next))
      await screen.findByText('src/index.ts, src/new.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      expect(
        (screen.getByRole('textbox', { name: 'Commit message' }) as HTMLTextAreaElement).value,
      ).toBe('')
    },
  )

  it.each(['prop', 'refresh', 'chat'] as const)(
    'keeps a commit message nobody submitted across a %s change and back',
    async (kind) => {
      const { state, transport } = gitCheckout({
        diff: changed,
        checkout: lookup({ branch: 'feature/a' }),
      })
      const review = (branch: string, threadId: string | undefined) => (
        <WorkspaceReview
          transport={transport}
          projectPath="/repo"
          threadId={threadId}
          branch={branch}
          theme="dark"
        />
      )
      const view = render(review('feature/a', 'pending:a'))
      await screen.findByText('src/index.ts, src/new.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      fireEvent.change(screen.getByRole('textbox', { name: 'Commit message' }), {
        target: { value: 'Manual draft' },
      })
      const move = async (branch: string, threadId: string | undefined) => {
        if (kind === 'refresh') {
          state.checkout = lookup({ branch })
          fireEvent.click(screen.getByRole('button', { name: 'Refresh diff' }))
          await screen.findByRole('button', { name: `Publish ${branch} to origin` })
        } else if (kind === 'prop') view.rerender(review(branch, threadId))
        else view.rerender(review('feature/a', threadId))
      }
      await move('feature/b', undefined)
      expect(screen.getByDisplayValue('Manual draft')).toBeTruthy()
      await move('feature/a', 'pending:a')
      expect(screen.getByDisplayValue('Manual draft')).toBeTruthy()
    },
  )

  it.each([true, false])(
    'keeps the commit message edited during submission (clean: %s)',
    async (cleanAfterCommit) => {
      const { state, answers, transport, calls } = gitCheckout({
        diff: changed,
        checkout: lookup(),
      })
      let finish!: () => void
      const pending = new Promise<void>((resolve) => {
        finish = resolve
      })
      answers['workspace.commit'] = async () => {
        await pending
        state.diff = cleanAfterCommit ? clean : { ...changed, version: 'tree-next' }
        return { commit: 'c'.repeat(40) }
      }
      renderReview(transport)
      await screen.findByText('src/index.ts, src/new.ts')
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      const field = screen.getByRole('textbox', { name: 'Commit message' })
      fireEvent.change(field, { target: { value: 'First message' } })
      fireEvent.click(screen.getByRole('button', { name: 'Commit 2 files' }))
      fireEvent.change(field, { target: { value: 'Next message' } })
      await act(async () => finish())
      await screen.findByText('Committed ccccccc')
      expect(calls('workspace.commit')[0]).toMatchObject({ message: 'First message' })
      expect(screen.queryByRole('form', { name: 'Commit changes' })).toBeNull()
      if (cleanAfterCommit) {
        state.diff = { ...changed, version: 'new-work' }
        fireEvent.click(screen.getByRole('button', { name: 'Refresh diff' }))
        await screen.findByText('src/index.ts, src/new.ts')
      }
      fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
      expect(screen.getByDisplayValue('Next message')).toBeTruthy()
    },
  )

  it('clears only the submitted commit draft after an unchanged submission', async () => {
    const { answers, transport } = gitCheckout({ diff: changed, checkout: lookup() })
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    answers['workspace.commit'] = async () => {
      await pending
      return { commit: 'd'.repeat(40) }
    }
    renderReview(transport)
    await screen.findByText('src/index.ts, src/new.ts')
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    const field = screen.getByRole('textbox', { name: 'Commit message' })
    fireEvent.change(field, { target: { value: 'Submitted' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Commit changes' }))
    await act(async () => finish())
    await screen.findByText('Committed ddddddd')
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    expect(screen.getByRole('textbox', { name: 'Commit message' })).toHaveProperty('value', '')
  })

  it('commits the written message with untracked files, then shows the push', async () => {
    const { state, answers, transport, calls } = gitCheckout({
      diff: changed,
      checkout: lookup({ upstream: 'origin/feature/review', ahead: 0 }),
    })
    answers['workspace.commit'] = () => {
      state.diff = clean
      state.checkout = lookup({ upstream: 'origin/feature/review', ahead: 1 })
      return { commit: 'a'.repeat(40), branch: 'feature/review' }
    }
    renderReview(transport)

    await screen.findByText('src/index.ts, src/new.ts')
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    const submit = screen.getByRole('button', { name: 'Commit 2 files' })
    expect((submit as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByRole('textbox', { name: 'Commit message' }), {
      target: { value: 'feat: review commits\n\nWhy it matters.' },
    })
    fireEvent.click(submit)

    expect(await screen.findByText('Committed aaaaaaa to feature/review')).toBeTruthy()
    expect(calls('workspace.commit')).toEqual([
      {
        projectPath: '/repo',
        threadId: 'thread-1',
        message: 'feat: review commits\n\nWhy it matters.',
        includeUntracked: true,
      },
    ])
    expect(await screen.findByText('Working tree is clean')).toBeTruthy()
    expect(screen.queryByRole('form', { name: 'Commit changes' })).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Push 1 commit to origin/feature/review' }),
    ).toBeTruthy()
  })

  it('keeps the commit waiting while the chat works and shows why a commit failed', async () => {
    const { answers, transport } = gitCheckout({ diff: changed, checkout: lookup() })
    answers['workspace.commit'] = () => {
      throw new Error('lint failed: src/index.ts')
    }
    const view = renderReview(transport, { turnRunning: true })

    await screen.findByText('src/index.ts, src/new.ts')
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Commit message' }), {
      target: { value: 'fix: wait' },
    })
    const submit = screen.getByRole('button', { name: 'Commit 2 files' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    expect(submit.title).toBe('Wait until the chat finishes its turn.')

    view.rerender(
      <WorkspaceReview
        transport={transport}
        projectPath="/repo"
        threadId="thread-1"
        branch="feature/review"
        theme="dark"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Commit 2 files' }))
    expect((await screen.findByRole('alert')).textContent).toBe('lint failed: src/index.ts')
    expect(screen.getByDisplayValue('fix: wait')).toBeTruthy()
  })

  it('submits with the keyboard shortcut and closes on Escape', async () => {
    const { state, answers, transport, calls } = gitCheckout({ diff: changed, checkout: lookup() })
    answers['workspace.commit'] = () => {
      state.diff = clean
      return { commit: 'c'.repeat(40) }
    }
    renderReview(transport)

    await screen.findByText('src/index.ts, src/new.ts')
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    const field = screen.getByRole('textbox', { name: 'Commit message' })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: 'Commit message' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Commit message' }), {
      target: { value: 'chore: keys' },
    })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Commit message' }), {
      key: 'Enter',
      ctrlKey: true,
    })
    expect(await screen.findByText('Committed ccccccc')).toBeTruthy()
    expect(calls('workspace.commit')).toHaveLength(1)
  })
  it('publishes a branch that was never pushed and pushes new commits later', async () => {
    const { state, answers, transport, calls } = gitCheckout({ diff: clean, checkout: lookup() })
    answers['workspace.push'] = () => {
      state.checkout = lookup({ upstream: 'origin/feature/review', ahead: 0 })
      return { branch: 'feature/review', remote: 'origin' }
    }
    renderReview(transport)

    fireEvent.click(await screen.findByRole('button', { name: 'Publish feature/review to origin' }))
    expect(await screen.findByText('Pushed feature/review to origin')).toBeTruthy()
    expect(calls('workspace.push')).toEqual([{ projectPath: '/repo', threadId: 'thread-1' }])
    expect(calls('pullRequests.forCheckout').at(-1)).toEqual({
      projectPath: '/repo',
      threadId: 'thread-1',
      refresh: true,
    })
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^(?:Push|Publish) / })).toBeNull(),
    )
  })

  it('offers no push for a branch without upstream on another host', async () => {
    const { transport } = gitCheckout({
      diff: clean,
      checkout: { available: false, reason: 'no_remote', branch: 'main', fetchedAt: 1 },
    })
    renderReview(transport)
    expect(await screen.findByText('Working tree is clean')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^(?:Push|Publish) / })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create pull request' })).toBeNull()
  })

  it.each([
    ['Windows', { isComposing: true }, { ctrlKey: true }],
    ['macOS', { keyCode: 229 }, { metaKey: true }],
  ] as const)(
    'keeps PR candidate keys inside the input method on %s',
    async (_platform, ime, modifier) => {
      const { transport, calls, answers } = gitCheckout({
        diff: clean,
        checkout: lookup({ upstream: 'origin/feature/review', ahead: 0 }),
      })
      let finish!: () => void
      const pending = new Promise<void>((resolve) => {
        finish = resolve
      })
      answers['pullRequests.create'] = async () => {
        await pending
        return {
          repository: 'owner/repo',
          number: 42,
          url: 'https://github.com/owner/repo/pull/42',
        }
      }
      renderReview(transport)
      fireEvent.click(await screen.findByRole('button', { name: 'Create pull request' }))
      const title = screen.getByRole('textbox', { name: 'Pull request title' })
      const body = screen.getByRole('textbox', { name: 'Pull request description' })
      fireEvent.change(title, { target: { value: 'My title' } })
      fireEvent.change(body, { target: { value: 'My candidate' } })
      fireEvent.compositionStart(body)
      fireEvent.keyDown(body, { key: 'Escape', ...ime })
      expect(screen.getByDisplayValue('My candidate')).toBe(body)
      fireEvent.keyDown(title, { key: 'Enter', ...modifier, ...ime })
      expect(calls('pullRequests.create')).toHaveLength(0)
      fireEvent.compositionEnd(body)
      fireEvent.keyDown(body, { key: 'Escape', isComposing: false, keyCode: 27 })
      expect(screen.getByDisplayValue('My candidate')).toBe(body)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      fireEvent.keyDown(body, { key: 'Escape' })
      expect(screen.queryByRole('form', { name: 'Create pull request' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Create pull request' }))
      const freshTitle = screen.getByRole('textbox', { name: 'Pull request title' })
      fireEvent.change(freshTitle, { target: { value: 'Ready' } })
      fireEvent.keyDown(freshTitle, { key: 'Enter', ...modifier })
      expect(calls('pullRequests.create')).toHaveLength(1)
      await act(async () => finish())
      expect(await screen.findByText('Opened pull request #42')).toBeTruthy()
    },
  )

  it('opens a pull request from the last commit, then shows its chip', async () => {
    const pushed = lookup({ upstream: 'origin/feature/review', ahead: 1 })
    const { state, answers, transport, calls } = gitCheckout({ diff: changed, checkout: pushed })
    answers['workspace.commit'] = () => {
      state.diff = clean
      return { commit: 'b'.repeat(40), branch: 'feature/review' }
    }
    answers['pullRequests.create'] = () => {
      state.checkout = lookup({
        upstream: 'origin/feature/review',
        ahead: 0,
        pullRequest: {
          repository: 'Leonxlnx/tastecode',
          number: 1801,
          title: 'feat: review commits',
          url: 'https://github.com/Leonxlnx/tastecode/pull/1801',
          state: 'OPEN',
          isDraft: true,
          headRefName: 'feature/review',
        },
      })
      return {
        repository: 'Leonxlnx/tastecode',
        number: 1801,
        url: 'https://github.com/Leonxlnx/tastecode/pull/1801',
      }
    }
    const onOpenPullRequest = vi.fn()
    renderReview(transport, { onOpenPullRequest })

    await screen.findByText('src/index.ts, src/new.ts')
    fireEvent.click(screen.getByRole('button', { name: 'Commit changes' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Commit message' }), {
      target: { value: 'feat: review commits\n\nWhy it matters.' },
    })
    // Pushed and up to date only after this commit is pushed.
    state.checkout = lookup({ upstream: 'origin/feature/review', ahead: 0 })
    fireEvent.click(screen.getByRole('button', { name: 'Commit 2 files' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Create pull request' }))

    expect(screen.getByText('main')).toBeTruthy()
    expect(screen.getByDisplayValue('feat: review commits')).toBeTruthy()
    expect(screen.getByDisplayValue('Why it matters.')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Draft' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create draft' }))

    expect(await screen.findByText('Opened pull request #1801')).toBeTruthy()
    expect(calls('pullRequests.create')).toEqual([
      {
        projectPath: '/repo',
        threadId: 'thread-1',
        title: 'feat: review commits',
        body: 'Why it matters.',
        draft: true,
      },
    ])
    fireEvent.click(await screen.findByRole('button', { name: /^Pull request #1801: Draft/ }))
    expect(onOpenPullRequest).toHaveBeenCalledWith({
      repository: 'Leonxlnx/tastecode',
      number: 1801,
    })
    expect(screen.queryByRole('button', { name: 'Create pull request' })).toBeNull()
  })

  it("follows a running turn's edits with the diff alone, and not while hidden", async () => {
    vi.useFakeTimers()
    const { transport, calls } = gitCheckout({ diff: changed, checkout: lookup() })
    const edit = () =>
      act(() =>
        transport.emit('thread.event', {
          threadId: 'thread-1',
          event: {
            type: 'item.completed',
            item: {
              id: 'edit',
              turnId: 'turn',
              type: 'file_change',
              status: 'completed',
              createdAt: 1,
            },
          },
        }),
      )
    const view = render(
      <WorkspaceReview
        transport={transport}
        projectPath="/repo"
        threadId="thread-1"
        branch="feature/review"
        theme="dark"
        visible
      />,
    )
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(calls('workspace.diff')).toHaveLength(1)
    expect(calls('pullRequests.forCheckout')).toHaveLength(1)

    edit()
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(calls('workspace.diff')).toHaveLength(2)
    expect(calls('pullRequests.forCheckout')).toHaveLength(1)

    view.rerender(
      <WorkspaceReview
        transport={transport}
        projectPath="/repo"
        threadId="thread-1"
        branch="feature/review"
        theme="dark"
        visible={false}
      />,
    )
    edit()
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(calls('workspace.diff')).toHaveLength(2)
  })
})

describe('WorkspaceReview diff reads', () => {
  function heldDiffs() {
    const held: Array<{ resolve: (diff: SessionDiff) => void; reject: (error: Error) => void }> = []
    let running = 0
    let peak = 0
    const transport = new TestTransport(async (method) => {
      if (method === 'pullRequests.forCheckout') return lookup()
      if (method !== 'workspace.diff') throw new Error(`unexpected method ${method}`)
      running += 1
      peak = Math.max(peak, running)
      try {
        return await new Promise<SessionDiff>((resolve, reject) => held.push({ resolve, reject }))
      } finally {
        running -= 1
      }
    })
    return { transport, held, peak: () => peak }
  }
  const emit = (transport: TestTransport, event: 'edit' | 'done', threadId = 'thread-1') =>
    act(() =>
      transport.emit('thread.event', {
        threadId,
        event:
          event === 'done'
            ? { type: 'turn.completed', turnId: 'turn', status: 'completed' }
            : {
                type: 'item.completed',
                item: {
                  id: 'edit',
                  turnId: 'turn',
                  type: 'file_change',
                  status: 'completed',
                  createdAt: 1,
                },
              },
      }),
    )
  const review = (transport: TestTransport, threadId = 'thread-1') => (
    <WorkspaceReview
      transport={transport}
      projectPath="/repo"
      threadId={threadId}
      branch="feature/review"
      theme="dark"
      visible
    />
  )
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

  it('reads the diff once more after a live read instead of beside it', async () => {
    vi.useFakeTimers()
    const { transport, held, peak } = heldDiffs()
    render(review(transport))
    await advance(0)
    held.shift()!.resolve(changed)
    await advance(0)

    emit(transport, 'edit')
    await advance(300)
    expect(held).toHaveLength(1)
    emit(transport, 'done')
    await advance(1_000)
    expect(peak()).toBe(1)
    expect(held).toHaveLength(1)

    held.shift()!.resolve(changed)
    await advance(0)
    expect(held).toHaveLength(1)
    held.shift()!.resolve(clean)
    await advance(0)
    expect(screen.getByText('Working tree is clean')).toBeTruthy()
    expect(peak()).toBe(1)
    expect(held).toHaveLength(0)
  })

  it('reads the next chat at once, while the last chat’s read is still running', async () => {
    vi.useFakeTimers()
    const { transport, held } = heldDiffs()
    const view = render(review(transport))
    await advance(0)
    expect(held).toHaveLength(1)
    view.rerender(review(transport, 'thread-2'))
    await advance(0)
    expect(held).toHaveLength(2)
    held[1]!.resolve(changed)
    await advance(0)
    held[0]!.resolve(clean)
    await advance(0)
    expect(screen.getByText('src/index.ts, src/new.ts')).toBeTruthy()
    expect(held.length).toBe(2)
  })

  it('keeps loading through a failed read until the queued one answers', async () => {
    vi.useFakeTimers()
    const { transport, held, peak } = heldDiffs()
    render(review(transport))
    await advance(0)
    expect(held).toHaveLength(1)
    emit(transport, 'done')
    await advance(1_000)
    expect(held).toHaveLength(1)
    held.shift()!.reject(new Error('git failed'))
    await advance(0)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBe('true')
    expect(held).toHaveLength(1)
    held.shift()!.resolve(changed)
    await advance(0)
    expect(screen.getByText('src/index.ts, src/new.ts')).toBeTruthy()
    expect(peak()).toBe(1)
  })
})
