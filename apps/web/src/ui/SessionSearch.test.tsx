// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ProviderId, SessionSearchResult } from '@harness/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TestTransport,
  type TestRequestResolver,
} from '../../../ui/src/engine/lib/test-transport.js'
import { SessionSearch } from './SessionSearch.js'

const RESULT: SessionSearchResult = {
  projectPath: 'D:\\repo',
  projectName: 'TasteCode',
  threadId: 'thread-1',
  threadTitle: 'Fix regression',
  turnId: 'turn-2',
  provider: 'codex',
  createdAt: 42,
  snippet: [
    { text: 'The ', highlighted: false },
    { text: 'regression', highlighted: true },
    { text: ' started here.', highlighted: false },
  ],
}

const PROJECTS = [
  {
    path: 'D:\\repo',
    name: 'TasteCode',
    sessions: [
      {
        id: 'title-thread',
        title: 'Regression planning',
        provider: 'codex' as const,
        createdAt: 44,
      },
      {
        id: 'grok-thread',
        title: 'Unrelated Grok chat',
        provider: 'grok' as const,
        createdAt: 43,
      },
      {
        id: 'gemini-thread',
        title: 'Gemini roadmap',
        provider: 'acp' as const,
        agent: 'gemini',
        createdAt: 42,
      },
    ],
  },
]

