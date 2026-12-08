// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StrictMode } from 'react'
import type { DomainEvent, MethodName } from '@harness/contracts'
import { IndeterminateRequestError } from '../../../../ui/src/engine/lib/transport.js'
import { TestTransport } from '../../../../ui/src/engine/lib/test-transport.js'
import type { ThreadFrameStore } from '../../thread-frame-store.js'
import { WorkspacePanel } from './WorkspacePanel.js'
import { WorkspaceSideChat } from './WorkspaceSideChat.js'

vi.mock('../Thread.js', () => ({
  Thread: ({ frameStore }: { frameStore: ThreadFrameStore }) => (
    <div data-testid="side-thread">
      {frameStore
        .getSnapshot()
        .items.map((item) => item.text)
        .join('|')}
    </div>
  ),
}))

afterEach(() => {
  cleanup()
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function answer(seq: number, text: string) {
  const event: DomainEvent = {
    type: 'item.completed',
    item: {
      id: `answer-${seq}`,
      turnId: 'turn-1',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      text,
      createdAt: seq,
    },
  }
  return { seq, event }
}

/** Mirrors the server: one side thread per main chat, gone once it is closed. */
function sideChatServer(startGate?: () => Promise<void> | undefined) {
  const sideThreads = new Map<string, string>()
  const histories = new Map<string, { seq: number; event: DomainEvent }[]>()
  const live = new Set<string>()
  let created = 0
  let turns = 0
  const claims = new Map<string, Promise<string>>()
  const transport = new TestTransport(async (method, params, scope) => {
    const values = params as Record<string, string>
    if (method === 'sideChat.start') {
      // Like the server, a reclaim only re-attaches a view it still holds.
      if (scope?.startsWith('side-reclaim:')) {
        const claim = claims.get(scope.replace('side-reclaim:', 'side-view:'))
        const threadId = claim ? await claim : undefined
        if (!threadId || !live.has(threadId)) throw new Error('Side chat view not found')
        return { threadId }
      }
      const start = (async () => {
        await startGate?.()
        const parentThreadId = values['parentThreadId']!
        let threadId = sideThreads.get(parentThreadId)
        if (!threadId) {
          threadId = `side-${++created}`
          sideThreads.set(parentThreadId, threadId)
          live.add(threadId)
        }
        return threadId
      })()
      if (scope) claims.set(scope, start)
      return { threadId: await start }
    }
    if (method === 'sideChat.close') {
      const handle = values['threadId']!
      const viewId = scope ?? handle
      const threadId = (await claims.get(viewId)) ?? handle
      claims.delete(viewId)
      live.delete(threadId)
      histories.delete(threadId)
      for (const [parent, child] of sideThreads) {
        if (child === threadId) sideThreads.delete(parent)
      }
      return {}
    }
    if (method === 'thread.history') {
      const { threadId, afterSeq = 0 } = params as { threadId: string; afterSeq?: number }
      // Like the server's thread.history route, every read of a chat it purged or
      // closed fails: the route marks the chat read, which throws without a row.
      if (!live.has(threadId)) throw new Error('thread not found')
      const events = (histories.get(threadId) ?? []).filter(({ seq }) => seq > afterSeq)
      return { events, running: false }
    }
    if (method === 'thread.sendTurn') {
      if (!live.has(values['threadId']!)) throw new Error(`no such thread: ${values['threadId']}`)
      return { queued: false, turnId: `turn-${++turns}` }
    }
    throw new Error(`Unhandled test request: ${method}`)
  })
  const calls = (method: MethodName) =>
    transport.requests.filter((request) => request.method === method).map(({ params }) => params)
  const restart = () => {
    claims.clear()
    sideThreads.clear()
    histories.clear()
    live.clear()
  }
  /** Drops this window's views, as their expiry does; another window keeps the chat. */
  const expireViews = () => claims.clear()
  return { transport, calls, live, restart, histories, expireViews }
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)))

function panelProps(transport: TestTransport) {
  return {
    open: true,
    expanded: false,
    width: 400,
    transport,
    theme: 'dark' as const,
    threadId: 'main-1',
    projectPath: '/ws',
    sideChatParentStatus: 'idle' as const,
    sideChatStartOptions: { approval: 'ask' as const },
    nativeSurfacesVisible: true,
    onOpen: vi.fn(),
    onClose: vi.fn(),
    onWidthChange: vi.fn(),
  }
}

function send(composer: HTMLElement, text: string) {
  fireEvent.change(composer, { target: { value: text } })
  fireEvent.keyDown(composer, { key: 'Enter' })
}

