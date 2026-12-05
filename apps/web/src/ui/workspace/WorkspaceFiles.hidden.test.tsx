// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TestTransport } from '../../test-transport.js'
import { WorkspaceFiles } from './WorkspaceFiles.js'

const entry = (path: string) => ({
  name: path,
  path,
  kind: 'file' as const,
  size: 12,
  modifiedAt: 0,
  restricted: false,
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function files() {
  const transport = new TestTransport((method, params) => {
    const threadId = (params as { threadId?: string }).threadId ?? 'none'
    if (method === 'workspace.listDirectory')
      return { path: '', entries: [entry(`${threadId}.ts`)] }
    if (method === 'workspace.searchFiles') return { entries: [], truncated: false }
    if (method === 'workspace.readFile')
      return { name: 'a.ts', path: 'a.ts', content: 'a', size: 1, binary: false, truncated: false }
    throw new Error(`Unexpected ${method}`)
  })
  const calls = (method: string, from = 0) =>
    transport.requests
      .slice(from)
      .filter((request) => request.method === method)
      .map((request) => request.params as { threadId?: string; query?: string; path?: string })
  const view = (threadId: string, active: boolean) => (
    <WorkspaceFiles
      transport={transport}
      projectPath="/project"
      threadId={threadId}
      active={active}
    />
  )
  const completeTurn = (threadId: string) =>
    act(() =>
      transport.emit('thread.event', {
        threadId,
        event: { type: 'turn.completed', turnId: 'turn', status: 'completed' },
      }),
    )
  return { transport, calls, view, completeTurn }
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(1_000))

it('reads nothing while hidden and loads the latest chat once when shown', async () => {
  vi.useFakeTimers()
  const { transport, calls, view, completeTurn } = files()
  const rendered = render(view('a', true))
  await settle()
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter workspace files' }), {
    target: { value: 'needle' },
  })
  await settle()
  expect(calls('workspace.listDirectory')).toHaveLength(1)
  expect(calls('workspace.searchFiles')).toHaveLength(1)

  rendered.rerender(view('a', false))
  const hidden = transport.requests.length
  completeTurn('a')
  act(() => transport.emitState('open'))
  await settle()
  rendered.rerender(view('b', false))
  completeTurn('b')
  await settle()
  rendered.rerender(view('c', false))
  await settle()
  expect(transport.requests.slice(hidden)).toEqual([])

  rendered.rerender(view('c', true))
  await settle()
  expect(calls('workspace.listDirectory', hidden)).toEqual([
    { projectPath: '/project', threadId: 'c' },
  ])
  expect(calls('workspace.searchFiles', hidden)).toEqual([
    { projectPath: '/project', threadId: 'c', query: 'needle', limit: 500 },
  ])
})

it('shows the same tree again without reading when nothing changed while hidden', async () => {
  vi.useFakeTimers()
  const { transport, view } = files()
  const rendered = render(view('a', true))
  await settle()
  const shown = transport.requests.length
  rendered.rerender(view('a', false))
  await settle()
  rendered.rerender(view('a', true))
  await settle()
  expect(transport.requests.slice(shown)).toEqual([])
  expect(screen.getByTitle('a.ts')).toBeTruthy()
})

it('refreshes once when shown after its own turn completed while hidden', async () => {
  vi.useFakeTimers()
  const { transport, calls, view, completeTurn } = files()
  const rendered = render(view('a', true))
  await settle()
  fireEvent.click(screen.getByTitle('a.ts'))
  await settle()
  rendered.rerender(view('a', false))
  const hidden = transport.requests.length
  completeTurn('a')
  completeTurn('a')
  await settle()
  expect(transport.requests.slice(hidden)).toEqual([])

  rendered.rerender(view('a', true))
  await settle()
  expect(calls('workspace.listDirectory', hidden)).toHaveLength(1)
  expect(calls('workspace.readFile', hidden)).toEqual([
    { projectPath: '/project', threadId: 'a', path: 'a.ts' },
  ])
})

it('still follows completed turns while shown', async () => {
  vi.useFakeTimers()
  const { transport, calls, view, completeTurn } = files()
  render(view('a', true))
  await settle()
  const shown = transport.requests.length
  completeTurn('a')
  await settle()
  expect(calls('workspace.listDirectory', shown)).toHaveLength(1)
})

function searchingFiles() {
  let heldAnswer: (() => void) | undefined
  const transport = new TestTransport((method, params) => {
    if (method === 'workspace.listDirectory') return { path: '', entries: [entry('a.ts')] }
    if (method === 'workspace.searchFiles') {
      const answer = { entries: [entry('needle.ts')], truncated: false }
      if ((params as { query: string }).query !== 'needlex') return answer
      return new Promise((resolve) => {
        heldAnswer = () => resolve({ entries: [], truncated: false })
      })
    }
    throw new Error(`Unexpected ${method}`)
  })
  const searches = () =>
    transport.requests
      .filter((request) => request.method === 'workspace.searchFiles')
      .map((request) => (request.params as { query: string }).query)
  render(<WorkspaceFiles transport={transport} projectPath="/project" threadId="a" active />)
  const type = (value: string) =>
    fireEvent.change(screen.getByRole('textbox', { name: 'Filter workspace files' }), {
      target: { value },
    })
  return { searches, type, answerHeld: () => act(async () => heldAnswer?.()) }
}

it('searches again for a query whose answer a typo replaced inside the debounce', async () => {
  vi.useFakeTimers()
  const { searches, type } = searchingFiles()
  await settle()
  type('needle')
  await settle()
  type('needlex')
  await act(() => vi.advanceTimersByTimeAsync(100))
  type('needle')
  await settle()
  expect(searches()).toEqual(['needle', 'needle'])
  expect(screen.queryByText('Searching files…')).toBeNull()
  expect(screen.getByTitle('needle.ts')).toBeTruthy()
})

it('searches again for a query whose answer a typo replaced while its search ran', async () => {
  vi.useFakeTimers()
  const { searches, type, answerHeld } = searchingFiles()
  await settle()
  type('needle')
  await settle()
  type('needlex')
  await settle()
  type('needle')
  await answerHeld()
  await settle()
  expect(searches()).toEqual(['needle', 'needlex', 'needle'])
  expect(screen.queryByText('Searching files…')).toBeNull()
  expect(screen.getByTitle('needle.ts')).toBeTruthy()
})
