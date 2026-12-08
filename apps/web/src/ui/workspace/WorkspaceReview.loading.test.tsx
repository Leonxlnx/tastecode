// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionDiff } from '@harness/contracts'
import { TestTransport } from '../../../../ui/src/engine/lib/test-transport.js'
import { WorkspaceReview } from './WorkspaceReview.js'

const loads = vi.hoisted(() => ({ parser: vi.fn(), view: vi.fn() }))
vi.mock('@pierre/diffs', () => {
  loads.parser()
  return { parsePatchFiles: vi.fn() }
})
vi.mock('@pierre/diffs/react', () => {
  loads.view()
  return { CodeView: () => null }
})

afterEach(cleanup)

it('loads the diff library only for a response with files', async () => {
  let fail!: (cause: Error) => void
  let response = new Promise<SessionDiff>((_, reject) => (fail = reject))
  const transport = new TestTransport((method) => {
    if (method === 'workspace.diff') return response
    throw new Error(method)
  })
  render(<WorkspaceReview transport={transport} projectPath="/repo" theme="dark" />)
  await screen.findByText('Loading diff…')
  expect(loads.parser).not.toHaveBeenCalled()
  expect(loads.view).not.toHaveBeenCalled()
  await act(async () => fail(new Error('checkout unavailable')))
  await screen.findByText('Changes could not be read')
  expect(loads.parser).not.toHaveBeenCalled()
  expect(loads.view).not.toHaveBeenCalled()

  const clean = { threadId: 'w', version: 'clean', files: [] }
  response = Promise.resolve(clean)
  fireEvent.click(screen.getByRole('button', { name: 'Refresh diff' }))
  await screen.findByText('Working tree is clean')
  expect(loads.parser).not.toHaveBeenCalled()
  expect(loads.view).not.toHaveBeenCalled()

  response = Promise.resolve({
    ...clean,
    version: 'changed',
    files: [{ path: 'image.png', status: 'added', binary: true, hunks: [] }],
  })
  fireEvent.click(screen.getByRole('button', { name: 'Refresh diff' }))
  await screen.findByText('Binary file changed')
  expect(loads.parser).toHaveBeenCalledOnce()
  expect(loads.view).toHaveBeenCalledOnce()
})
