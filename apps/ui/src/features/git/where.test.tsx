// @vitest-environment happy-dom
// What the window knows of a folder's git state is read again once a commit was made in Changes.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const git = vi.hoisted(() => ({
  files: [{ path: 'a.txt', added: 1, removed: 0 }] as { added: number; removed: number }[],
  git: undefined as 'failed' | undefined,
  hear: new Set<(message: { type: string }) => void>(),
}))
vi.mock('../../host', () => ({
  host: {
    engine: true,
    on: (listener: (message: { type: string }) => void) => {
      git.hear.add(listener)
      return () => git.hear.delete(listener)
    },
  },
  request: vi.fn(),
  readGit: async () => ({ branch: 'main', branches: ['main'] }),
  readChanges: async () => ({
    repo: true,
    root: '/work',
    branch: 'main',
    files: git.files,
    ...(git.git ? { git: git.git } : {}),
  }),
}))

const { useCommits, useRepo } = await import('./where')

it('says that nothing is left to commit after a commit, not where git did not answer', async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  let clean: boolean | undefined
  function Reads() {
    clean = useRepo('/work', useCommits(true))?.clean
    return null
  }
  const root = createRoot(document.createElement('div'))
  const heard = (type: string) =>
    act(async () => git.hear.forEach((listener) => listener({ type })))
  await act(async () => root.render(<Reads />))
  expect(clean).toBeUndefined()

  git.files = []
  await heard('repo.state')
  expect(clean).toBeUndefined()
  await heard('repo.committed')
  expect(clean).toBe(true)

  git.git = 'failed'
  await heard('repo.committed')
  expect(clean).toBeUndefined()
  await act(async () => root.unmount())
  expect(git.hear.size).toBe(0)
})
