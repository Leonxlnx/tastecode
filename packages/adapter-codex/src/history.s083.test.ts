import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCodexHistorySource } from './history.js'

const roots: string[] = []
const at = '2026-11-01T10:00:00.000Z'

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const event = (payload: Record<string, unknown>) => ({
  type: 'event_msg',
  timestamp: at,
  payload,
})

const turnOf = (id: string, prompt: string) => [
  event({ type: 'task_started', turn_id: id }),
  event({ type: 'user_message', message: prompt }),
  event({ type: 'agent_message', message: `${prompt}: done` }),
  event({ type: 'task_complete', turn_id: id }),
]

async function saveRollout(
  root: string,
  folder: 'sessions' | 'archived_sessions',
  stamp: string,
  filenameSuffix: string,
  meta: Record<string, unknown>,
  records: unknown[],
) {
  const dir = path.join(root, folder, '2026', '11', '01')
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, `rollout-${stamp}-${filenameSuffix}.jsonl`)
  const lines = [
    { type: 'session_meta', timestamp: at, payload: { cwd: '/project', timestamp: at, ...meta } },
    ...records,
  ].map((line, ordinal) => JSON.stringify({ ordinal, ...line }))
  await writeFile(file, `${lines.join('\n')}\n`)
  const end = (count: number) => ({
    end_ordinal_exclusive: count,
    end_byte_offset: Buffer.byteLength(`${lines.slice(0, count).join('\n')}\n`),
  })
  return { file, end }
}

async function readUserPrompts(root: string, threadId: string): Promise<string[]> {
  const source = createCodexHistorySource({ codexHome: root })
  const session = (await source.list()).find((one) => one.id === threadId)
  expect(session).toBeDefined()
  const events = await source.read(session!)
  return events.flatMap((ev) =>
    ev.type === 'item.completed' && ev.item.role === 'user' ? [ev.item.text ?? ''] : [],
  )
}

describe('S083: Codex edited and forked rollout lineage with <threadId>_<rolloutId> names', () => {
  const THREAD = '01a1a489-6770-7312-b2bc-dd7f815b0180'
  const EDIT1 = '01a1a48a-599f-7510-a828-7657da72f6a9'
  const EDIT2 = '01a1a48b-10de-77a0-a232-646b9eae9da4'
  const FORK = '01a1a48c-22ee-78b1-b343-757c0fbf0eb5'

  it('preserves all earlier turns across a double-edited chat named <threadId>_<rolloutId>', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'codex-history-s083-'))
    roots.push(root)

    // Initial rollout: One, Two, Three (old)
    const base = await saveRollout(
      root,
      'sessions',
      '2026-11-01T10-00-00',
      THREAD,
      { id: THREAD },
      [...turnOf('t1', 'One'), ...turnOf('t2', 'Two'), ...turnOf('t3-old', 'Three original')],
    )
    // First edit: cuts off after Turn 2 (1 header + 8 records = 9), replaces Turn 3, adds Turn 4
    const edit1 = await saveRollout(
      root,
      'sessions',
      '2026-11-01T10-01-00',
      `${THREAD}_${EDIT1}`,
      { id: THREAD, history_base: { thread_id: THREAD, ...base.end(9) } },
      [...turnOf('t3-v1', 'Three edited once'), ...turnOf('t4-old', 'Four original')],
    )
    // Second edit: bases on EDIT1 (1 header + 4 records = 5), replaces Turn 4
    await saveRollout(
      root,
      'sessions',
      '2026-11-01T10-02-00',
      `${THREAD}_${EDIT2}`,
      { id: THREAD, history_base: { thread_id: EDIT1, ...edit1.end(5) } },
      turnOf('t4-v2', 'Four edited twice'),
    )

    expect(await readUserPrompts(root, THREAD)).toEqual([
      'One',
      'Two',
      'Three edited once',
      'Four edited twice',
    ])
  })

  it('preserves earlier turns when forking from an edited <threadId>_<rolloutId> rollout', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'codex-history-s083-'))
    roots.push(root)

    const base = await saveRollout(
      root,
      'sessions',
      '2026-11-01T10-00-00',
      THREAD,
      { id: THREAD },
      [...turnOf('t1', 'One'), ...turnOf('t2-old', 'Two original')],
    )
    const edit1 = await saveRollout(
      root,
      'sessions',
      '2026-11-01T10-01-00',
      `${THREAD}_${EDIT1}`,
      { id: THREAD, history_base: { thread_id: THREAD, ...base.end(5) } },
      [...turnOf('t2-v1', 'Two edited'), ...turnOf('t3-main', 'Three on main')],
    )
    // Fork branches from EDIT1 after Turn 2 (1 header + 4 records = 5)
    await saveRollout(
      root,
      'sessions',
      '2026-11-01T10-02-00',
      FORK,
      { id: FORK, forked_from_id: THREAD, history_base: { thread_id: EDIT1, ...edit1.end(5) } },
      turnOf('t3-fork', 'In the fork'),
    )

    expect(await readUserPrompts(root, FORK)).toEqual(['One', 'Two edited', 'In the fork'])
    expect(await readUserPrompts(root, THREAD)).toEqual(['One', 'Two edited', 'Three on main'])
  })

  it('does not resurrect an older branch when an explicit history_base rollout is missing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'codex-history-s083-'))
    roots.push(root)

    // Initial rollout exists with edited-away turn, while intermediate EDIT1 is gone.
    await saveRollout(root, 'sessions', '2026-11-01T10-00-00', THREAD, { id: THREAD }, [
      ...turnOf('t1', 'Old branch turn'),
    ])
    await saveRollout(
      root,
      'sessions',
      '2026-11-01T10-02-00',
      `${THREAD}_${EDIT2}`,
      {
        id: THREAD,
        history_base: { thread_id: EDIT1, end_ordinal_exclusive: 5, end_byte_offset: 500 },
      },
      turnOf('t2', 'After missing base'),
    )

    expect(await readUserPrompts(root, THREAD)).toEqual(['After missing base'])
  })

  it('prefers the newer copy when an edited base rollout exists in both sessions and archived_sessions', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'codex-history-s083-'))
    roots.push(root)

    const stale = await saveRollout(
      root,
      'archived_sessions',
      '2026-11-01T10-01-00',
      `${THREAD}_${EDIT1}`,
      { id: THREAD },
      turnOf('t1', 'Stale archived'),
    )
    const fresh = await saveRollout(
      root,
      'sessions',
      '2026-11-01T10-01-00',
      `${THREAD}_${EDIT1}`,
      { id: THREAD },
      turnOf('t1', 'Fresh active'),
    )
    await utimes(stale.file, 1_700_000_000, 1_700_000_000)
    await utimes(fresh.file, 1_700_000_100, 1_700_000_100)

    await saveRollout(
      root,
      'sessions',
      '2026-11-01T10-02-00',
      FORK,
      { id: FORK, history_base: { thread_id: EDIT1, ...fresh.end(5) } },
      turnOf('t2', 'Forked'),
    )

    expect(await readUserPrompts(root, FORK)).toEqual(['Fresh active', 'Forked'])
  })
})
