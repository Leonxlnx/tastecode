import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './adapter.js'
import { FakeCodexRpc } from './fake-rpc.test-support.js'
import { copyCodexThread } from './session-copy.js'

const peers = vi.hoisted(() => ({
  queued: [] as FakeCodexRpc[],
  failures: [] as Array<(error: Error) => void>,
}))
vi.mock('@harness/proc', async (original) => ({
  ...(await original<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor(_child: unknown, _name: string, options: { onFailure: (error: Error) => void }) {
      const rpc = peers.queued.shift()
      if (!rpc) throw new Error('unexpected Codex process')
      peers.failures.push(options.onFailure)
      return rpc
    }
  },
}))

/** Errors a copy step answers with, by the file it writes: a full disk, a file in use. */
const disk = vi.hoisted(() => ({ full: undefined as string | undefined }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const copyFile: typeof real.copyFile = async (source, target, mode) => {
    if (!disk.full || !String(target).includes(disk.full))
      return real.copyFile(source, target, mode)
    await real.writeFile(target, 'half of it')
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
  }
  return { ...real, copyFile, default: { ...real, copyFile } }
})

const homes: string[] = []
const adapters: CodexAdapter[] = []
const home = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'harness-codex-whole-'))
  homes.push(root)
  return root
}

afterEach(async () => {
  disk.full = undefined
  peers.queued = []
  peers.failures = []
  for (const adapter of adapters.splice(0)) await adapter.dispose()
  for (const root of homes.splice(0)) rmSync(root, { recursive: true, force: true })
})

const GRANDPARENT = '01a15b8f-02d0-7013-abe3-32abbee86ce1'
const PARENT = '01a15c10-7a11-7c22-9d33-4e55f6607182'
const CHILD = '01a16005-e294-7f41-8e12-6a923f1a6c1f'
const SIBLING = '01a16111-0b1c-7d2e-8f30-415263748596'

const record = (type: string, payload: object) => `${JSON.stringify({ type, payload })}\n`
const turn = (id: string) =>
  record('event_msg', { type: 'task_started', turn_id: id }) +
  record('event_msg', { type: 'agent_message', message: `The answer of ${id}` }) +
  // As Codex 0.166 writes it (fixtures/review-rollout-codex-0.166.jsonl).
  record('event_msg', { type: 'task_complete', root_turn_id: id, turn_id: id })

type Saved = { file: string; text: string; bytes: number }

/** A rollout with these turns; a fork names what it goes on from, and how far that counts. */
function save(
  root: string,
  name: string,
  turns: string[],
  base?: { id: string; bytes?: number },
): Saved {
  const folder = path.join(root, 'sessions', '2026', '12', '20')
  mkdirSync(folder, { recursive: true })
  const file = path.join(folder, `rollout-2026-12-20T10-00-00-${name}.jsonl`)
  const text =
    record('session_meta', {
      id: name,
      ...(base
        ? {
            forked_from_id: base.id,
            history_base: { thread_id: base.id, end_byte_offset: base.bytes },
          }
        : {}),
    }) + turns.map(turn).join('')
  writeFileSync(file, text)
  return { file, text, bytes: Buffer.byteLength(text) }
}

const inHome = (saved: Saved, from: string, to: string) =>
  path.join(to, path.relative(from, saved.file))
const files = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()

describe('waiting for the end of a Codex turn', () => {
  it('copies once the rollout holds the end, written in pieces', async () => {
    const [from, to] = [home(), home()]
    const saved = save(from, CHILD, ['t1'])
    const [started, answer, end] = turn('t2').split(/(?<=\n)/) as [string, string, string]
    // The turn is named before it is over, and quoted by an answer.
    appendFileSync(saved.file, started + answer + record('response_item', { text: end }))
    let done = false
    const copying = copyCodexThread(CHILD, from, to, { through: 't2' }).then((copy) => {
      done = true
      return copy
    })
    await new Promise((resolve) => setTimeout(resolve, 120))
    appendFileSync(saved.file, end.slice(0, -1))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(done).toBe(false)
    expect(files(to)).toEqual([])
    appendFileSync(saved.file, '\n')

    await copying
    expect(readFileSync(inHome(saved, from, to), 'utf8')).toBe(readFileSync(saved.file, 'utf8'))
  })

  it('rejects and writes nothing when the end never comes, also in the same home', async () => {
    const [from, to] = [home(), home()]
    const saved = save(from, CHILD, ['t1'])
    appendFileSync(saved.file, record('event_msg', { type: 'task_started', turn_id: 't2' }))
    for (const target of [to, from])
      await expect(
        copyCodexThread(CHILD, from, target, { through: 't2', waitMs: 60 }),
      ).rejects.toThrow('Codex has not saved the end of the conversation.')
    expect(files(to)).toEqual([])
    expect(files(from)).toHaveLength(1)
  })

  it('waits for a rollout that is not there yet', async () => {
    const [from, to] = [home(), home()]
    const copying = copyCodexThread(CHILD, from, to, { through: 't1' })
    await new Promise((resolve) => setTimeout(resolve, 80))
    save(from, CHILD, ['t1'])
    expect((await copying)?.lineage).toEqual([CHILD])
  })
})

