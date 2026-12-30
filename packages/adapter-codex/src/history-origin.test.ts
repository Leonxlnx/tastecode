import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import type { SavedSession } from './history-values.js'
import { createCodexHistorySource } from './history.js'

const at = '2026-12-01T10:00:00.000Z'
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

/** `row`: whether the index has a row for this file, or one with the path of a home since moved. */
type Rollout = {
  id: string
  source?: unknown
  name?: string
  packed?: boolean
  row?: 'none' | 'moved'
}

/** A Codex home with one rollout for each entry, with a state index over them or without. */
async function home(rollouts: Rollout[], indexed: false | 'sources' | 'no sources' = false) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'codex-origin-'))
  roots.push(root)
  const folder = path.join(root, 'sessions', '2026', '12', '01')
  await mkdir(folder, { recursive: true })
  const files: string[] = []
  for (const { id, source, name = `rollout-2026-12-01T10-00-00-${id}`, packed } of rollouts) {
    const file = path.join(folder, `${name}.jsonl`)
    files.push(file)
    const meta = { id, cwd: '/project', timestamp: at, ...(source === undefined ? {} : { source }) }
    const text = `${JSON.stringify({ timestamp: at, type: 'session_meta', payload: meta })}\n`
    if (packed) await writeFile(`${file}.zst`, zstdCompressSync(text))
    else await writeFile(file, text)
  }
  if (indexed) {
    const db = new DatabaseSync(path.join(root, 'state_5.sqlite'))
    const column = indexed === 'sources' ? 'source TEXT, ' : ''
    db.exec(
      `CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, ${column}created_at INTEGER, updated_at INTEGER)`,
    )
    rollouts.forEach(({ id, source, row }, index) => {
      if (row === 'none') return
      // Codex writes a plain source as it is, and one with more to it as JSON.
      const label = typeof source === 'string' ? source : source ? JSON.stringify(source) : null
      const file = row ? files[index]!.replace(root, `${root}-before`) : files[index]!
      const values = [id, file, '/project', id, ...(column ? [label] : []), 1, 2]
      db.prepare(`INSERT INTO threads VALUES (${values.map(() => '?').join(', ')})`).run(...values)
    })
    db.close()
  }
  const source = createCodexHistorySource({ codexHome: root })
  return {
    files,
    list: async () =>
      new Map(((await source.list()) as SavedSession[]).map((session) => [session.id, session])),
  }
}

/** How a real Codex names the origin of a thread that TasteCode started through its app server. */
async function capturedThread(fixture: string) {
  const text = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url), 'utf8')
  const frames = text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { method?: string; params?: { thread?: unknown } })
  return frames.find(({ method }) => method === 'thread/started')!.params!.thread as {
    originator: string
    source: unknown
  }
}

describe('whose a Codex session is', () => {
  it.each([false, 'sources', 'no sources'] as const)(
    'says which ones a program ran (index: %s)',
    async (indexed) => {
      const { list } = await home(
        [
          { id: 'run', source: 'exec' },
          { id: 'packed-run', source: 'exec', packed: true },
          { id: 'terminal', source: 'cli' },
          { id: 'app', source: 'vscode' },
          { id: 'server', source: 'mcp' },
          { id: 'other-app', source: { custom: 'exec' } },
          { id: 'unknown', source: 'unknown' },
          { id: 'newer', source: 'something-new' },
          { id: 'old' },
          { id: 'helper', source: { subagent: 'review' } },
        ],
        indexed,
      )
      const sessions = await list()
      expect(sessions.size).toBe(10)
      const those = (field: 'internal' | 'startedByProgram') =>
        [...sessions.values()].flatMap((one) => (one[field] ? [one.id] : [])).sort()
      expect(those('startedByProgram')).toEqual(['packed-run', 'run'])
      expect(those('internal')).toEqual(['helper'])
      // The same from what the source remembers.
      expect(await list()).toEqual(sessions)
    },
  )

  it.each(['subagent-codex-0.163.jsonl', 'review-codex-0.166.jsonl'])(
    'never says so of one that TasteCode started (%s)',
    async (fixture) => {
      const { originator, source } = await capturedThread(fixture)
      expect(originator).toBe('tastecode')
      for (const indexed of [false, 'sources'] as const) {
        const { list } = await home([{ id: 'own', source }], indexed)
        const own = (await list()).get('own')!
        expect(own.startedByProgram).toBeUndefined()
        expect(own.internal).toBeUndefined()
      }
    },
  )

  it('counts one with a rollout of a person as that of a person', async () => {
    const { list } = await home([
      { id: 'run', source: 'exec' },
      { id: 'run', source: 'exec', name: 'rollout-2026-12-01T11-00-00-run_later' },
      { id: 'taken-up', source: 'cli' },
      { id: 'taken-up', source: 'exec', name: 'rollout-2026-12-01T11-00-00-taken-up_later' },
    ])
    const sessions = await list()
    expect(sessions.get('run')?.startedByProgram).toBe(true)
    expect(sessions.get('taken-up')?.startedByProgram).toBeUndefined()
  })

  it.each([undefined, 'moved'] as const)(
    'asks each rollout itself when the index has one row for them all (row: %s)',
    async (row) => {
      const later = (id: string) => `rollout-2026-12-01T11-00-00-${id}_later`
      const { list } = await home(
        [
          { id: 'taken-up', source: 'cli', row: 'none' },
          { id: 'taken-up', source: 'exec', name: later('taken-up'), row },
          { id: 'run', source: 'exec', row: 'none' },
          { id: 'run', source: 'exec', name: later('run'), row },
          { id: 'helper', source: { subagent: 'review' }, row: 'none' },
          { id: 'helper', source: { subagent: 'review' }, name: later('helper'), row },
        ],
        'sources',
      )
      const sessions = await list()
      expect(sessions.get('taken-up')?.startedByProgram).toBeUndefined()
      expect(sessions.get('taken-up')?.internal).toBeUndefined()
      expect(sessions.get('run')?.startedByProgram).toBe(true)
      expect(sessions.get('helper')?.internal).toBe(true)
    },
  )

  it('knows them in a Codex home that was moved', async () => {
    const { list } = await home(
      [
        { id: 'run', source: 'exec', row: 'moved' },
        { id: 'terminal', source: 'cli', row: 'moved' },
        { id: 'old', row: 'moved' },
        { id: 'helper', source: { subagent: 'review' }, row: 'moved' },
      ],
      'sources',
    )
    const sessions = await list()
    const those = (field: 'internal' | 'startedByProgram') =>
      [...sessions.values()].flatMap((one) => (one[field] ? [one.id] : []))
    expect(sessions.size).toBe(4)
    expect(those('startedByProgram')).toEqual(['run'])
    expect(those('internal')).toEqual(['helper'])
  })

  it('follows a source that Codex changes in its index', async () => {
    const { list, files } = await home([{ id: 'run', source: 'exec' }], 'sources')
    expect((await list()).get('run')?.startedByProgram).toBe(true)
    const db = new DatabaseSync(path.resolve(files[0]!, '../../../../../state_5.sqlite'))
    db.exec("UPDATE threads SET source = 'cli'")
    db.close()
    expect((await list()).get('run')?.startedByProgram).toBeUndefined()
  })
})
