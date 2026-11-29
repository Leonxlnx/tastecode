// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TestTransport } from '../../test-transport.js'
import { WorkspaceFiles } from './WorkspaceFiles.js'

const entry = (path: string) => ({
  name: path.split('/').at(-1)!,
  path,
  kind: 'file' as const,
  size: 12,
  modifiedAt: 0,
  restricted: false,
})
const contents = (path: string, content: string) => ({
  name: path,
  path,
  content,
  size: content.length,
  binary: false,
  truncated: false,
})
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('workspace file refresh', () => {
  it('rereads the selected file and removes deleted contents on failure', async () => {
    let read = 0
    const transport = new TestTransport((method) => {
      if (method === 'workspace.listDirectory') return { path: '', entries: [entry('file.ts')] }
      if (method === 'workspace.readFile') {
        read += 1
        if (read === 3) throw new Error('File no longer exists')
        return contents('file.ts', read === 1 ? 'old' : 'updated')
      }
      throw new Error(`Unexpected ${method}`)
    })
    render(<WorkspaceFiles transport={transport} projectPath="/project" />)
    fireEvent.click(await screen.findByTitle('file.ts'))
    expect(await screen.findByText('3 B')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }))
    expect(await screen.findByText('7 B')).toBeTruthy()
    expect(screen.queryByText('3 B')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', ' File no longer exists')
    expect(screen.queryByText('7 B')).toBeNull()
  })

  it('keeps the open file mounted while a refresh rereads it', async () => {
    const reread = deferred<ReturnType<typeof contents>>()
    let reads = 0
    const transport = new TestTransport((method) => {
      if (method === 'workspace.listDirectory') return { path: '', entries: [entry('file.ts')] }
      if (method === 'workspace.readFile') {
        reads += 1
        return reads === 1 ? contents('file.ts', 'old') : reread.promise
      }
      throw new Error(`Unexpected ${method}`)
    })
    const view = render(<WorkspaceFiles transport={transport} projectPath="/project" />)
    fireEvent.click(await screen.findByTitle('file.ts'))
    await screen.findByText('3 B')
    const scroller = view.container.querySelector<HTMLElement>('.workspace-code')!
    scroller.scrollTop = 400

    fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }))
    expect(screen.queryByText('Opening file…')).toBeNull()
    expect(screen.getByText('3 B')).toBeTruthy()
    await act(async () => reread.resolve(contents('file.ts', 'updated')))
    expect(screen.getByText('7 B')).toBeTruthy()
    expect(view.container.querySelector('.workspace-code')).toBe(scroller)
    expect(scroller.scrollTop).toBe(400)
  })

  it('ignores an open-file refresh that finishes after selecting another file', async () => {
    const stale = deferred<ReturnType<typeof contents>>()
    let reads = 0
    const transport = new TestTransport((method) => {
      if (method === 'workspace.listDirectory')
        return { path: '', entries: [entry('first.ts'), entry('second.ts')] }
      if (method === 'workspace.readFile') {
        reads += 1
        return reads === 2 ? stale.promise : contents(reads === 1 ? 'first.ts' : 'second.ts', 'new')
      }
      throw new Error(`Unexpected ${method}`)
    })
    render(<WorkspaceFiles transport={transport} projectPath="/project" />)
    fireEvent.click(await screen.findByTitle('first.ts'))
    await screen.findByText('3 B')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }))
    fireEvent.click(screen.getByTitle('second.ts'))
    await screen.findByText('3 B')
    await act(async () => stale.resolve(contents('first.ts', 'stale contents')))
    expect(screen.queryByText('14 B')).toBeNull()
    expect(screen.getByText('3 B')).toBeTruthy()
  })
  it('lists each expanded sibling once without comparing every sibling to every reply', async () => {
    const paths = Array.from({ length: 12 }, (_, index) => `refresh-probe-${index}`)
    const roots = paths.map((path) => ({ ...entry(path), kind: 'directory' as const }))
    const requests: string[] = []
    const transport = new TestTransport((method, params) => {
      if (method !== 'workspace.listDirectory') throw new Error(`Unexpected ${method}`)
      const directory = (params as { directory?: string }).directory ?? ''
      requests.push(directory)
      return { path: directory, entries: directory ? [] : roots }
    })
    render(<WorkspaceFiles transport={transport} projectPath="/work/site" />)
    await screen.findByTitle(paths[0]!)
    await act(async () => {
      for (const path of paths) fireEvent.click(screen.getByTitle(path))
    })
    requests.length = 0
    const prefixes = new Set(paths.map((path) => `${path}/`))
    const matchesPrefix = vi.spyOn(String.prototype, 'startsWith')
    try {
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh files' })))
      const checks = matchesPrefix.mock.calls.filter(([prefix]) => prefixes.has(prefix)).length
      expect(checks).toBeLessThanOrEqual(paths.length)
    } finally {
      matchesPrefix.mockRestore()
    }
    expect(requests).toEqual(['', ...paths])
  })

  it.each(['/work/site', 'C:\\work\\site'])(
    'prunes a renamed child under a collapsed folder while preserving newer expansions in %s',
    async (projectPath) => {
      const folder = (path: string) => ({ ...entry(path), kind: 'directory' as const })
      const root = { path: '', entries: [folder('src'), folder('src-old')] }
      const delayed = deferred<typeof root>()
      let holdRoot = false
      let renamed = false
      const requests: string[] = []
      const transport = new TestTransport((method, params) => {
        if (method !== 'workspace.listDirectory') throw new Error(`Unexpected ${method}`)
        const directory = (params as { directory?: string }).directory ?? ''
        requests.push(directory)
        if (!directory) return holdRoot ? delayed.promise : root
        if (directory === 'src')
          return { path: directory, entries: [folder(renamed ? 'src/moved' : 'src/deep')] }
        return { path: directory, entries: [entry(`${directory}/file.ts`)] }
      })
      render(<WorkspaceFiles transport={transport} projectPath={projectPath} />)
      fireEvent.click(await screen.findByTitle('src'))
      fireEvent.click(await screen.findByTitle('src/deep'))
      await screen.findByTitle('src/deep/file.ts')
      fireEvent.click(screen.getByTitle('src'))

      requests.length = 0
      holdRoot = true
      renamed = true
      fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }))
      fireEvent.click(screen.getByTitle('src-old'))
      await screen.findByTitle('src-old/file.ts')
      await act(async () => delayed.resolve(root))
      expect(requests).toEqual(['', 'src-old', 'src'])
      expect(screen.getByTitle('src').getAttribute('aria-expanded')).toBe('false')
      expect(screen.getByTitle('src-old/file.ts')).toBeTruthy()

      fireEvent.click(screen.getByTitle('src'))
      expect((await screen.findByTitle('src/moved')).getAttribute('aria-expanded')).toBe('false')
      renamed = false
      holdRoot = false
      requests.length = 0
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Refresh files' })))
      expect(requests).toEqual(['', 'src', 'src-old'])
      expect(screen.getByTitle('src/deep').getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByTitle('src/deep/file.ts')).toBeNull()
    },
  )

  it('closes a folder the agent deleted instead of reporting it missing on every refresh', async () => {
    const folder = (path: string) => ({ ...entry(path), kind: 'directory' as const })
    let deleted = false
    const transport = new TestTransport((method, params) => {
      if (method !== 'workspace.listDirectory') throw new Error(`Unexpected ${method}`)
      const directory = (params as { directory?: string }).directory ?? ''
      if (!directory)
        return {
          path: '',
          entries: deleted ? [entry('file.ts')] : [folder('tmp'), entry('file.ts')],
        }
      if (deleted) throw new Error("ENOENT: no such file or directory, realpath '/project/tmp'")
      return { path: directory, entries: [entry('tmp/log.txt')] }
    })
    const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    render(<WorkspaceFiles transport={transport} projectPath="/project" />)
    fireEvent.click(await screen.findByTitle('tmp'))
    expect(await screen.findByTitle('tmp/log.txt')).toBeTruthy()

    deleted = true
    for (let refresh = 0; refresh < 2; refresh += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }))
      await settle()
      expect(screen.queryByTitle('tmp')).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
    }

    deleted = false
    fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }))
    await settle()
    expect(screen.getByTitle('tmp').getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTitle('tmp/log.txt')).toBeNull()
  })
})

