// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type {
  PullRequestDetail,
  PullRequestListItem,
  PullRequestListResult,
} from '@harness/contracts'
import { resetInstalls } from '../../../../ui/src/engine/lib/provider-install.js'
import { TestTransport } from '../../../../ui/src/engine/lib/test-transport.js'
import { PullRequestsView } from './PullRequestsView.js'

afterEach(() => {
  cleanup()
  resetInstalls()
})

const result: PullRequestListResult = {
  account: { available: true, authenticated: true, login: 'Blueemi' },
  fetchedAt: Date.now(),
  truncated: false,
  items: [
    {
      id: 'PR_authored',
      repository: 'Blueemi/harness',
      number: 7,
      title: 'Authored change',
      url: 'https://github.com/Blueemi/harness/pull/7',
      author: { login: 'Blueemi', isBot: false },
      updatedAt: '2026-08-09T12:00:00Z',
      isDraft: false,
      state: 'OPEN',
      additions: 12,
      deletions: 3,
      commentsCount: 2,
      headRefName: 'feature/authored',
      baseRefName: 'main',
      reviewDecision: 'APPROVED',
      mergeStateStatus: 'CLEAN',
      relationship: 'authored',
    },
    {
      id: 'PR_reviewing',
      repository: 'friend/project',
      number: 9,
      title: 'Needs my review',
      url: 'https://github.com/friend/project/pull/9',
      author: { login: 'friend', isBot: false },
      updatedAt: '2026-08-09T13:00:00Z',
      isDraft: false,
      state: 'OPEN',
      additions: 8,
      deletions: 1,
      commentsCount: 0,
      headRefName: 'feature/review',
      baseRefName: 'develop',
      reviewDecision: 'REVIEW_REQUIRED',
      mergeStateStatus: 'BLOCKED',
      relationship: 'reviewing',
    },
    {
      id: 'PR_draft',
      repository: 'Blueemi/harness',
      number: 6,
      title: 'Closed draft change',
      url: 'https://github.com/Blueemi/harness/pull/6',
      author: { login: 'Blueemi', isBot: false },
      updatedAt: '2026-08-08T12:00:00Z',
      isDraft: true,
      state: 'CLOSED',
      additions: 4,
      deletions: 2,
      commentsCount: 1,
      headRefName: 'feature/draft',
      baseRefName: 'main',
      mergeStateStatus: 'DIRTY',
      relationship: 'authored',
    },
    {
      id: 'PR_merged',
      repository: 'Blueemi/harness',
      number: 5,
      title: 'Merged change',
      url: 'https://github.com/Blueemi/harness/pull/5',
      author: { login: 'Blueemi', isBot: false },
      updatedAt: '2026-08-07T12:00:00Z',
      isDraft: false,
      state: 'MERGED',
      additions: 7,
      deletions: 1,
      commentsCount: 3,
      headRefName: 'feature/merged',
      baseRefName: 'main',
      reviewDecision: 'APPROVED',
      relationship: 'authored',
    },
  ],
}

function pullRequestTransport(): TestTransport {
  return new TestTransport(async (method) => {
    if (method === 'pullRequests.list') return result
    throw new Error(`Unexpected request: ${method}`)
  })
}

/** Lists that answer in order: an Error entry rejects, anything else resolves. */
function scriptedListTransport(...replies: Array<PullRequestListResult | Error>): TestTransport {
  return new TestTransport(async (method) => {
    if (method !== 'pullRequests.list') throw new Error(`Unexpected request: ${method}`)
    const reply = replies.shift() ?? result
    if (reply instanceof Error) throw reply
    return reply
  })
}

// The detail pane beside the list makes its own requests and has its own
// alerts; these tests are about the list.
const listPane = () => within(document.querySelector<HTMLElement>('.pr-list-pane')!)