describe('a rollout that is being written or was cut', () => {
  it('leaves out a last record that is not whole', async () => {
    const [from, to] = [home(), home()]
    const saved = save(from, CHILD, ['t1'])
    appendFileSync(saved.file, '{"type":"event_msg","payload":{"type":"agent_mess')
    await copyCodexThread(CHILD, from, to, { through: 't1' })
    expect(readFileSync(inHome(saved, from, to), 'utf8')).toBe(saved.text)
    // The one it was copied from is not touched.
    expect(readFileSync(saved.file, 'utf8')).not.toBe(saved.text)
  })

  it('ends a whole last record, so the next one starts on a line of its own', async () => {
    const [from, to] = [home(), home()]
    const saved = save(from, CHILD, ['t1'])
    writeFileSync(saved.file, saved.text.slice(0, -1))
    await copyCodexThread(CHILD, from, to)
    expect(readFileSync(inHome(saved, from, to), 'utf8')).toBe(saved.text)
    // Carried once more, it is the same.
    await expect(copyCodexThread(CHILD, from, to)).resolves.toBeDefined()
  })

  it('leaves no part of a copy, and none of what came before it, when the disk is full', async () => {
    const [from, to] = [home(), home()]
    const parent = save(from, PARENT, ['p1'])
    save(from, CHILD, ['t1'], { id: PARENT, bytes: parent.bytes })
    disk.full = CHILD
    await expect(copyCodexThread(CHILD, from, to)).rejects.toThrow('ENOSPC')
    expect(files(to)).toEqual([])
  })
})

describe('what a Codex thread descends from', () => {
  it('refuses more generations than it follows instead of leaving the first ones out', async () => {
    const [from, to] = [home(), home()]
    const id = (index: number) => `01a16005-e294-7f41-8e12-${String(index).padStart(12, '0')}`
    for (let index = 0; index < 33; index++)
      save(from, id(index), ['t'], index === 0 ? undefined : { id: id(index - 1) })
    expect((await copyCodexThread(id(31), from, to))?.lineage).toHaveLength(32)
    const before = files(to)
    await expect(copyCodexThread(id(32), from, to)).rejects.toThrow('too many times')
    expect(files(to)).toEqual(before)
  })

  it('refuses a thread whose beginning cannot be read', async () => {
    const [from, to] = [home(), home()]
    const saved = save(from, CHILD, [], { id: PARENT })
    writeFileSync(saved.file, saved.text.slice(0, 40) + '\n' + turn('t1').repeat(2))
    await expect(copyCodexThread(CHILD, from, to)).rejects.toThrow('cannot be read')
    expect(files(to)).toEqual([])
  })

  it('refuses a thread with an edited prompt, which goes on in a file of its own', async () => {
    const [from, to] = [home(), home()]
    const saved = save(from, CHILD, ['t1', 't2'])
    save(from, `${CHILD}_${SIBLING}`, ['t3'], { id: CHILD, bytes: 200 })
    await expect(copyCodexThread(CHILD, from, to, { through: 't3' })).rejects.toThrow(
      'in several files',
    )
    // A fork of such a thread, from what the edited file holds.
    save(from, PARENT, ['t4'], { id: SIBLING, bytes: 100 })
    await expect(copyCodexThread(PARENT, from, to)).rejects.toThrow('in several files')
    expect(files(to)).toEqual([])
    // Codex finds them all where it saved them.
    expect((await copyCodexThread(CHILD, from, from))?.lineage).toContain(CHILD)
    expect(readFileSync(saved.file, 'utf8')).toBe(saved.text)
  })

  it('brings a thread only the history names, before the ones that read it', async () => {
    const [from, to] = [home(), home()]
    const first = save(from, GRANDPARENT, ['g1'])
    const parent = save(from, PARENT, ['p1'], { id: GRANDPARENT, bytes: first.bytes })
    const child = save(from, CHILD, ['t1'], { id: GRANDPARENT, bytes: first.bytes })
    writeFileSync(
      child.file,
      child.text.replace(`"forked_from_id":"${GRANDPARENT}"`, `"forked_from_id":"${PARENT}"`),
    )
    expect((await copyCodexThread(CHILD, from, to))?.lineage).toEqual([CHILD, PARENT, GRANDPARENT])
    expect(readFileSync(inHome(parent, from, to), 'utf8')).toBe(parent.text)
  })

  it('refuses a fork of turns that the rollout it names has lost', async () => {
    const [from, to] = [home(), home()]
    const parent = save(from, PARENT, ['p1'])
    save(from, CHILD, ['t1'], { id: PARENT, bytes: parent.bytes + 1 })
    await expect(copyCodexThread(CHILD, from, to)).rejects.toThrow('lacks turns')
    expect(files(to)).toEqual([])
  })
})