describe('workspace file search', () => {
  it('opens a matching directory and its unopened ancestors in the tree', async () => {
    vi.useFakeTimers()
    const folder = (path: string) => ({ ...entry(path), kind: 'directory' as const })
    const transport = new TestTransport((method, params) => {
      if (method === 'workspace.searchFiles')
        return { entries: [folder('src/deep')], truncated: false }
      if (method === 'workspace.listDirectory') {
        const directory = (params as { directory?: string }).directory ?? ''
        return {
          path: directory,
          entries:
            directory === 'src/deep'
              ? [entry('src/deep/file.ts')]
              : [folder(directory === 'src' ? 'src/deep' : 'src')],
        }
      }
      throw new Error(`Unexpected ${method}`)
    })
    render(<WorkspaceFiles transport={transport} projectPath="/project" />)
    const input = screen.getByLabelText('Filter workspace files')
    fireEvent.change(input, { target: { value: 'deep' } })
    await act(() => vi.advanceTimersByTimeAsync(200))
    await act(async () => fireEvent.click(screen.getByTitle('src/deep')))
    expect(input).toHaveProperty('value', '')
    expect(screen.getByTitle('src/deep/file.ts')).toBeTruthy()
    expect(screen.getByTitle('src').getAttribute('aria-expanded')).toBe('true')
  })

  it('debounces a project-wide search and opens results from unopened folders', async () => {
    vi.useFakeTimers()
    const transport = new TestTransport((method, params) => {
      if (method === 'workspace.listDirectory') return { path: '', entries: [] }
      if (method === 'workspace.searchFiles')
        return { entries: [entry('src/deep/needle.ts')], truncated: true }
      if (method === 'workspace.readFile')
        return contents((params as { path: string }).path, 'searched')
      throw new Error(`Unexpected ${method}`)
    })
    render(<WorkspaceFiles transport={transport} projectPath="/project" threadId="isolated" />)
    const input = screen.getByLabelText('Filter workspace files')
    fireEvent.change(input, { target: { value: 'need' } })
    await act(() => vi.advanceTimersByTimeAsync(100))
    expect(
      transport.requests.filter((request) => request.method === 'workspace.searchFiles'),
    ).toHaveLength(0)
    fireEvent.change(input, { target: { value: ' needle ' } })
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(
      transport.requests.filter((request) => request.method === 'workspace.searchFiles'),
    ).toEqual([
      {
        method: 'workspace.searchFiles',
        params: { projectPath: '/project', threadId: 'isolated', query: 'needle', limit: 500 },
      },
    ])
    expect(screen.getByText(/More files match/)).toBeTruthy()
    await act(async () => fireEvent.click(screen.getByTitle('src/deep/needle.ts')))
    expect(screen.getByText('8 B')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }))
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(
      transport.requests.filter((request) => request.method === 'workspace.searchFiles'),
    ).toHaveLength(2)
  })

  it('keeps search results on screen while a refresh searches again', async () => {
    vi.useFakeTimers()
    const reply = deferred<{ entries: ReturnType<typeof entry>[]; truncated: boolean }>()
    let searches = 0
    const transport = new TestTransport((method) => {
      if (method === 'workspace.listDirectory') return { path: '', entries: [] }
      if (method === 'workspace.searchFiles') {
        searches += 1
        return searches === 1
          ? { entries: [entry('src/needle.ts')], truncated: false }
          : reply.promise
      }
      throw new Error(`Unexpected ${method}`)
    })
    render(<WorkspaceFiles transport={transport} projectPath="/project" />)
    fireEvent.change(screen.getByLabelText('Filter workspace files'), {
      target: { value: 'needle' },
    })
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(screen.getByTitle('src/needle.ts')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Refresh files' }))
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(searches).toBe(2)
    expect(screen.getByTitle('src/needle.ts')).toBeTruthy()
    expect(screen.queryByText('Searching files…')).toBeNull()
    await act(async () => reply.resolve({ entries: [entry('lib/needle.ts')], truncated: false }))
    expect(screen.getByTitle('lib/needle.ts')).toBeTruthy()
    expect(screen.queryByTitle('src/needle.ts')).toBeNull()
  })

  it('ignores stale query and project replies and restores the tree on clear', async () => {
    vi.useFakeTimers()
    const pending: Array<
      ReturnType<typeof deferred<{ entries: ReturnType<typeof entry>[]; truncated: boolean }>>
    > = []
    const transport = new TestTransport((method) => {
      if (method === 'workspace.listDirectory') return { path: '', entries: [entry('root.ts')] }
      if (method === 'workspace.searchFiles') {
        const request = deferred<{ entries: ReturnType<typeof entry>[]; truncated: boolean }>()
        pending.push(request)
        return request.promise
      }
      throw new Error(`Unexpected ${method}`)
    })
    const view = render(<WorkspaceFiles transport={transport} projectPath="/first" />)
    const input = screen.getByLabelText('Filter workspace files')
    fireEvent.change(input, { target: { value: 'first' } })
    await act(() => vi.advanceTimersByTimeAsync(200))
    fireEvent.change(input, { target: { value: 'second' } })
    await act(() => vi.advanceTimersByTimeAsync(200))
    await act(async () =>
      pending[1]!.resolve({ entries: [entry('deep/second.ts')], truncated: false }),
    )
    await act(async () =>
      pending[0]!.resolve({ entries: [entry('deep/first.ts')], truncated: false }),
    )
    expect(screen.getByTitle('deep/second.ts')).toBeTruthy()
    expect(screen.queryByTitle('deep/first.ts')).toBeNull()

    fireEvent.change(input, { target: { value: 'pending' } })
    await act(() => vi.advanceTimersByTimeAsync(200))
    view.rerender(<WorkspaceFiles transport={transport} projectPath="/second" />)
    await act(async () =>
      pending[2]!.resolve({ entries: [entry('old-project.ts')], truncated: false }),
    )
    expect(screen.queryByTitle('old-project.ts')).toBeNull()
    fireEvent.change(input, { target: { value: '' } })
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(screen.getByTitle('root.ts')).toBeTruthy()
    expect(screen.queryByTitle('deep/second.ts')).toBeNull()
  })

  it('falls back to the loaded tree when a server does not support file search', async () => {
    vi.useFakeTimers()
    const transport = new TestTransport((method) => {
      if (method === 'workspace.listDirectory')
        return { path: '', entries: [entry('local.ts'), entry('other.md')] }
      throw new Error('Unknown method workspace.searchFiles')
    })
    render(<WorkspaceFiles transport={transport} projectPath="/project" />)
    fireEvent.change(screen.getByLabelText('Filter workspace files'), {
      target: { value: 'local' },
    })
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(screen.getByTitle('local.ts')).toBeTruthy()
    expect(screen.queryByTitle('other.md')).toBeNull()
    expect(screen.getByText(/Showing matches in loaded folders only/)).toBeTruthy()
  })
})
