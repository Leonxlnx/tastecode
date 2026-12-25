import type { HostMessage, ImportsState } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import { createImportsService, RESCAN_MS, RETRY_FAILED_MAX_MS, RETRY_FAILED_MS } from './service'

const chat = (id: string, folder: string, extra: Record<string, unknown> = {}) => ({
  id: `claude-code:${id}`,
  source: 'claude-code',
  title: `Chat ${id}`,
  folder,
  provider: 'claude-code',
  createdAt: 1,
  updatedAt: 2,
  continuation: 'session' as const,
  imported: false,
  ...extra,
})

const folder = (path: string) => ({
  path,
  name: path,
  label: path,
  isProject: false,
  missing: false,
})

function setup(resolver: TestRequestResolver) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: ImportsState[] = []
  const timers: { run: () => void; ms: number }[] = []
  const imports = createImportsService({
    connection,
    emit: (message: HostMessage) => {
      if (message.type === 'imports.state') said.push(message.imports)
    },
    later: (run, ms) => void timers.push({ run, ms }),
  })
  connection.connect()
  return {
    transport,
    imports,
    said,
    timers,
    last: () => said.at(-1)!,
    methods: () => transport.requests.map(({ method }) => method),
  }
}

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

describe('the imports half of the engine', () => {
  it('says nothing before a watch, then the scanned list', async () => {
    const t = setup(() => ({
      sources: [
        { id: 'claude-code', name: 'Claude Code', provider: 'claude-code', state: 'ready' },
      ],
      chats: [chat('a', '/work/site')],
      folders: [folder('/work/site')],
    }))
    await settle()
    expect(t.said).toEqual([])
    t.imports.handle({ type: 'imports.watch' })
    await Promise.resolve()
    expect(t.said[0]).toMatchObject({ known: false, scanning: true, chats: [] })
    await settle()
    expect(t.last()).toEqual({
      known: true,
      scanning: false,
      sources: [{ id: 'claude-code', name: 'Claude Code', agent: 'claude-code', state: 'ready' }],
      chats: [
        {
          id: 'claude-code:a',
          source: 'claude-code',
          title: 'Chat a',
          folder: '/work/site',
          agent: 'claude-code',
          updatedAt: 2,
          continuation: 'session',
          imported: false,
        },
      ],
      folders: [folder('/work/site')],
    })
    expect(t.timers).toEqual([])
  })

  it('asks again while a source is still listing, and stops once none is', async () => {
    let listing = true
    const t = setup(() => ({
      sources: [
        { id: 'codex', name: 'Codex', provider: 'codex', state: listing ? 'scanning' : 'ready' },
      ],
      chats: listing ? [] : [chat('a', '/w')],
      folders: listing ? [] : [folder('/w')],
    }))
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    expect(t.last().scanning).toBe(true)
    expect(t.timers.map(({ ms }) => ms)).toEqual([RESCAN_MS])
    listing = false
    t.timers.shift()!.run()
    await settle()
    expect(t.last()).toMatchObject({ scanning: false, known: true })
    expect(t.last().chats).toHaveLength(1)
    expect(t.timers).toEqual([])
    expect(t.methods()).toEqual(['chatImport.scan', 'chatImport.scan'])
  })

  it('asks again, more slowly, while a source could not be listed, until it is read', async () => {
    let failed = true
    const t = setup(() => ({
      sources: [
        { id: 'codex', name: 'Codex', provider: 'codex', state: 'ready' },
        {
          id: 'claude-code',
          name: 'Claude Code',
          provider: 'claude-code',
          state: failed ? 'failed' : 'ready',
        },
      ],
      chats: failed ? [] : [chat('a', '/w')],
      folders: failed ? [] : [folder('/w')],
    }))
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    expect(t.last()).toMatchObject({ known: true, scanning: false })
    expect(t.timers.map(({ ms }) => ms)).toEqual([RETRY_FAILED_MS])
    t.timers.shift()!.run()
    await settle()
    // Each ask reads every source again, so one that stays unreadable is asked for ever less.
    expect(t.timers.map(({ ms }) => ms)).toEqual([RETRY_FAILED_MS * 2])
    for (let ask = 0; ask < 8; ask++) {
      t.timers.shift()!.run()
      await settle()
    }
    expect(t.timers.map(({ ms }) => ms)).toEqual([RETRY_FAILED_MAX_MS])
    failed = false
    t.timers.shift()!.run()
    await settle()
    expect(t.last().chats).toHaveLength(1)
    expect(t.timers).toEqual([])
    expect(new Set(t.methods())).toEqual(new Set(['chatImport.scan']))
  })

  it('asks again soon for a source that lists now, also while a slow retry is planned', async () => {
    let state = 'failed'
    const t = setup(() => ({
      sources: [{ id: 'codex', name: 'Codex', provider: 'codex', state }],
      chats: [],
      folders: [],
    }))
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    const slow = t.timers.shift()!
    expect(slow.ms).toBe(RETRY_FAILED_MS)
    state = 'scanning'
    t.imports.handle({ type: 'imports.scan' })
    await settle()
    expect(t.timers.map(({ ms }) => ms)).toEqual([RESCAN_MS])
    // The slow one has nothing left to do.
    const asked = t.methods().length
    slow.run()
    await settle()
    expect(t.methods()).toHaveLength(asked)
    state = 'ready'
    t.timers.shift()!.run()
    await settle()
    expect(t.last().scanning).toBe(false)
    expect(t.timers).toEqual([])
  })

  it('does not sit out a long wait after failures once the server lists again', async () => {
    let state = 'failed'
    const t = setup(() => ({
      sources: [{ id: 'claude-code', name: 'Claude Code', provider: 'claude-code', state }],
      chats: [],
      folders: [],
    }))
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    t.timers.shift()!.run()
    await settle()
    const long = t.timers.shift()!
    expect(long.ms).toBe(RETRY_FAILED_MS * 2)
    state = 'scanning'
    t.imports.handle({ type: 'imports.scan' })
    await settle()
    expect(t.timers.map(({ ms }) => ms)).toEqual([RESCAN_MS])
    // The long one, still running, asks nothing any more.
    const asked = t.methods().length
    long.run()
    await settle()
    expect(t.methods()).toHaveLength(asked)
  })

  it('says a list that could not be read is no search any more, and asks again by itself', async () => {
    let broken = true
    const t = setup(() => {
      if (broken) throw new Error('The server is busy.')
      return { sources: [], chats: [chat('a', '/w')], folders: [folder('/w')] }
    })
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    expect(t.last()).toMatchObject({
      known: false,
      scanning: false,
      failed: 'The server is busy.',
    })
    expect(t.timers.map(({ ms }) => ms)).toEqual([RETRY_FAILED_MS])
    // Try again: looking until the answer is in.
    t.imports.handle({ type: 'imports.scan' })
    await Promise.resolve()
    expect(t.last()).toMatchObject({ known: false, scanning: true })
    expect(t.last().failed).toBeUndefined()
    await settle()
    expect(t.last().failed).toBe('The server is busy.')
    broken = false
    t.timers.shift()!.run()
    await settle()
    expect(t.last()).toMatchObject({ known: true, scanning: false })
    expect(t.last().failed).toBeUndefined()
    expect(t.timers).toEqual([])
  })

  it('keeps a source as still listing when the read after the first answer fails', async () => {
    let reads = 0
    const t = setup(() => {
      reads += 1
      if (reads === 2) throw new Error('The server is busy.')
      const source = { id: 'codex', name: 'Codex', provider: 'codex' }
      const state = reads === 1 ? 'scanning' : 'ready'
      return { sources: [{ ...source, state }], chats: [], folders: [] }
    })
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    expect(t.last()).toMatchObject({ known: true, scanning: true })
    t.timers.shift()!.run()
    await settle()
    // No search under way, but not one that found nothing either: the window can tell.
    expect(t.last()).toMatchObject({
      known: true,
      scanning: false,
      failed: 'The server is busy.',
      sources: [{ id: 'codex', state: 'scanning' }],
    })
    t.timers.shift()!.run()
    await settle()
    expect(t.last()).toMatchObject({ scanning: false, sources: [{ state: 'ready' }] })
    expect(t.last().failed).toBeUndefined()
  })

  it('starts a full import with no paths, chat filters or unrelated providers', async () => {
    const workspace = { projects: 2, chats: 1, pinned: 1, archived: 0, unavailable: 0 }
    const t = setup((method) =>
      method === 'chatImport.scan'
        ? {
            sources: [{ id: 't3-code', name: 'T3 Code', state: 'ready', workspace }],
            chats: [],
            folders: [],
          }
        : {
            state: 'running',
            workspace: 't3-code',
            matched: 0,
            total: 1,
            done: 0,
            imported: 0,
            failed: 0,
            projects: [],
          },
    )
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    expect(t.last().sources[0]?.workspace).toEqual(workspace)
    t.imports.handle({ type: 'imports.workspace', workspace: 't3-code' })
    await settle()
    expect(t.transport.requests.at(-1)).toMatchObject({
      method: 'chatImport.start',
      params: { workspace: 't3-code' },
    })
    expect(t.last().job).toMatchObject({ workspace: 't3-code', matched: 0 })
  })

  it('starts an import, follows its progress, names what failed and reads the list again', async () => {
    let imported = false
    const t = setup((method) => {
      if (method === 'chatImport.scan')
        return {
          sources: [
            { id: 'claude-code', name: 'Claude Code', provider: 'claude-code', state: 'ready' },
          ],
          chats: [chat('a', '/w', { imported }), chat('b', '/w')],
          folders: [folder('/w')],
        }
      if (method === 'chatImport.start')
        return { state: 'running', done: 0, total: 2, imported: 0, failed: 0, projects: [] }
      throw new Error(`unexpected ${method}`)
    })
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    t.imports.handle({ type: 'imports.start', chats: ['claude-code:a', 'claude-code:b'] })
    await settle()
    expect(t.transport.requests.at(-1)).toMatchObject({
      method: 'chatImport.start',
      params: { chats: ['claude-code:a', 'claude-code:b'] },
    })
    expect(t.last().job).toMatchObject({ state: 'running', total: 2 })
    imported = true
    t.transport.emit('chatImport.progress', {
      state: 'finished',
      done: 2,
      total: 2,
      imported: 1,
      failed: 1,
      projects: ['/w'],
      thread: 'external:claude-code:a',
      failedChats: [{ id: 'claude-code:b', title: 'Chat b' }],
    })
    await settle()
    expect(t.last().job).toEqual({
      state: 'finished',
      done: 2,
      total: 2,
      imported: 1,
      failed: 1,
      projects: ['/w'],
      chat: 'external:claude-code:a',
      failedChats: [{ id: 'claude-code:b', title: 'Chat b' }],
    })
    expect(t.last().chats[0]?.imported).toBe(true)
    expect(t.methods()).toEqual(['chatImport.scan', 'chatImport.start', 'chatImport.scan'])
  })

  // Its job lives in the server's memory: after a restart the window waited for it for good.
  it('ends an import the server knows nothing of any more, and takes a new one', async () => {
    let job: object | undefined
    const started = { state: 'running', done: 3, total: 9, imported: 3, failed: 0, projects: [] }
    const t = setup((method) => {
      if (method === 'chatImport.start') return (job = started)
      return { sources: [], chats: [], folders: [], ...(job ? { job } : {}) }
    })
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    t.imports.handle({ type: 'imports.start', chats: ['codex:x'] })
    await settle()
    t.imports.handle({ type: 'imports.scan' })
    await settle()
    expect(t.last().job).toMatchObject({ state: 'running' })
    job = undefined
    t.imports.handle({ type: 'imports.scan' })
    await settle()
    expect(t.last().job).toMatchObject({ state: 'finished', stopped: true, imported: 3 })
    expect(t.last().failed).toBe('The import was interrupted.')
    t.imports.handle({ type: 'imports.start', chats: ['codex:x'] })
    await settle()
    expect(t.methods().filter((method) => method === 'chatImport.start')).toHaveLength(2)
    expect(t.last().job).toMatchObject({ state: 'running' })
    expect(t.last().failed).toBeUndefined()
  })

  it('leaves an import alone that started while the list was being read', async () => {
    let answer: (() => void) | undefined
    const none = { sources: [], chats: [], folders: [] }
    const t = setup((method) =>
      method === 'chatImport.start'
        ? { state: 'running', done: 0, total: 1, imported: 0, failed: 0, projects: [] }
        : new Promise((resolve) => (answer = () => resolve(none))),
    )
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    t.imports.handle({ type: 'imports.start', chats: ['codex:x'] })
    await settle()
    answer?.()
    await settle()
    expect(t.last().job).toMatchObject({ state: 'running' })
    expect(t.last().failed).toBeUndefined()
  })

  it('forgets the last import’s result as the next one is asked for', async () => {
    let answers = 0
    const t = setup((method) => {
      if (method === 'chatImport.scan') return { sources: [], chats: [], folders: [] }
      if (answers++) throw new Error('None of the chosen chats can be imported.')
      return { state: 'finished', done: 1, total: 1, imported: 1, failed: 0, projects: [] }
    })
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    t.imports.handle({ type: 'imports.start', chats: ['codex:x'] })
    await settle()
    expect(t.last().job).toMatchObject({ state: 'finished' })
    t.imports.handle({ type: 'imports.start', chats: ['codex:x'] })
    await settle()
    expect(t.last().job).toBeUndefined()
    expect(t.last().failed).toBe('None of the chosen chats can be imported.')
  })

  it('says why an import did not start', async () => {
    const t = setup((method) => {
      if (method === 'chatImport.scan') return { sources: [], chats: [], folders: [] }
      throw new Error('An import is already running.')
    })
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    t.imports.handle({ type: 'imports.start', chats: ['codex:x'] })
    await settle()
    expect(t.last().failed).toBe('An import is already running.')
  })

  it('asks the server to stop only while an import runs', async () => {
    const t = setup((method) =>
      method === 'chatImport.start'
        ? { state: 'running', done: 0, total: 2, imported: 0, failed: 0, projects: [] }
        : method === 'chatImport.stop'
          ? null
          : { sources: [], chats: [chat('a', '/w'), chat('b', '/w')], folders: [folder('/w')] },
    )
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    t.imports.handle({ type: 'imports.stop' })
    t.imports.handle({ type: 'imports.start', chats: ['claude-code:a', 'claude-code:b'] })
    await settle()
    t.imports.handle({ type: 'imports.stop' })
    await settle()
    expect(t.methods()).toEqual(['chatImport.scan', 'chatImport.start', 'chatImport.stop'])
  })

  it('sends one start for a double click, before the server has answered the first', async () => {
    let answer: (() => void) | undefined
    const t = setup((method) => {
      if (method === 'chatImport.scan') return { sources: [], chats: [], folders: [] }
      return new Promise((resolve) => {
        answer = () =>
          resolve({ state: 'running', done: 0, total: 1, imported: 0, failed: 0, projects: [] })
      })
    })
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    t.imports.handle({ type: 'imports.start', chats: ['codex:x'] })
    t.imports.handle({ type: 'imports.start', chats: ['codex:x'] })
    await settle()
    answer?.()
    await settle()
    t.imports.handle({ type: 'imports.start', chats: ['codex:x'] })
    await settle()
    expect(t.methods().filter((method) => method === 'chatImport.start')).toHaveLength(1)
    expect(t.last().failed).toBeUndefined()
    expect(t.last().job).toMatchObject({ state: 'running' })
  })

  it('drops "already running" once the import under way has ended', async () => {
    const t = setup((method) => {
      if (method === 'chatImport.scan') return { sources: [], chats: [], folders: [] }
      throw new Error('An import is already running.')
    })
    t.imports.handle({ type: 'imports.watch' })
    await settle()
    t.imports.handle({ type: 'imports.start', chats: ['codex:x'] })
    await settle()
    expect(t.last().failed).toBe('An import is already running.')
    const job = { done: 0, total: 1, imported: 0, failed: 0, projects: [] }
    t.transport.emit('chatImport.progress', { state: 'running', ...job })
    await settle()
    expect(t.last().failed).toBe('An import is already running.')
    t.transport.emit('chatImport.progress', { ...job, state: 'finished', done: 1, imported: 1 })
    await settle()
    expect(t.last().failed).toBeUndefined()
  })
})