describe('rollouts the other home already holds', () => {
  it('replaces the beginning of the thread itself, and keeps the same one', async () => {
    const [from, to] = [home(), home()]
    const saved = save(from, CHILD, ['t1', 't2'])
    const held = save(to, CHILD, ['t1'])
    for (let time = 0; time < 2; time++) {
      const copy = await copyCodexThread(CHILD, from, to)
      expect(readFileSync(held.file, 'utf8')).toBe(saved.text)
      // It only gained turns, so a failed fork leaves it.
      await copy!.remove()
      expect(readFileSync(held.file, 'utf8')).toBe(saved.text)
    }
  })

  it.each([
    ['went on there', ['t1', 't2', 't3']],
    ['went another way there', ['t1', 'other']],
  ])('refuses a thread that %s', async (_case, turns) => {
    const [from, to] = [home(), home()]
    save(from, CHILD, ['t1', 't2'])
    const held = save(to, CHILD, turns)
    await expect(copyCodexThread(CHILD, from, to)).rejects.toThrow('another version')
    expect(readFileSync(held.file, 'utf8')).toBe(held.text)
    expect(files(to)).toHaveLength(1)
  })

  it('refuses a thread saved there in another file as well', async () => {
    const [from, to] = [home(), home()]
    save(from, CHILD, ['t1'])
    const other = save(to, `${CHILD}_${SIBLING}`, ['t2'], { id: CHILD })
    await expect(copyCodexThread(CHILD, from, to)).rejects.toThrow('another version')
    expect(files(to)).toEqual([path.basename(other.file)])
  })

  it('keeps an ancestor that differs only after the part the fork reads', async () => {
    const [from, to] = [home(), home()]
    const read = save(from, PARENT, ['p1'])
    save(from, PARENT, ['p1', 'later here'])
    save(from, CHILD, ['t1'], { id: PARENT, bytes: read.bytes })
    const held = save(to, PARENT, ['p1', 'there'])
    expect((await copyCodexThread(CHILD, from, to))?.lineage).toEqual([CHILD, PARENT])
    expect(readFileSync(held.file, 'utf8')).toBe(held.text)
  })

  it('refuses when an ancestor differs in the part the fork reads', async () => {
    const [from, to] = [home(), home()]
    const parent = save(from, PARENT, ['p1', 'p2'])
    save(from, CHILD, ['t1'], { id: PARENT, bytes: parent.bytes })
    const held = save(to, PARENT, ['p1', 'there, and longer than the other'])
    await expect(copyCodexThread(CHILD, from, to)).rejects.toThrow('another version')
    expect(readFileSync(held.file, 'utf8')).toBe(held.text)
    expect(files(to)).toHaveLength(1)
  })

  it('takes back what one move added, but not what another one still uses', async () => {
    const [from, to] = [home(), home()]
    const parent = save(from, PARENT, ['p1'])
    save(from, CHILD, ['t1'], { id: PARENT, bytes: parent.bytes })
    save(from, SIBLING, ['s1'], { id: PARENT, bytes: parent.bytes })
    const [child, sibling] = await Promise.all([
      copyCodexThread(CHILD, from, to),
      copyCodexThread(SIBLING, from, to),
    ])
    expect(files(to)).toEqual(files(from))
    await child!.remove()
    expect(files(to).map((name) => name.slice(-42, -6))).toEqual([PARENT, SIBLING].sort())
    await sibling!.remove()
    expect(files(to)).toEqual([])
  })
})

