import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { readCodexSubagentTranscript } from './subagent-transcript.js'

vi.mock('node:fs/promises', { spy: true })

it('shares and revalidates misses in the dated trees and state index', async () => {
  const child = '01a14938-3aa8-7d40-b113-7f848c86d071'
  const root = await mkdtemp(path.join(os.tmpdir(), 'codex-rollout-miss-'))
  const database = new DatabaseSync(path.join(root, 'state_5.sqlite'))
  const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
  try {
    database.exec('PRAGMA journal_mode=WAL; CREATE TABLE threads (id TEXT, rollout_path TEXT)')
    const folder = path.join(root, 'sessions', '2026', '10', '17')
    await mkdir(folder, { recursive: true })
    const body = [
      { type: 'session_meta', payload: { id: child } },
      { type: 'event_msg', payload: { type: 'agent_message', message: 'found' } },
    ]
      .map((row) => JSON.stringify(row))
      .join('\n')
    const byIndex = path.join(folder, 'different-name.jsonl')
    await writeFile(byIndex, body)
    const read = async () => (await readCodexSubagentTranscript(root, child)).items
    const reads = vi.mocked(readdir)
    reads.mockClear()
    const walks = () =>
      reads.mock.calls.filter(([dir]) => dir === path.join(root, 'sessions')).length
    await Promise.all([read(), read(), read()])
    for (let i = 0; i < 9; i++) expect(await read()).toEqual([])
    expect(walks()).toBe(1)
    expect(
      prepare.mock.calls.filter(([sql]) => sql.startsWith('SELECT rollout_path')),
    ).toHaveLength(1)
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 60_000)
    try {
      expect(await read()).toEqual([])
      expect(walks()).toBe(2)
    } finally {
      clock.mockRestore()
    }
    database.prepare('INSERT INTO threads VALUES (?, ?)').run(child, byIndex)
    expect((await read()).at(-1)?.text).toBe('found')
    await rm(byIndex)
    database.exec('DELETE FROM threads')
    expect(await read()).toEqual([])
    await writeFile(path.join(folder, 'rollout-' + child + '.jsonl'), body)
    expect((await read()).at(-1)?.text).toBe('found')
  } finally {
    prepare.mockRestore()
    database.close()
    await rm(root, { recursive: true, force: true })
  }
})