describe('cross-session search', () => {
  it.each(['unrelated changes', 'a removed hit', 'a hit leaving the project'])(
    'keeps the loaded pages and selection across %s',
    async (change) => {
      const project = PROJECTS[0]!
      const hits = Array.from({ length: 40 }, (_, index) => ({
        ...RESULT,
        threadId: 'thread-' + index,
        threadTitle: 'Chat ' + index,
        turnId: 'turn-' + index,
      }))
      const sessions = hits.map((hit) => ({
        id: hit.threadId,
        title: hit.threadTitle,
        provider: hit.provider,
        createdAt: hit.createdAt,
      }))
      const unrelated = { ...sessions[0]!, id: 'unrelated', title: 'Unrelated' }
      let finish!: (page: { results: SessionSearchResult[]; nextCursor: string }) => void
      const request = vi
        .fn()
        .mockResolvedValueOnce({ results: hits.slice(0, 20), nextCursor: 'second' })
        .mockResolvedValueOnce({ results: hits.slice(20), nextCursor: 'third' })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve
            }),
        )
      const props = {
        transport: new TestTransport(request),
        initialProjectPath: project.path,
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }
      const view = render(
        <SessionSearch
          {...props}
          projects={[{ ...project, sessions: [...sessions, unrelated] }]}
        />,
      )
      const input = screen.getByLabelText('Search every chat')
      fireEvent.change(input, { target: { value: 'regression' } })
      fireEvent.click(await screen.findByRole('button', { name: 'Load more results' }))
      const selected = await screen.findByRole('option', { name: /^Chat 37,/ })
      fireEvent.mouseEnter(selected)
      const changed = change === 'unrelated changes' ? sessions : sessions.slice(1)
      view.rerender(
        <SessionSearch
          {...props}
          projects={[
            {
              ...project,
              sessions: [
                { ...unrelated, title: 'Finished chat' },
                ...changed,
                { ...unrelated, id: 'new' },
              ],
            },
            ...(change === 'a hit leaving the project'
              ? [{ path: 'other', name: 'Other', sessions: sessions.slice(0, 1) }]
              : []),
          ]}
        />,
      )
      expect(screen.getAllByRole('option')).toHaveLength(changed.length)
      expect(screen.getByRole('button', { name: 'Load more results' })).toBeTruthy()
      expect(selected.getAttribute('aria-selected')).toBe('true')
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(props.onSelect).toHaveBeenCalledWith('thread-37', 'turn-37')
      if (change === 'unrelated changes') {
        await act(() => new Promise<void>((resolve) => setTimeout(resolve, 120)))
        expect(request).toHaveBeenCalledTimes(2)
      } else {
        await waitFor(() => expect(request).toHaveBeenCalledTimes(3))
        expect(request).toHaveBeenLastCalledWith('search.sessions', {
          query: 'regression',
          projectPath: project.path,
          limit: 40,
        })
        await act(async () => finish({ results: hits.slice(1), nextCursor: 'fresh' }))
        expect(screen.getAllByRole('option')).toHaveLength(39)
        expect(selected.getAttribute('aria-selected')).toBe('true')
      }
    },
  )

  it('refreshes beyond the server page limit without losing the last loaded hit', async () => {
    vi.useFakeTimers()
    const hits = Array.from({ length: 121 }, (_, index) => ({
      ...RESULT,
      threadId: index === 0 ? 'title-thread' : `hit-${index}`,
      threadTitle: `Chat ${index}`,
    }))
    let removed = false
    const request = vi.fn((_method: string, raw: unknown) => {
      const { limit, cursor } = raw as { limit: number; cursor?: string }
      const start = Number(cursor ?? 0)
      const rows = removed ? hits.slice(1) : hits
      const end = start + limit
      return { results: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null }
    })
    const props = { transport: new TestTransport(request), onSelect: vi.fn(), onClose: vi.fn() }
    const view = render(<SessionSearch {...props} projects={PROJECTS} />)
    const input = screen.getByLabelText('Search every chat')
    fireEvent.change(input, { target: { value: 'needle' } })
    await act(() => vi.advanceTimersByTimeAsync(80))
    const more = screen.getByRole('button', { name: 'Load more results' })
    const count = screen.getByText('20+ shown')
    for (let page = 1; page < 6; page++) {
      await act(async () => {
        fireEvent.click(more)
      })
    }
    expect(count.textContent).toBe('120+ shown')
    fireEvent.keyDown(input, { key: 'End' })
    removed = true
    view.rerender(<SessionSearch {...props} projects={[{ ...PROJECTS[0]!, sessions: [] }]} />)
    await act(() => vi.advanceTimersByTimeAsync(80))
    expect(count.textContent).toBe('120 shown')
    expect(request.mock.calls.slice(-2).map(([, params]) => params)).toEqual([
      { query: 'needle', limit: 100 },
      { query: 'needle', cursor: '100', limit: 20 },
    ])
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(props.onSelect).toHaveBeenCalledWith('hit-119', RESULT.turnId)
  })

  it('invalidates an open message page when another renderer deletes the chat', async () => {
    const chat = { ...RESULT, threadId: 'title-thread', threadTitle: 'Regression planning' }
    let finishPage!: (page: { results: SessionSearchResult[]; nextCursor: null }) => void
    let finishRefresh!: (page: { results: SessionSearchResult[]; nextCursor: null }) => void
    const request = vi
      .fn()
      .mockResolvedValueOnce({ results: [chat], nextCursor: 'old-page' })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishPage = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRefresh = resolve
          }),
      )
    const props = { transport: new TestTransport(request), onSelect: vi.fn(), onClose: vi.fn() }
    const view = render(<SessionSearch {...props} projects={PROJECTS} />)
    const input = screen.getByLabelText('Search every chat')
    fireEvent.change(input, { target: { value: 'regression' } })
    await waitFor(() =>
      expect(screen.getAllByRole('option', { name: /Regression planning/i })).toHaveLength(2),
    )
    expect(screen.getByText('2+ shown')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /more/i }))
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    const project = PROJECTS[0]!
    view.rerender(
      <SessionSearch
        {...props}
        projects={[
          {
            ...project,
            sessions: project.sessions.filter((session) => session.id !== chat.threadId),
          },
        ]}
      />,
    )
    expect(screen.queryAllByRole('option', { name: /Regression planning/i })).toHaveLength(0)
    expect(screen.queryByText('2+ shown')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(props.onSelect).not.toHaveBeenCalled()
    await act(async () => finishPage({ results: [chat], nextCursor: null }))
    expect(screen.queryAllByRole('option', { name: /Regression planning/i })).toHaveLength(0)
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3))
    await act(async () => finishRefresh({ results: [RESULT], nextCursor: null }))
    fireEvent.click(await screen.findByRole('option', { name: /Fix regression/ }))
    expect(props.onSelect).toHaveBeenCalledWith(RESULT.threadId, RESULT.turnId)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('updates a renamed hit in place and keeps it selectable without another search', async () => {
    const chat = { ...RESULT, threadId: 'title-thread', threadTitle: 'Regression planning' }
    const request = vi.fn().mockResolvedValue({ results: [chat], nextCursor: null })
    const props = { transport: new TestTransport(request), onSelect: vi.fn(), onClose: vi.fn() }
    const view = render(<SessionSearch {...props} projects={PROJECTS} />)
    const input = screen.getByLabelText('Search every chat')
    fireEvent.change(input, { target: { value: 'regression' } })
    await waitFor(() =>
      expect(screen.getAllByRole('option', { name: /Regression planning/i })).toHaveLength(2),
    )
    const project = PROJECTS[0]!
    const updated = {
      ...project,
      sessions: project.sessions.map((session) => ({ ...session, status: 'working' })),
    }
    view.rerender(<SessionSearch {...props} projects={[updated]} />)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120))
    })
    expect(request).toHaveBeenCalledTimes(1)
    view.rerender(
      <SessionSearch
        {...props}
        projects={[
          {
            ...updated,
            sessions: updated.sessions.map((session) =>
              session.id === chat.threadId ? { ...session, title: 'Release notes' } : session,
            ),
          },
        ]}
      />,
    )
    expect(screen.queryAllByRole('option', { name: /Regression planning/i })).toHaveLength(0)
    const renamed = screen.getByRole('option', { name: /Release notes/ })
    fireEvent.click(renamed)
    expect(props.onSelect).toHaveBeenCalledWith(chat.threadId, chat.turnId)
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 120)))
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('ignores a first page that finishes after the library has changed', async () => {
    let finishOld!: (page: { results: SessionSearchResult[]; nextCursor: null }) => void
    const request = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOld = resolve
          }),
      )
      .mockResolvedValueOnce({ results: [RESULT], nextCursor: null })
    const props = { transport: new TestTransport(request), onSelect: vi.fn(), onClose: vi.fn() }
    const view = render(<SessionSearch {...props} projects={PROJECTS} />)
    fireEvent.change(screen.getByLabelText('Search every chat'), {
      target: { value: 'regression' },
    })
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    view.rerender(<SessionSearch {...props} projects={[{ ...PROJECTS[0]!, sessions: [] }]} />)
    const retained = await screen.findByRole('option', { name: /Fix regression/ })
    await act(async () =>
      finishOld({
        results: [{ ...RESULT, threadId: 'title-thread', threadTitle: 'Regression planning' }],
        nextCursor: null,
      }),
    )
    expect(screen.queryAllByRole('option', { name: /Regression planning/i })).toHaveLength(0)
    fireEvent.click(retained)
    expect(props.onSelect).toHaveBeenCalledWith(RESULT.threadId, RESULT.turnId)
  })

  it('keeps the project choices while typing and refreshes them when the library changes', () => {
    const readName = vi.fn((index: number) => `Project ${index}`)
    const projects = Array.from({ length: 32 }, (_, index) => ({
      path: `/project-${index}`,
      get name() {
        return readName(index)
      },
      sessions: PROJECTS[0]!.sessions,
    }))
    const props = { transport: new TestTransport(), onSelect: vi.fn(), onClose: vi.fn() }
    const view = render(<SessionSearch {...props} projects={projects} />)
    const input = screen.getByRole('combobox', { name: 'Search every chat' })

    readName.mockClear()
    fireEvent.change(input, { target: { value: 'r' } })
    fireEvent.change(input, { target: { value: 're' } })
    expect(readName).toHaveBeenCalledTimes(0)

    view.rerender(
      <SessionSearch
        {...props}
        projects={[...projects, { path: '/new', name: 'New project', sessions: [] }]}
      />,
    )
    fireEvent.click(screen.getByRole('combobox', { name: 'Project' }))
    expect(screen.getByRole('option', { name: 'New project' })).toBeTruthy()
  })

  describe('a project filter whose project is removed', () => {
    const alpha = {
      path: '/alpha',
      name: 'Alpha',
      sessions: [{ id: 'alpha-1', title: 'Parser work', provider: 'codex' as const, createdAt: 1 }],
    }
    const beta = {
      path: '/beta',
      name: 'Beta',
      sessions: [{ id: 'beta-1', title: 'Quota report', provider: 'codex' as const, createdAt: 2 }],
    }
    const open = (projects: (typeof alpha)[]) => {
      const request = vi.fn().mockResolvedValue({ results: [], nextCursor: null })
      const props = { transport: new TestTransport(request), onSelect: vi.fn(), onClose: vi.fn() }
      const view = render(
        <SessionSearch {...props} projects={projects} initialProjectPath={alpha.path} />,
      )
      return {
        request,
        show: (next: (typeof alpha)[]) =>
          view.rerender(
            <SessionSearch {...props} projects={next} initialProjectPath={alpha.path} />,
          ),
        filter: () => screen.getByRole('combobox', { name: 'Project' }).textContent,
        type: (value: string) =>
          fireEvent.change(screen.getByLabelText('Search every chat'), { target: { value } }),
      }
    }

    it('searches every project again', async () => {
      const search = open([alpha, beta])
      expect(search.filter()).toBe('Alpha')

      search.show([beta])
      expect(search.filter()).toBe('All projects')
      search.type('quota')
      expect(screen.getByRole('option', { name: /^Quota report,/ })).toBeTruthy()
      await waitFor(() =>
        expect(search.request).toHaveBeenCalledWith('search.sessions', {
          query: 'quota',
          limit: 20,
        }),
      )
      expect(search.request).toHaveBeenCalledTimes(1)
    })

    it('keeps the filter while its project is listed, whatever else changes', async () => {
      const search = open([alpha, beta])
      search.show([
        { ...beta, name: 'Renamed' },
        { ...alpha, sessions: [...alpha.sessions, { ...alpha.sessions[0]!, id: 'alpha-2' }] },
      ])
      expect(search.filter()).toBe('Alpha')
      search.type('quota')
      expect(screen.queryByRole('option', { name: /^Quota report,/ })).toBeNull()
      await waitFor(() =>
        expect(search.request).toHaveBeenCalledWith('search.sessions', {
          query: 'quota',
          limit: 20,
          projectPath: alpha.path,
        }),
      )
    })

    it('keeps a filter whose project has not been listed yet', () => {
      const search = open([])
      search.show([beta])
      search.show([alpha, beta])
      expect(search.filter()).toBe('Alpha')
      search.show([beta])
      expect(search.filter()).toBe('All projects')
    })

    it('keeps a filter chosen after the removal', () => {
      const search = open([alpha, beta])
      search.show([beta])
      fireEvent.click(screen.getByRole('combobox', { name: 'Project' }))
      fireEvent.click(screen.getByRole('option', { name: 'Beta' }))
      expect(search.filter()).toBe('Beta')
      search.show([{ ...beta, sessions: [] }])
      expect(search.filter()).toBe('Beta')
    })
  })

  describe('a page holding only chats that wait for Undo', () => {
    const library = [
      {
        path: 'D:\\repo',
        name: 'TasteCode',
        sessions: [
          { id: 'queued', title: 'Queued for deletion', provider: 'codex' as const, createdAt: 1 },
          { id: 'kept', title: 'Kept chat', provider: 'codex' as const, createdAt: 2 },
        ],
      },
    ]
    const hit = (threadId: string, index: number): SessionSearchResult => ({
      ...RESULT,
      threadId,
      threadTitle: threadId === 'kept' ? 'Kept chat' : 'Queued for deletion',
      turnId: `turn-${threadId}-${index}`,
    })
    const hiddenPage = Array.from({ length: 20 }, (_, index) => hit('queued', index))
    const open = (
      request: TestRequestResolver,
      hiddenThreadIds = ['queued'],
      projects = library,
    ) => {
      const props = {
        transport: new TestTransport(request),
        hiddenThreadIds,
        onSelect: vi.fn(),
        onClose: vi.fn(),
      }
      const view = render(<SessionSearch {...props} projects={projects} />)
      fireEvent.change(screen.getByLabelText('Search every chat'), { target: { value: 'needle' } })
      return {
        show: (next: typeof library) => view.rerender(<SessionSearch {...props} projects={next} />),
      }
    }
    const quiet = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 150)))

    it('reads on to the first chat that shows instead of reporting no matches', async () => {
      let finish!: (page: { results: SessionSearchResult[]; nextCursor: null }) => void
      const request = vi
        .fn()
        .mockResolvedValueOnce({ results: hiddenPage, nextCursor: 'second' })
        .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
      open(request)

      await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
      expect(request).toHaveBeenLastCalledWith('search.sessions', {
        query: 'needle',
        cursor: 'second',
        limit: 100,
      })
      expect(screen.queryByText('No matches found.')).toBeNull()
      await act(async () =>
        finish({ results: [hit('queued', 20), hit('kept', 0)], nextCursor: null }),
      )

      expect(screen.getAllByRole('option').map((row) => row.getAttribute('aria-label'))).toEqual([
        'Kept chat, TasteCode, Codex',
      ])
      expect(screen.queryByText('No matches found.')).toBeNull()
      expect(screen.getByText('1 shown')).toBeTruthy()
      await quiet()
      expect(request).toHaveBeenCalledTimes(2)
    })

    it('reports no matches once every page is read and none of it shows', async () => {
      const request = vi
        .fn()
        .mockResolvedValueOnce({ results: hiddenPage, nextCursor: 'second' })
        .mockResolvedValueOnce({ results: hiddenPage.slice(0, 3), nextCursor: 'third' })
        .mockResolvedValueOnce({ results: hiddenPage.slice(3, 5), nextCursor: null })
      open(request)

      expect((await screen.findByText('No matches found.')).getAttribute('role')).toBe('status')
      expect(request).toHaveBeenCalledTimes(3)
      expect(screen.queryByRole('button', { name: 'Load more results' })).toBeNull()
    })

    it('stops at a failed page and at a cursor the server repeats', async () => {
      const failing = vi
        .fn()
        .mockResolvedValueOnce({ results: hiddenPage, nextCursor: 'second' })
        .mockRejectedValueOnce(new Error('Search is busy'))
      open(failing)
      expect((await screen.findByRole('alert')).textContent).toContain('Search is busy')
      await quiet()
      expect(failing).toHaveBeenCalledTimes(2)
      expect(screen.queryByText('No matches found.')).toBeNull()
      cleanup()

      const repeating = vi.fn().mockResolvedValue({ results: hiddenPage, nextCursor: 'second' })
      open(repeating)
      await waitFor(() => expect(repeating).toHaveBeenCalledTimes(2))
      await quiet()
      expect(repeating).toHaveBeenCalledTimes(2)
      expect(screen.queryByText('No matches found.')).toBeNull()
      expect(screen.getByRole('button', { name: 'Load more results' })).toBeTruthy()
    })

    it('leaves later pages to the reader when a row already shows', async () => {
      const mixed = vi
        .fn()
        .mockResolvedValue({ results: [...hiddenPage, hit('kept', 0)], nextCursor: 'second' })
      open(mixed)
      await screen.findByRole('option', { name: /^Kept chat,/ })
      await quiet()
      expect(mixed).toHaveBeenCalledTimes(1)
      expect(screen.getByText('1+ shown')).toBeTruthy()
      cleanup()

      // Nothing hidden and nothing found: the plain empty answer, with no further request.
      const empty = vi.fn().mockResolvedValue({ results: [], nextCursor: null })
      open(empty, [])
      await screen.findByText('No matches found.')
      await quiet()
      expect(empty).toHaveBeenCalledTimes(1)
    })

    it('waits for the refresh after another window deletes every shown chat', async () => {
      const gone = {
        id: 'gone',
        title: 'Deleted elsewhere',
        provider: 'codex' as const,
        createdAt: 3,
      }
      const withGone = [{ ...library[0]!, sessions: [...library[0]!.sessions, gone] }]
      let finishRefresh:
        ((page: { results: SessionSearchResult[]; nextCursor: null }) => void) | undefined
      const request = vi.fn((_method: string, params: unknown) => {
        // A page read from the old ranking: rows that were never deleted, past the first page.
        if ((params as { cursor?: string }).cursor)
          return Promise.resolve({ results: [hit('kept', 1)], nextCursor: 'third' })
        if (request.mock.calls.length === 1) {
          const page = Array.from({ length: 20 }, (_, index) => hit('gone', index))
          return Promise.resolve({ results: page, nextCursor: 'second' })
        }
        return new Promise((resolve) => (finishRefresh = resolve))
      })
      const search = open(request, [], withGone)
      expect(await screen.findAllByRole('option', { name: /^Deleted elsewhere,/ })).toHaveLength(20)

      search.show(library)
      expect(screen.queryAllByRole('option')).toHaveLength(0)
      await waitFor(() => expect(finishRefresh).toBeDefined())
      expect(screen.queryAllByRole('option')).toHaveLength(0)
      expect(request.mock.calls.map(([, params]) => params)).toEqual([
        { query: 'needle', limit: 20 },
        { query: 'needle', limit: 20 },
      ])

      await act(async () => finishRefresh?.({ results: [hit('kept', 0)], nextCursor: null }))
      expect(screen.getAllByRole('option').map((row) => row.getAttribute('aria-label'))).toEqual([
        'Kept chat, TasteCode, Codex',
      ])
      await quiet()
      expect(request).toHaveBeenCalledTimes(2)
    })

    it('reads a page once when Load more is clicked as reading on starts', async () => {
      // Click the button in the first commit that shows it, before React runs that commit's
      // effects: the click and reading on then start from the same render.
      let clicked = false
      const observer = new MutationObserver(() => {
        const more = [...document.querySelectorAll('button')].find(
          (button) => button.textContent === 'Load more results' && !button.disabled,
        )
        if (clicked || !more) return
        clicked = true
        more.click()
      })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      try {
        const request = vi
          .fn()
          .mockResolvedValueOnce({ results: hiddenPage, nextCursor: 'second' })
          .mockReturnValue(new Promise(() => {}))
        open(request)
        await waitFor(() => expect(clicked).toBe(true))
        await quiet()
        const cursors = request.mock.calls.map(
          ([, params]) => (params as { cursor?: string }).cursor,
        )
        expect(cursors).toEqual([undefined, 'second'])
        expect(screen.getByRole('button', { name: 'Loading…' })).toBeTruthy()
      } finally {
        observer.disconnect()
      }
    })
  })

  it('contains forward and reverse Tab navigation inside the modal', () => {
    render(
      <SessionSearch
        transport={new TestTransport()}
        projects={PROJECTS}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )
    const search = screen.getByRole('combobox', { name: 'Search every chat' })
    const agent = screen.getByRole('combobox', { name: 'Agent' })
    expect(document.activeElement).toBe(search)

    fireEvent.keyDown(search, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(agent)

    fireEvent.keyDown(agent, { key: 'Tab' })
    expect(document.activeElement).toBe(search)
  })

  it('lists the agent filter in provider order with Claude Code first', () => {
    const chat = (id: string, provider: ProviderId) => ({
      id,
      title: `Chat ${id}`,
      provider,
      createdAt: 1,
    })
    render(
      <SessionSearch
        transport={new TestTransport()}
        projects={[
          {
            path: 'D:\\repo',
            name: 'TasteCode',
            sessions: [
              chat('1', 'api'),
              chat('2', 'cursor'),
              chat('3', 'codex'),
              chat('4', 'claude-code'),
            ],
          },
        ]}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )

    fireEvent.click(screen.getByRole('combobox', { name: 'Agent' }))
    expect(
      screen
        .getAllByRole('option', { name: /^(All agents|Claude Code|Codex|Cursor|API connection)$/ })
        .map((option) => option.textContent),
    ).toEqual(['All agents', 'Claude Code', 'Codex', 'Cursor', 'API connection'])
  })

  it('highlights title matches whose folded form changes length', () => {
    const titles = ['İzmir deploy', 'ｄｅｐｌｏｙ checklist', 'Cafe\u0301 deploy']
    render(
      <SessionSearch
        transport={new TestTransport()}
        projects={[
          {
            path: 'D:\\repo',
            name: 'TasteCode',
            sessions: titles.map((title, index) => ({
              id: `thread-${index}`,
              title,
              provider: 'codex' as const,
              createdAt: index,
            })),
          },
        ]}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )
    const search = screen.getByRole('combobox', { name: 'Search every chat' })
    const marks = () => Array.from(document.querySelectorAll('mark'), (mark) => mark.textContent)

    fireEvent.change(search, { target: { value: 'deploy' } })
    expect(marks().sort()).toEqual(['deploy', 'deploy', 'ｄｅｐｌｏｙ'])

    fireEvent.change(search, { target: { value: 'café' } })
    expect(marks()).toEqual(['Cafe\u0301'])
  })

  it('highlights a Greek title match that ends in a capital sigma', () => {
    render(
      <SessionSearch
        transport={new TestTransport()}
        projects={[
          {
            path: 'D:\\repo',
            name: 'TasteCode',
            sessions: [{ id: 'greek', title: 'ΟΔΟΣ plan', provider: 'codex', createdAt: 0 }],
          },
        ]}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )

    fireEvent.change(screen.getByRole('combobox', { name: 'Search every chat' }), {
      target: { value: 'οδος' },
    })

    expect(Array.from(document.querySelectorAll('mark'), (mark) => mark.textContent)).toEqual([
      'ΟΔΟΣ',
    ])
  })

  it('does not keep old content results when the next query fails', async () => {
    vi.useFakeTimers()
    const request = vi
      .fn()
      .mockResolvedValueOnce({ results: [RESULT], nextCursor: 'next' })
      .mockRejectedValueOnce(new Error('Search unavailable'))
    const onSelect = vi.fn()
    render(
      <SessionSearch
        transport={new TestTransport((method, params) => request(method, params))}
        projects={PROJECTS}
        onSelect={onSelect}
        onClose={() => undefined}
      />,
    )
    const input = screen.getByLabelText('Search every chat')
    fireEvent.change(input, { target: { value: 'regression' } })
    await act(() => vi.advanceTimersByTimeAsync(80))
    expect(screen.getByRole('option', { name: /Fix regression/ })).toBeTruthy()

    fireEvent.change(input, { target: { value: 'unmatched query' } })
    await act(() => vi.advanceTimersByTimeAsync(80))
    expect(screen.getByText('Search unavailable')).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Fix regression/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Load more results' })).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('finds titles immediately, searches quickly, and supports keyboard navigation', async () => {
    vi.useFakeTimers()
    const request = vi
      .fn()
      .mockResolvedValueOnce({ results: [RESULT], nextCursor: 'page-2' })
      .mockResolvedValueOnce({
        results: [{ ...RESULT, turnId: 'turn-3', createdAt: 43 }],
        nextCursor: null,
      })
    const onSelect = vi.fn()
    render(
      <SessionSearch
        transport={new TestTransport((method, params) => request(method, params))}
        projects={PROJECTS}
        onSelect={onSelect}
        onClose={() => undefined}
      />,
    )

    fireEvent.click(screen.getByRole('combobox', { name: 'Project' }))
    fireEvent.click(screen.getByRole('option', { name: 'TasteCode' }))
    fireEvent.click(screen.getByRole('combobox', { name: 'Agent' }))
    expect(
      screen
        .getAllByRole('option', { name: /^(All agents|Codex|Grok|ACP)$/ })
        .map((option) => option.textContent),
    ).toEqual(['All agents', 'Codex', 'Grok', 'ACP'])
    expect(screen.queryByRole('option', { name: 'Cursor' })).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'Codex' }))
    const search = screen.getByLabelText('Search every chat')
    fireEvent.change(search, { target: { value: 'regres' } })

    expect(screen.getByRole('option', { name: /Regression planning/ })).toBeTruthy()
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(onSelect).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('title-thread', undefined)
    onSelect.mockClear()
    expect(request).not.toHaveBeenCalled()
    await act(async () => {
      vi.advanceTimersByTime(79)
      await Promise.resolve()
    })
    expect(request).not.toHaveBeenCalled()
    await act(async () => {
      vi.advanceTimersByTime(1)
      await Promise.resolve()
    })

    expect(request).toHaveBeenCalledWith('search.sessions', {
      query: 'regres',
      projectPath: 'D:\\repo',
      provider: 'codex',
      limit: 20,
    })
    expect(screen.getByText('regression').tagName).toBe('MARK')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('thread-1', 'turn-2')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load more results' }))
      await Promise.resolve()
    })
    expect(request).toHaveBeenLastCalledWith('search.sessions', {
      query: 'regres',
      projectPath: 'D:\\repo',
      provider: 'codex',
      cursor: 'page-2',
      limit: 20,
    })
    expect(screen.getAllByRole('option', { name: /Fix regression/ })).toHaveLength(2)
  })

  it('keeps hovered results and Enter activation in sync', async () => {
    vi.useFakeTimers()
    const request = vi.fn().mockResolvedValueOnce({ results: [RESULT], nextCursor: null })
    const onSelect = vi.fn()
    render(
      <SessionSearch
        transport={new TestTransport((method, params) => request(method, params))}
        projects={PROJECTS}
        onSelect={onSelect}
        onClose={() => undefined}
      />,
    )

    const search = screen.getByLabelText('Search every chat')
    fireEvent.change(search, { target: { value: 'regres' } })
    await act(async () => {
      vi.advanceTimersByTime(80)
      await Promise.resolve()
      await Promise.resolve()
    })

    const hovered = screen.getByRole('option', { name: /Fix regression/ })
    fireEvent.mouseEnter(hovered)
    fireEvent.keyDown(search, { key: 'Enter' })

    expect(hovered.getAttribute('aria-selected')).toBe('true')
    expect(onSelect).toHaveBeenCalledWith('thread-1', 'turn-2')
  })

  it('shows pending state immediately and ignores a stale response', async () => {
    vi.useFakeTimers()
    let resolveFirst:
      ((value: { results: SessionSearchResult[]; nextCursor: null }) => void) | undefined
    let resolveSecond:
      ((value: { results: SessionSearchResult[]; nextCursor: null }) => void) | undefined
    const request = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve
          }),
      )
    render(
      <SessionSearch
        transport={new TestTransport((method, params) => request(method, params))}
        projects={PROJECTS}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )

    const search = screen.getByLabelText('Search every chat')
    fireEvent.change(search, { target: { value: 'first' } })
    expect(screen.getByText('Searching…')).toBeTruthy()
    await act(async () => vi.advanceTimersByTime(80))

    fireEvent.change(search, { target: { value: 'second' } })
    expect(screen.getByText('Searching…')).toBeTruthy()
    await act(async () => vi.advanceTimersByTime(80))

    await act(async () => {
      resolveFirst?.({ results: [RESULT], nextCursor: null })
      await Promise.resolve()
    })
    expect(screen.queryByText('regression')).toBeNull()

    await act(async () => {
      resolveSecond?.({
        results: [
          {
            ...RESULT,
            threadTitle: 'Second result',
            snippet: [{ text: 'second', highlighted: true }],
          },
        ],
        nextCursor: null,
      })
      await Promise.resolve()
    })
    expect(screen.getByRole('option', { name: /Second result/ })).toBeTruthy()
  })

  it('keeps settled message results visible while the next query loads', async () => {
    vi.useFakeTimers()
    let resolveRefresh:
      ((value: { results: SessionSearchResult[]; nextCursor: null }) => void) | undefined
    const request = vi
      .fn()
      .mockResolvedValueOnce({ results: [RESULT], nextCursor: null })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh = resolve
          }),
      )
    const onSelect = vi.fn()
    render(
      <SessionSearch
        transport={new TestTransport((method, params) => request(method, params))}
        projects={PROJECTS}
        onSelect={onSelect}
        onClose={() => undefined}
      />,
    )

    const search = screen.getByLabelText('Search every chat')
    fireEvent.change(search, { target: { value: 'regres' } })
    await act(async () => {
      vi.advanceTimersByTime(80)
      await Promise.resolve()
    })
    expect(screen.getByText('Messages and output')).toBeTruthy()
    expect(screen.getByRole('option', { name: /Fix regression/ })).toBeTruthy()

    fireEvent.change(search, { target: { value: 'second' } })
    expect(screen.getByText('Messages and output')).toBeTruthy()
    expect(screen.getByRole('option', { name: /Fix regression/ })).toBeTruthy()
    fireEvent.keyDown(search, { key: 'Enter' })
    fireEvent.click(screen.getByRole('option', { name: /Fix regression/ }))
    expect(onSelect).not.toHaveBeenCalled()
    await act(async () => vi.advanceTimersByTime(80))
    expect(screen.getByText('Messages and output')).toBeTruthy()

    await act(async () => {
      resolveRefresh?.({
        results: [
          {
            ...RESULT,
            threadId: 'second-thread',
            threadTitle: 'Second result',
            snippet: [{ text: 'second', highlighted: true }],
          },
        ],
        nextCursor: null,
      })
      await Promise.resolve()
    })
    expect(screen.queryByRole('option', { name: /Fix regression/ })).toBeNull()
    expect(screen.getByRole('option', { name: /Second result/ })).toBeTruthy()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('second-thread', RESULT.turnId)
  })

  it('shows ACP title and content matches with their source product name', async () => {
    const transport = new TestTransport(async () => ({
      results: [
        { ...RESULT, threadId: 'gemini-thread', threadTitle: 'Gemini roadmap', provider: 'acp' },
      ],
      nextCursor: null,
    }))
    render(
      <SessionSearch
        transport={transport}
        projects={PROJECTS}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )

    fireEvent.change(screen.getByLabelText('Search every chat'), { target: { value: 'gemini' } })
    await waitFor(() => {
      expect(screen.getAllByRole('option', { name: /Gemini roadmap.*Gemini CLI/ })).toHaveLength(2)
    })
    for (const option of screen.getAllByRole('option', { name: /Gemini roadmap.*Gemini CLI/ })) {
      const identity = option.querySelector('.source-identity')
      expect(identity?.getAttribute('title')).toBe('Gemini CLI')
      expect(identity?.querySelector('svg')?.getAttribute('width')).toBe('11')
      expect(identity?.querySelector('path')?.getAttribute('d')).toContain('M11.04 19.32')
    }
  })

  it('keeps same-turn, same-timestamp content hits distinct by server identity', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const onSelect = vi.fn()
    const transport = new TestTransport(async () => ({
      results: [
        { ...RESULT, resultId: 'message:item-1' },
        { ...RESULT, resultId: 'tool:item-2' },
      ],
      nextCursor: null,
    }))
    render(
      <SessionSearch
        transport={transport}
        projects={[]}
        onSelect={onSelect}
        onClose={() => undefined}
      />,
    )

    fireEvent.change(screen.getByLabelText('Search every chat'), {
      target: { value: 'regression' },
    })

    const hits = await screen.findAllByRole('option', { name: /Fix regression/ })
    expect(hits).toHaveLength(2)
    fireEvent.click(hits[0]!)
    fireEvent.click(hits[1]!)
    expect(onSelect).toHaveBeenNthCalledWith(1, 'thread-1', 'turn-2')
    expect(onSelect).toHaveBeenNthCalledWith(2, 'thread-1', 'turn-2')
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain('same key')
  })

  it('keeps the focused result selected when title rows are inserted ahead of it', async () => {
    const transport = new TestTransport(async () => ({
      results: [{ ...RESULT, resultId: 'message:item-1' }],
      nextCursor: null,
    }))
    const view = render(
      <SessionSearch
        transport={transport}
        projects={PROJECTS}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )
    fireEvent.change(screen.getByLabelText('Search every chat'), {
      target: { value: 'regression' },
    })
    const contentHit = await screen.findByRole('option', { name: /Fix regression/ })
    act(() => contentHit.focus())
    await waitFor(() => expect(contentHit.getAttribute('aria-selected')).toBe('true'))

    view.rerender(
      <SessionSearch
        transport={transport}
        projects={[
          {
            ...PROJECTS[0]!,
            sessions: [
              ...PROJECTS[0]!.sessions,
              {
                id: 'new-title-thread',
                title: 'Regression urgent',
                provider: 'codex' as const,
                createdAt: 100,
              },
            ],
          },
        ]}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )

    expect(screen.getByRole('option', { name: /Fix regression/ })).toBe(contentHit)
    expect(document.activeElement).toBe(contentHit)
    expect(contentHit.getAttribute('aria-selected')).toBe('true')
  })

  it('appends indistinguishable content hits without duplicate React keys', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        results: [{ ...RESULT, resultId: 'message:item-1' }],
        nextCursor: 'page-2',
      })
      .mockResolvedValueOnce({
        results: [{ ...RESULT, resultId: 'message:item-2' }],
        nextCursor: null,
      })
    render(
      <SessionSearch
        transport={new TestTransport((method, params) => request(method, params))}
        projects={[]}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )
    fireEvent.change(screen.getByLabelText('Search every chat'), {
      target: { value: 'regression' },
    })
    expect(await screen.findAllByRole('option', { name: /Fix regression/ })).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Load more results' }))

    await waitFor(() => {
      expect(screen.getAllByRole('option', { name: /Fix regression/ })).toHaveLength(2)
    })
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain('same key')
  })

  it('retains title and content row instances across equivalent rerenders', async () => {
    const transport = new TestTransport(async () => ({
      results: [{ ...RESULT, resultId: 'message:item-1' }],
      nextCursor: null,
    }))
    const view = render(
      <SessionSearch
        transport={transport}
        projects={PROJECTS}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )
    fireEvent.change(screen.getByLabelText('Search every chat'), {
      target: { value: 'regression' },
    })
    const titleHit = screen.getByRole('option', { name: /Regression planning/ })
    const contentHit = await screen.findByRole('option', { name: /Fix regression/ })

    view.rerender(
      <SessionSearch
        transport={transport}
        projects={PROJECTS.map((project) => ({
          ...project,
          sessions: project.sessions.map((session) => ({ ...session })),
        }))}
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    )

    expect(screen.getByRole('option', { name: /Regression planning/ })).toBe(titleHit)
    expect(screen.getByRole('option', { name: /Fix regression/ })).toBe(contentHit)
  })

  it('keeps duplicate legacy results usable when resultId is omitted', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const onSelect = vi.fn()
    const transport = new TestTransport(async () => ({
      results: [RESULT, { ...RESULT }],
      nextCursor: null,
    }))
    const view = render(
      <SessionSearch
        transport={transport}
        projects={[]}
        onSelect={onSelect}
        onClose={() => undefined}
      />,
    )
    fireEvent.change(screen.getByLabelText('Search every chat'), {
      target: { value: 'regression' },
    })
    const legacyHits = await screen.findAllByRole('option', { name: /Fix regression/ })

    fireEvent.click(legacyHits[0]!)
    fireEvent.click(legacyHits[1]!)
    expect(onSelect).toHaveBeenCalledTimes(2)
    expect(consoleError.mock.calls.flat().join(' ')).not.toContain('same key')

    view.rerender(
      <SessionSearch
        transport={transport}
        projects={[{ path: 'D:\\other', name: 'Other', sessions: [] }]}
        onSelect={onSelect}
        onClose={() => undefined}
      />,
    )
    const rerenderedHits = screen.getAllByRole('option', { name: /Fix regression/ })
    expect(rerenderedHits[0]).toBe(legacyHits[0])
    expect(rerenderedHits[1]).toBe(legacyHits[1])
  })
})