describe('a chat that moves to another Codex account', () => {
  async function chat(answers: Record<string, unknown> = {}, options: object = {}) {
    const rpc = new FakeCodexRpc((method, params) => {
      const answer = answers[method]
      if (answer instanceof Error) throw answer
      if (answer !== undefined) return answer as never
      if (method === 'thread/start') return { thread: { id: CHILD }, model: 'm' }
      if (method === 'thread/resume')
        return {
          thread: { id: (params as { threadId: string }).threadId, createdAt: 1 },
          model: 'm',
        }
      if (method === 'thread/fork') return { thread: { id: 'forked' }, model: 'm' }
      if (method === 'turn/start') return { turn: { id: 't1' } }
      return {}
    })
    peers.queued.push(rpc)
    const adapter = new CodexAdapter({ accountHome: home(), ...options })
    adapters.push(adapter)
    await adapter.start()
    return { adapter, rpc }
  }
  const started = (threadId: string, id: string) => ['turn/started', { threadId, turn: { id } }]
  const completed = (threadId: string, id: string) => [
    'turn/completed',
    { threadId, turn: { id, status: 'completed' } },
  ]

  it('names the newest turn of its own thread, also after the process is gone', async () => {
    const { adapter, rpc } = await chat()
    const emit = ([method, params]: unknown[]) =>
      rpc.emitNotification(method as string, params as never)
    await adapter.startThread('/repo')
    expect(adapter.savedThrough()).toBeUndefined()
    await adapter.sendTurn(CHILD, 'Work')
    expect(adapter.savedThrough()).toBe('t1')
    emit(started(CHILD, 't1'))
    emit(completed(CHILD, 't1'))
    // A helper's thread reports over the same connection.
    emit(started(SIBLING, 'helper'))
    emit(completed(SIBLING, 'helper'))
    expect(adapter.savedThrough()).toBe('t1')
    emit(started(CHILD, 't2'))
    // The end of a turn that comes after the next one started.
    emit(completed(CHILD, 't1'))
    expect(adapter.savedThrough()).toBe('t2')

    peers.failures[0]!(new Error('Codex exited'))
    expect(adapter.savedThrough()).toBe('t2')
    await adapter.dispose()
    expect(adapter.savedThrough()).toBe('t2')
  })

  it('names nothing of an earlier conversation once another one is open', async () => {
    const { adapter } = await chat()
    await adapter.startThread('/repo')
    await adapter.sendTurn(CHILD, 'Work')
    await adapter.resumeThread(PARENT, '/repo')
    expect(adapter.savedThrough()).toBeUndefined()
  })

  it('asks Codex for nothing while the end of the conversation is not saved', async () => {
    const [from, accountHome] = [home(), home()]
    save(from, CHILD, ['t1'])
    const { adapter, rpc } = await chat({}, { accountHome, saveWaitMs: 60 })
    await expect(
      adapter.forkThread('/repo', { threadId: CHILD, accountHome: from, through: 't2' }),
    ).rejects.toThrow('Codex has not saved the end of the conversation.')
    expect(rpc.calls.filter((call) => call.method.startsWith('thread/'))).toEqual([])
    expect(files(accountHome)).toEqual([])
  })

  it.each(['thread/resume', 'thread/fork'])(
    'leaves nothing behind when Codex refuses %s',
    async (method) => {
      const [from, accountHome] = [home(), home()]
      const parent = save(from, PARENT, ['p1'])
      save(from, CHILD, ['t1'], { id: PARENT, bytes: parent.bytes })
      const own = save(accountHome, SIBLING, ['s1'])
      const { adapter } = await chat({ [method]: new Error('no rollout found') }, { accountHome })
      await expect(
        adapter.forkThread('/repo', { threadId: CHILD, accountHome: from, through: 't1' }),
      ).rejects.toThrow('no rollout found')
      expect(files(accountHome)).toEqual([path.basename(own.file)])
      expect(files(from)).toHaveLength(2)
    },
  )
})