describe('Temporary chat views', () => {
  it('keeps the conversation without starting a provider on reconnect after a server restart', async () => {
    const { transport, live, restart, histories } = sideChatServer()
    histories.set('side-1', [answer(7, 'Keep this conversation')])
    render(<WorkspacePanel {...panelProps(transport)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Temporary chat' }))
    await screen.findByText('Keep this conversation')
    const request = vi.spyOn(transport, 'request')
    act(() => transport.emitState('reconnecting'))
    restart()
    request.mockClear()
    await act(async () => transport.emitState('open'))
    await settle()

    expect(live.size).toBe(0)
    // The rejected reclaim is followed by the silent tail read, which the gone chat refuses.
    expect(request.mock.calls).toEqual([
      [
        'sideChat.start',
        { parentThreadId: 'main-1', approval: 'ask' },
        expect.stringMatching(/^side-reclaim:/),
      ],
      ['thread.history', { threadId: 'side-1', afterSeq: 7 }],
    ])
    expect(screen.getByText('Keep this conversation')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Close Temporary chat' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Temporary chat' }))
    await waitFor(() => expect([...live]).toEqual(['side-2']))
  })

  it('reads what the chat said while away after its reclaim is rejected', async () => {
    const { transport, live, histories, expireViews } = sideChatServer()
    const history = [answer(1, 'Original answer')]
    histories.set('side-1', history)
    const request = vi.spyOn(transport, 'request')
    render(
      <WorkspaceSideChat
        active
        parentThreadId="main-1"
        parentStatus="idle"
        transport={transport}
        startOptions={{}}
      />,
    )
    await screen.findByText('Original answer')
    act(() => transport.emitState('reconnecting'))
    expireViews()
    history.push(answer(2, 'Offline answer'))
    request.mockClear()
    await act(async () => transport.emitState('open'))

    await waitFor(() =>
      expect(screen.getByTestId('side-thread').textContent).toBe('Original answer|Offline answer'),
    )
    expect(request.mock.calls).toEqual([
      ['sideChat.start', { parentThreadId: 'main-1' }, expect.stringMatching(/^side-reclaim:/)],
      ['thread.history', { threadId: 'side-1', afterSeq: 1 }],
    ])
    expect([...live]).toEqual(['side-1'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('re-sends the scoped start on reconnect after losing the original start reply', async () => {
    const { transport, calls, live } = sideChatServer()
    const original = transport.request.bind(transport)
    const request = vi.spyOn(transport, 'request').mockImplementationOnce(async (...args) => {
      await original(...args)
      transport.emitState('reconnecting')
      throw new IndeterminateRequestError('Lost start reply')
    })
    render(
      <WorkspaceSideChat
        active
        parentThreadId="main-1"
        parentStatus="idle"
        transport={transport}
        startOptions={{}}
      />,
    )
    await screen.findByText('Lost start reply')
    expect(calls('thread.history')).toEqual([])
    const scope = request.mock.calls[0]?.[2]
    expect(scope).toMatch(/^side-view:/)
    request.mockClear()
    await act(async () => transport.emitState('open'))

    expect(request.mock.calls).toEqual([
      ['sideChat.start', { parentThreadId: 'main-1' }, scope],
      ['thread.history', { threadId: 'side-1' }],
    ])
    expect([...live]).toEqual(['side-1'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not start again on reconnect after a start that failed for good', async () => {
    const { transport, live } = sideChatServer()
    const request = vi
      .spyOn(transport, 'request')
      .mockRejectedValueOnce(new Error('Claude Code is signed out'))
    render(
      <WorkspaceSideChat
        active
        parentThreadId="main-1"
        parentStatus="idle"
        transport={transport}
        startOptions={{}}
      />,
    )
    await screen.findByText('Claude Code is signed out')
    const scope = request.mock.calls[0]?.[2]
    expect(scope).toMatch(/^side-view:/)
    act(() => transport.emitState('reconnecting'))
    await act(async () => transport.emitState('open'))
    await settle()

    // The failed start is not sent again; releasing its claim tells the server to drop the view.
    expect(request.mock.calls.slice(1)).toEqual([['sideChat.close', { threadId: scope }, scope]])
    expect([...live]).toEqual([])
  })

  it('reclaims the mounted view on reconnect and closes by its known child ID', async () => {
    const { transport, live, histories } = sideChatServer()
    const history = [answer(1, 'Original answer')]
    histories.set('side-1', history)
    const request = vi.spyOn(transport, 'request')
    const view = render(
      <WorkspaceSideChat
        active
        parentThreadId="main-1"
        parentStatus="idle"
        transport={transport}
        startOptions={{}}
      />,
    )
    await screen.findByText('Original answer')
    const scope = request.mock.calls.find(([method]) => method === 'sideChat.start')?.[2]
    expect(scope).toMatch(/^side-view:/)
    act(() => transport.emitState('reconnecting'))
    history.push(answer(2, 'Offline answer'))
    request.mockClear()
    await act(async () => transport.emitState('open'))
    await waitFor(() =>
      expect(screen.getByTestId('side-thread').textContent).toBe('Original answer|Offline answer'),
    )
    expect(request.mock.calls).toEqual([
      [
        'sideChat.start',
        { parentThreadId: 'main-1' },
        scope?.replace('side-view:', 'side-reclaim:'),
      ],
      ['thread.history', { threadId: 'side-1', afterSeq: 1 }],
    ])
    expect([...live]).toEqual(['side-1'])
    view.unmount()
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('sideChat.close', { threadId: 'side-1' }, scope),
    )
    expect(live.size).toBe(0)
  })

  it('does not reclaim a view closed while its reclaim was in flight', async () => {
    const { transport, calls, live } = sideChatServer()
    render(<WorkspacePanel {...panelProps(transport)} />)
    fireEvent.click(screen.getByRole('button', { name: 'Temporary chat' }))
    await waitFor(() => expect(calls('thread.history')).toHaveLength(1))
    act(() => transport.emitState('reconnecting'))
    const gate = deferred()
    const original = transport.request.bind(transport)
    vi.spyOn(transport, 'request').mockImplementationOnce(async (...args) => {
      const result = await original(...args)
      await gate.promise
      return result
    })
    act(() => transport.emitState('open'))
    expect(calls('sideChat.start')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Close Temporary chat' }))
    await waitFor(() => expect(live.size).toBe(0))
    await act(async () => gate.resolve())
    expect(calls('sideChat.start')).toHaveLength(2)
    expect(calls('thread.history')).toHaveLength(1)
    expect(live.size).toBe(0)
  })

  it.each(['start reply', 'close request'])(
    'disposes the provider after a lost %s',
    async (lost) => {
      const live = new Set<string>()
      let starts = 0
      let disposals = 0
      const transport = new TestTransport((method) => {
        if (method === 'sideChat.start') {
          starts += 1
          live.add('side-1')
          if (lost === 'start reply') {
            transport.emitState('reconnecting')
            throw new IndeterminateRequestError('Lost start reply')
          }
          return { threadId: 'side-1' }
        }
        if (method === 'thread.history') return { events: [], running: false }
        if (method === 'sideChat.close') {
          if (transport.state !== 'open') throw new Error('Offline')
          if (live.delete('side-1')) disposals += 1
          return {}
        }
        throw new Error(`Unexpected request: ${method}`)
      })
      const view = render(
        <WorkspaceSideChat
          active
          parentThreadId="main-1"
          parentStatus="idle"
          transport={transport}
          startOptions={{}}
        />,
      )
      await waitFor(() => expect(live.size).toBe(1))
      act(() => transport.emitState('reconnecting'))
      view.unmount()
      await act(async () => transport.emitState('open'))
      expect(live.size).toBe(0)
      expect(disposals).toBe(1)
      expect(starts).toBe(1)
    },
  )

  it('withdraws an offline release when another panel reopens and keeps the provider across reconnect', async () => {
    const { transport, calls, live } = sideChatServer()
    const props = {
      active: true,
      parentThreadId: 'main-1',
      parentStatus: 'idle' as const,
      transport,
      startOptions: {},
    }
    const first = render(<WorkspaceSideChat {...props} />)
    await waitFor(() => expect(calls('thread.history')).toHaveLength(1))
    act(() => transport.emitState('reconnecting'))
    first.unmount()
    const next = render(<WorkspaceSideChat {...props} />)
    await waitFor(() => expect(calls('sideChat.start')).toHaveLength(2))
    act(() => transport.emitState('open'))
    await settle()
    expect(calls('sideChat.close')).toEqual([])
    expect([...live]).toEqual(['side-1'])
    next.unmount()
    await waitFor(() => expect(live.size).toBe(0))
  })

  it('does not send a delivered /side prompt again when Temporary chat reopens', async () => {
    const { transport, calls } = sideChatServer()
    render(
      <WorkspacePanel
        {...panelProps(transport)}
        sideChatPromptRequest={{
          parentThreadId: 'main-1',
          text: 'why did the build fail?',
          attachments: [],
          request: 1,
        }}
      />,
    )
    await waitFor(() => expect(calls('thread.sendTurn')).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: 'Close Temporary chat' }))
    await waitFor(() => expect(calls('sideChat.close')).toEqual([{ threadId: 'side-1' }]))
    fireEvent.click(await screen.findByRole('button', { name: 'Temporary chat' }))
    await waitFor(() => expect(calls('thread.history')).toHaveLength(2))
    await settle()

    expect(calls('sideChat.start')).toHaveLength(2)
    expect(calls('thread.sendTurn')).toHaveLength(1)
  })

  it('sends a /side prompt that arrives under React Strict Mode', async () => {
    const { transport, calls } = sideChatServer()
    render(
      <StrictMode>
        <WorkspaceSideChat
          active
          parentThreadId="main-1"
          parentStatus="idle"
          transport={transport}
          startOptions={{ approval: 'ask' }}
          promptRequest={{
            parentThreadId: 'main-1',
            text: 'why did the build fail?',
            attachments: [],
            request: 1,
          }}
        />
      </StrictMode>,
    )

    await waitFor(() =>
      expect(calls('thread.sendTurn')).toEqual([
        expect.objectContaining({ threadId: 'side-1', text: 'why did the build fail?' }),
      ]),
    )
    await settle()
    expect(calls('thread.sendTurn')).toHaveLength(1)
    expect(calls('sideChat.close')).toEqual([])
  })

  it('keeps a Temporary chat shown in both panels alive until the last one closes', async () => {
    const { transport, calls } = sideChatServer()
    const props = panelProps(transport)
    render(
      <>
        <WorkspacePanel {...props} placement="bottom" />
        <WorkspacePanel {...props} />
      </>,
    )
    const bottom = within(screen.getByRole('complementary', { name: 'Bottom workspace tools' }))
    const right = within(screen.getByRole('complementary', { name: 'Workspace tools' }))
    fireEvent.click(right.getByRole('button', { name: 'Temporary chat' }))
    fireEvent.click(bottom.getByRole('button', { name: 'Temporary chat' }))
    await waitFor(() => expect(calls('thread.history')).toHaveLength(2))

    fireEvent.click(bottom.getByRole('button', { name: 'Close bottom panel' }))
    await settle()
    expect(calls('sideChat.close')).toEqual([])

    send(right.getByRole('textbox', { name: 'Message temporary chat' }), 'still here?')
    await waitFor(() =>
      expect(calls('thread.sendTurn')).toEqual([
        expect.objectContaining({ threadId: 'side-1', text: 'still here?' }),
      ]),
    )
    await settle()
    expect(screen.queryByText(/no such thread/)).toBeNull()

    fireEvent.click(right.getByRole('button', { name: 'Close Temporary chat' }))
    await waitFor(() => expect(calls('sideChat.close')).toEqual([{ threadId: 'side-1' }]))
  })

  it('keeps the side thread for a view that is still starting it', async () => {
    const gate = deferred()
    let starts = 0
    const { transport, calls } = sideChatServer(() => (++starts === 2 ? gate.promise : undefined))
    const props = {
      active: true,
      parentThreadId: 'main-1',
      parentStatus: 'idle' as const,
      transport,
      startOptions: { approval: 'ask' as const },
    }
    const first = render(<WorkspaceSideChat {...props} />)
    await waitFor(() => expect(calls('thread.history')).toHaveLength(1))
    const second = render(<WorkspaceSideChat {...props} />)
    await waitFor(() => expect(calls('sideChat.start')).toHaveLength(2))

    first.unmount()
    await settle()
    expect(calls('sideChat.close')).toEqual([])

    gate.resolve()
    await waitFor(() => expect(calls('thread.history')).toHaveLength(2))
    send(screen.getByRole('textbox', { name: 'Message temporary chat' }), 'still here?')
    await waitFor(() => expect(calls('thread.sendTurn')).toHaveLength(1))
    await settle()
    expect(screen.queryByText(/no such thread/)).toBeNull()

    second.unmount()
    await waitFor(() => expect(calls('sideChat.close')).toEqual([{ threadId: 'side-1' }]))
  })

  it('closes a side thread that finishes starting after its only view is gone', async () => {
    const gate = deferred()
    const { transport, calls, live } = sideChatServer(() => gate.promise)
    const view = render(
      <WorkspaceSideChat
        active
        parentThreadId="main-1"
        parentStatus="idle"
        transport={transport}
        startOptions={{ approval: 'ask' }}
      />,
    )
    await waitFor(() => expect(calls('sideChat.start')).toHaveLength(1))

    view.unmount()
    gate.resolve()
    await settle()
    expect(live.size).toBe(0)

    await waitFor(() =>
      expect(calls('sideChat.close')).toEqual([{ threadId: expect.stringMatching(/^side-view:/) }]),
    )
  })
})