describe('PullRequestsView', () => {
  it('says a failed search apart from a capped one', async () => {
    const transport = scriptedListTransport({ ...result, searchFailed: 'timeout' })

    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )

    expect(
      await screen.findByText(
        'Some pull requests could not be loaded: GitHub did not answer in time.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText(/GitHub capped one or more searches/)).toBeNull()
  })

  it('shows authored and reviewing work, then filters without another request', async () => {
    const transport = pullRequestTransport()

    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )

    expect(await screen.findByText('Authored change')).toBeTruthy()
    expect(screen.getByText('Needs my review')).toBeTruthy()
    expect(screen.getByText('Closed draft change')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'All 4' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('heading', { name: 'Reviewing' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Authored' })).toBeNull()
    expect(
      Array.from(document.querySelectorAll('.pr-list-item strong')).map((item) => item.textContent),
    ).toEqual(['Authored change', 'Needs my review', 'Closed draft change', 'Merged change'])
    // A narrow stage hides the detail pane only while it has nothing to show.
    const workspace = () => screen.getByRole('region', { name: 'Pull requests' })
    expect(workspace().classList.contains('is-unselected')).toBe(false)

    fireEvent.click(screen.getByRole('tab', { name: 'Reviewing 1' }))
    expect(screen.getByText('Needs my review')).toBeTruthy()
    expect(screen.queryByText('Authored change')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Reviewing' })).toBeTruthy()

    fireEvent.change(screen.getByRole('textbox', { name: 'Search pull requests' }), {
      target: { value: 'no-match' },
    })
    expect(screen.getByText('No matching pull requests')).toBeTruthy()
    expect(workspace().classList.contains('is-unselected')).toBe(true)
    expect(transport.requests.filter(({ method }) => method === 'pullRequests.list')).toHaveLength(
      1,
    )
  })

  it('filters open, draft, merged, and closed history locally', async () => {
    const transport = pullRequestTransport()

    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )
    expect(await screen.findByText('Closed draft change')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Filter pull requests: no active filters' }))
    expect(screen.getByRole('menu', { name: 'Pull request filters' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /Review Any review/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /Merge status Any merge status/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /Repository All repositories/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: /State All states/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Drafts/ }))
    expect(screen.getByText('Closed draft change')).toBeTruthy()
    expect(screen.getByText('Closed draft')).toBeTruthy()
    expect(screen.queryByText('Authored change')).toBeNull()
    expect(screen.getByRole('tab', { name: 'All 1' })).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: /State Drafts/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Merged/ }))
    expect(screen.getByText('Merged change')).toBeTruthy()
    expect(screen.queryByText('Closed draft change')).toBeNull()
    expect(transport.requests.filter(({ method }) => method === 'pullRequests.list')).toHaveLength(
      1,
    )
  })

  it('combines review and repository filters and clears them together', async () => {
    const transport = pullRequestTransport()

    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )
    expect(await screen.findByText('Needs my review')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Filter pull requests: no active filters' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Review Any review/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Review required/ }))
    expect(screen.getByText('Needs my review')).toBeTruthy()
    expect(screen.queryByText('Authored change')).toBeNull()

    fireEvent.click(screen.getByRole('menuitem', { name: /Repository All repositories/ }))
    expect(screen.getByRole('menuitem', { name: /friend\/project 1 pull requests/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /Blueemi\/harness 0 pull requests/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: /friend\/project/ }))
    expect(
      screen.getByRole('button', { name: 'Filter pull requests: 2 active filters' }),
    ).toBeTruthy()
    expect(screen.getByText('Needs my review')).toBeTruthy()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear all' }))
    expect(
      screen.getByRole('button', { name: 'Filter pull requests: no active filters' }),
    ).toBeTruthy()
    expect(screen.getByText('Authored change')).toBeTruthy()
    expect(screen.getByText('Closed draft change')).toBeTruthy()
    expect(transport.requests.filter(({ method }) => method === 'pullRequests.list')).toHaveLength(
      1,
    )
  })

  it('keeps stale pull requests visible and offers a retry when a refresh fails', async () => {
    const transport = scriptedListTransport(result, new Error('GitHub is unreachable'), result)
    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )
    expect(await listPane().findByText('Authored change')).toBeTruthy()

    fireEvent.click(listPane().getByRole('button', { name: 'Refresh pull requests' }))

    const alert = await listPane().findByRole('alert')
    expect(alert.textContent).toContain('GitHub is unreachable')
    expect(listPane().getByText('Authored change')).toBeTruthy()

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(listPane().queryByRole('alert')).toBeNull())
    expect(listPane().getByText('Authored change')).toBeTruthy()
    expect(transport.requests.filter(({ method }) => method === 'pullRequests.list')).toHaveLength(
      3,
    )
  })

  it('dismisses a failed refresh notice without discarding the stale list', async () => {
    const transport = scriptedListTransport(result, new Error('GitHub is unreachable'))
    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )
    expect(await listPane().findByText('Needs my review')).toBeTruthy()
    fireEvent.click(listPane().getByRole('button', { name: 'Refresh pull requests' }))

    fireEvent.click(
      within(await listPane().findByRole('alert')).getByRole('button', { name: 'Dismiss' }),
    )

    expect(listPane().queryByRole('alert')).toBeNull()
    expect(listPane().getByText('Needs my review')).toBeTruthy()
  })

  it('still surfaces a failed refresh when the current search matches nothing', async () => {
    const transport = scriptedListTransport(result, new Error('GitHub is unreachable'))
    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )
    expect(await listPane().findByText('Authored change')).toBeTruthy()
    fireEvent.change(listPane().getByRole('textbox', { name: 'Search pull requests' }), {
      target: { value: 'no-match' },
    })

    fireEvent.click(listPane().getByRole('button', { name: 'Refresh pull requests' }))

    expect((await listPane().findByRole('alert')).textContent).toContain('GitHub is unreachable')
    expect(listPane().getByText('No matching pull requests')).toBeTruthy()
  })

  it('announces the first load, then its failure, and recovers on retry', async () => {
    let failFirst!: (cause: Error) => void
    let listRequests = 0
    const transport = new TestTransport(async (method) => {
      if (method !== 'pullRequests.list') throw new Error(`Unexpected request: ${method}`)
      listRequests += 1
      if (listRequests > 1) return result
      return new Promise<PullRequestListResult>((_resolve, reject) => {
        failFirst = reject
      })
    })
    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )

    expect(listPane().getByRole('status', { name: 'Loading pull requests' })).toBeTruthy()
    await waitFor(() => expect(failFirst).toBeDefined())
    failFirst(new Error('GitHub is unreachable'))

    const alert = await listPane().findByRole('alert')
    expect(alert.textContent).toContain("Couldn't load pull requests")
    expect(alert.textContent).toContain('GitHub is unreachable')

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    expect(await listPane().findByText('Authored change')).toBeTruthy()
    expect(listPane().queryByRole('alert')).toBeNull()
  })

  it('refreshes once a GitHub setup finishes, not on every later visit', async () => {
    const transport = pullRequestTransport()
    const listRefreshes = () =>
      transport.requests.flatMap(({ method, params }) =>
        method === 'pullRequests.list' ? [(params as { refresh: boolean }).refresh] : [],
      )
    const view = (setupRefreshRevision: number) => (
      <PullRequestsView
        transport={transport}
        onOpenChat={vi.fn()}
        onSetupTerminalOpen={vi.fn()}
        setupRefreshRevision={setupRefreshRevision}
      />
    )

    const first = render(view(1))
    expect(await listPane().findByText('Authored change')).toBeTruthy()
    expect(listRefreshes()).toEqual([false])

    first.rerender(view(2))
    await waitFor(() => expect(listRefreshes()).toEqual([false, true]))

    first.unmount()
    render(view(2))
    expect(await listPane().findByText('Authored change')).toBeTruthy()
    expect(listRefreshes()).toEqual([false, true, false])
  })

  it('keeps a pull request the viewer authored and reviewed on Reviewing after its detail refreshes', async () => {
    const both: PullRequestListItem = {
      ...result.items[0]!,
      title: 'My PR I also replied on',
      updatedAt: '2026-08-09T14:00:00Z',
      relationship: 'both',
    }
    const transport = new TestTransport(async (method) => {
      if (method === 'pullRequests.list') return { ...result, items: [both, result.items[1]!] }
      // The server derives a detail's relationship from authorship alone.
      if (method === 'pullRequests.detail') return detailOf({ ...both, relationship: 'authored' })
      throw new Error(`Unexpected request: ${method}`)
    })
    const detailRequests = () =>
      transport.requests.filter((entry) => entry.method === 'pullRequests.detail').length

    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )

    expect(await listPane().findByText('My PR I also replied on')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Reviewing 2' }))
    await waitFor(() => expect(detailRequests()).toBe(1))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() => expect(detailRequests()).toBeGreaterThan(1))

    expect(screen.getByRole('tab', { name: /^Reviewing/ }).textContent).toBe('Reviewing2')
    expect(document.querySelector('.pr-list-item.is-selected')?.textContent).toContain(
      'My PR I also replied on',
    )
    expect(detailRequests()).toBe(2)
  })

  it('keeps a merged pull request open under the Open filter until the view changes', async () => {
    let merged = false
    const transport = new TestTransport(async (method, params) => {
      if (method === 'pullRequests.list') return result
      if (method === 'pullRequests.detail') {
        const { number } = params as { number: number }
        const item = result.items.find((entry) => entry.number === number)!
        return detailOf(merged && number === 7 ? { ...item, state: 'MERGED' } : item)
      }
      if (method === 'pullRequests.action') {
        merged = true
        return { message: 'Pull request merged' }
      }
      throw new Error(`Unexpected request: ${method}`)
    })
    const detailHeading = () =>
      document.querySelector('.pr-detail-pane h2')?.textContent ?? undefined

    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )
    expect(await listPane().findByText('Authored change')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Filter pull requests: no active filters' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /State All states/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^Open/ }))
    fireEvent.click(listPane().getByText('Authored change'))
    await waitFor(() => expect(detailHeading()).toBe('Authored change'))

    fireEvent.click(await screen.findByRole('button', { name: 'Merge pull request' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Squash and merge' }))
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Merge pull request' }),
    )

    expect((await screen.findByRole('status')).textContent).toContain('Pull request merged')
    await waitFor(() =>
      expect(
        transport.requests.filter(({ method }) => method === 'pullRequests.detail'),
      ).toHaveLength(2),
    )
    expect(detailHeading()).toBe('Authored change')
    expect(screen.getByRole('status').textContent).toContain('Pull request merged')
    expect(document.querySelector('.pr-list-item.is-selected')?.textContent).toContain(
      'Authored change',
    )

    fireEvent.change(listPane().getByRole('textbox', { name: 'Search pull requests' }), {
      target: { value: 'review' },
    })
    await waitFor(() => expect(detailHeading()).toBe('Needs my review'))
    expect(listPane().queryByText('Authored change')).toBeNull()
  })

  it('opens on the requested pull request instead of the newest', async () => {
    const transport = new TestTransport(async (method, params) => {
      if (method === 'pullRequests.list') return result
      if (method === 'pullRequests.detail') {
        const { number } = params as { number: number }
        return detailOf(result.items.find((entry) => entry.number === number)!)
      }
      throw new Error(`Unexpected request: ${method}`)
    })

    render(
      <PullRequestsView
        transport={transport}
        initialSelection={{ repository: 'blueemi/HARNESS', number: 5 }}
        onOpenChat={vi.fn()}
        onSetupTerminalOpen={vi.fn()}
      />,
    )

    await waitFor(() =>
      expect(document.querySelector('.pr-detail-pane h2')?.textContent).toBe('Merged change'),
    )
    expect(document.querySelector('.pr-list-item.is-selected')?.textContent).toContain(
      'Merged change',
    )
    // The newest pull request never opened on the way.
    expect(
      transport.requests
        .filter((entry) => entry.method === 'pullRequests.detail')
        .map((entry) => (entry.params as { number: number }).number),
    ).toEqual([5])
  })

  it('reads and lists a requested pull request that the viewer neither authored nor reviews', async () => {
    const outside: PullRequestListItem = {
      ...result.items[1]!,
      id: 'PR_outside',
      repository: 'team/service',
      number: 42,
      title: 'Branch a teammate opened',
      url: 'https://github.com/team/service/pull/42',
      updatedAt: '2026-08-10T09:00:00Z',
    }
    const transport = new TestTransport(async (method, params) => {
      if (method === 'pullRequests.list') return result
      if (method === 'pullRequests.detail') {
        const { number } = params as { number: number }
        return detailOf(
          number === 42 ? outside : result.items.find((entry) => entry.number === number)!,
        )
      }
      throw new Error(`Unexpected request: ${method}`)
    })

    render(
      <PullRequestsView
        transport={transport}
        initialSelection={{ repository: 'team/service', number: 42 }}
        onOpenChat={vi.fn()}
        onSetupTerminalOpen={vi.fn()}
      />,
    )

    expect(await listPane().findByText('Branch a teammate opened')).toBeTruthy()
    await waitFor(() =>
      expect(document.querySelector('.pr-detail-pane h2')?.textContent).toBe(
        'Branch a teammate opened',
      ),
    )
    expect(document.querySelector('.pr-list-item.is-selected')?.textContent).toContain(
      'Branch a teammate opened',
    )
    expect(transport.requests).toContainEqual({
      method: 'pullRequests.detail',
      params: { repository: 'team/service', number: 42 },
    })
  })

  it('still opens the requested pull request when the list fails', async () => {
    const transport = new TestTransport(async (method, params) => {
      // Seen live: GitHub's search answered 502 while single pull requests loaded.
      if (method === 'pullRequests.list') throw new Error('gh: HTTP 502')
      if (method === 'pullRequests.detail') {
        const { number } = params as { number: number }
        return detailOf(result.items.find((entry) => entry.number === number)!)
      }
      throw new Error(`Unexpected request: ${method}`)
    })

    render(
      <PullRequestsView
        transport={transport}
        initialSelection={{ repository: 'Blueemi/harness', number: 7 }}
        onOpenChat={vi.fn()}
        onSetupTerminalOpen={vi.fn()}
      />,
    )

    await waitFor(() =>
      expect(document.querySelector('.pr-detail-pane h2')?.textContent).toBe('Authored change'),
    )
    expect(listPane().getByRole('alert').textContent).toContain('gh: HTTP 502')
    expect(listPane().getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(document.querySelector('.pr-list-item.is-selected')?.textContent).toContain(
      'Authored change',
    )
  })

  it('adds an authored pull request that only the reviewed search returned to Authored', async () => {
    const reviewedOnly: PullRequestListItem = {
      ...result.items[0]!,
      title: 'My older PR I replied on',
      relationship: 'reviewing',
    }
    const transport = new TestTransport(async (method) => {
      if (method === 'pullRequests.list') return { ...result, items: [reviewedOnly] }
      if (method === 'pullRequests.detail')
        return detailOf({ ...reviewedOnly, relationship: 'authored' })
      throw new Error(`Unexpected request: ${method}`)
    })

    render(
      <PullRequestsView transport={transport} onOpenChat={vi.fn()} onSetupTerminalOpen={vi.fn()} />,
    )

    expect(await listPane().findByText('My older PR I replied on')).toBeTruthy()
    expect(screen.getByRole('tab', { name: /^Authored/ }).textContent).toBe('Authored0')
    await waitFor(() =>
      expect(transport.requests.some((entry) => entry.method === 'pullRequests.detail')).toBe(true),
    )
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /^Authored/ }).textContent).toBe('Authored1'),
    )
    expect(screen.getByRole('tab', { name: /^Reviewing/ }).textContent).toBe('Reviewing1')
  })

  it.each([
    {
      account: { available: false, authenticated: false, error: 'GitHub CLI is not installed' },
      action: 'install' as const,
      button: 'Install GitHub CLI',
      displayName: 'GitHub CLI',
      terminalId: 'term-github-install',
    },
    {
      account: { available: true, authenticated: false, error: 'Sign in with gh auth login' },
      action: 'login' as const,
      button: 'Sign in',
      displayName: 'GitHub',
      terminalId: 'term-github-login',
    },
  ])('opens GitHub $action in the shared terminal card', async (scenario) => {
    const setupResult: PullRequestListResult = { ...result, account: scenario.account, items: [] }
    const transport = new TestTransport(async (method) => {
      if (method === 'pullRequests.list') return setupResult
      if (method === 'pullRequests.setup') return { terminalId: scenario.terminalId }
      throw new Error(`Unexpected request: ${method}`)
    })
    const onSetupTerminalOpen = vi.fn()

    render(
      <PullRequestsView
        transport={transport}
        onOpenChat={vi.fn()}
        onSetupTerminalOpen={onSetupTerminalOpen}
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: scenario.button }))

    await waitFor(() =>
      expect(onSetupTerminalOpen).toHaveBeenCalledWith({
        displayName: scenario.displayName,
        installKey: `pull-requests:github:${scenario.action}`,
        operation: scenario.action,
        source: 'pull-requests',
      }),
    )
    expect(transport.requests).toContainEqual({
      method: 'pullRequests.setup',
      params: {
        action: scenario.action,
        columns: scenario.action === 'login' ? 320 : 100,
        rows: 30,
      },
    })
  })
})

function detailOf(item: PullRequestListItem): PullRequestDetail {
  return {
    ...item,
    body: '',
    createdAt: item.updatedAt,
    headRefOid: 'head-oid',
    baseRefOid: 'base-oid',
    changedFiles: 1,
    mergeable: 'MERGEABLE',
    maintainerCanModify: true,
    reviewers: [],
    requestedReviewers: [],
    assignees: [],
    labels: [],
    checks: [],
    comments: [],
    reviews: [],
    reviewThreads: [],
    reviewThreadsTruncated: false,
    permissions: { canPush: true, canAdmin: false },
    mergeMethods: { merge: true, rebase: true, squash: true, deleteBranchOnMerge: false },
  }
}
