import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JsonRpcValue } from '@harness/proc'
import { CodexAdapter } from './adapter.js'
import { FakeCodexRpc } from './fake-rpc.test-support.js'
import { copyCodexThread } from './session-copy.js'

const peers = vi.hoisted(() => ({ queued: [] as FakeCodexRpc[] }))
vi.mock('@harness/proc', async (original) => ({
  ...(await original<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor() {
      const rpc = peers.queued.shift()
      if (!rpc) throw new Error('unexpected Codex process')
      return rpc
    }
  },
}))

afterEach(() => {
  peers.queued = []
})

const PARENT = '01a15b8f-02d0-7013-abe3-32abbee86ce1'
const CHILD = '01a16005-e294-7f41-8e12-6a923f1a6c1f'

/** A rollout as Codex 0.163 saves it: metadata first, a fork naming the thread it came from. */
function saveRollout(home: string, day: string, threadId: string, forkedFrom?: string): string {
  const folder = path.join(home, 'sessions', ...day.split('/'))
  mkdirSync(folder, { recursive: true })
  const file = path.join(folder, `rollout-${day.replaceAll('/', '-')}T10-00-00-${threadId}.jsonl`)
  const meta = {
    type: 'session_meta',
    payload: {
      id: threadId,
      ...(forkedFrom ? { forked_from_id: forkedFrom, forked_from_ordinal_exclusive: 4 } : {}),
    },
  }
  writeFileSync(file, `${JSON.stringify(meta)}\n{"type":"event_msg","payload":{}}\n`)
  return file
}

/** The names of every file in a home. */
const rollouts = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()

const home = () => mkdtempSync(path.join(tmpdir(), 'harness-codex-home-'))

const carriedLineage = async (threadId: string, from: string, to: string) =>
  (await copyCodexThread(threadId, from, to))?.lineage

describe('carrying a Codex thread to another home', () => {
  it('copies the thread with the threads it was forked from, at the same places', async () => {
    const from = home()
    const to = home()
    const parent = saveRollout(from, '2026/10/20', PARENT)
    const child = saveRollout(from, '2026/10/21', CHILD, PARENT)

    expect(await carriedLineage(CHILD, from, to)).toEqual([CHILD, PARENT])
    for (const file of [parent, child]) {
      const copy = path.join(to, path.relative(from, file))
      expect(readFileSync(copy, 'utf8')).toBe(readFileSync(file, 'utf8'))
    }
  })

  it('carries nothing when the thread or one it descends from is missing', async () => {
    const from = home()
    const to = home()
    saveRollout(from, '2026/10/21', CHILD, PARENT)

    expect(await carriedLineage(PARENT, from, to)).toBeUndefined()
    expect(await carriedLineage(CHILD, from, to)).toBeUndefined()
  })

  it('finds the thread in place when it stays in the same home', async () => {
    const same = home()
    saveRollout(same, '2026/10/21', PARENT)

    expect(await carriedLineage(PARENT, same, same)).toEqual([PARENT])
  })

  it('keeps an ancestor the other home holds more of', async () => {
    // A chat continued from this home's PARENT ran on there after the copy it came back from.
    const from = home()
    const to = home()
    saveRollout(from, '2026/10/20', PARENT)
    const child = saveRollout(from, '2026/10/21', CHILD, PARENT)
    const original = saveRollout(to, '2026/10/20', PARENT)
    writeFileSync(original, '{"type":"event_msg","payload":{"turn":5}}\n', { flag: 'a' })
    const ranOn = readFileSync(original, 'utf8')

    expect(await carriedLineage(CHILD, from, to)).toEqual([CHILD, PARENT])
    expect(readFileSync(original, 'utf8')).toBe(ranOn)
    const copy = path.join(to, path.relative(from, child))
    expect(readFileSync(copy, 'utf8')).toBe(readFileSync(child, 'utf8'))
  })

  it('replaces an ancestor the other home holds less of', async () => {
    const from = home()
    const to = home()
    const parent = saveRollout(from, '2026/10/20', PARENT)
    writeFileSync(parent, '{"type":"event_msg","payload":{"turn":5}}\n', { flag: 'a' })
    saveRollout(from, '2026/10/21', CHILD, PARENT)
    const earlier = saveRollout(to, '2026/10/20', PARENT)

    expect(await carriedLineage(CHILD, from, to)).toEqual([CHILD, PARENT])
    expect(readFileSync(earlier, 'utf8')).toBe(readFileSync(parent, 'utf8'))
  })

  it('refuses when an ancestor went another way in the other home', async () => {
    // Neither rollout begins with the other: replacing the one there would lose its turns, and
    // the fork would read them as its own beginning if it stayed.
    const from = home()
    const to = home()
    const parent = saveRollout(from, '2026/10/20', PARENT)
    writeFileSync(parent, '{"type":"event_msg","payload":{"turn":"carried","long":true}}\n', {
      flag: 'a',
    })
    saveRollout(from, '2026/10/21', CHILD, PARENT)
    const other = saveRollout(to, '2026/10/20', PARENT)
    writeFileSync(other, '{"type":"event_msg","payload":{"turn":"kept"}}\n', { flag: 'a' })
    const ranOn = readFileSync(other, 'utf8')
    expect(ranOn.length).toBeLessThan(readFileSync(parent, 'utf8').length)

    await expect(copyCodexThread(CHILD, from, to)).rejects.toThrow('another version')
    expect(rollouts(to)).toEqual([path.basename(other)])
    expect(readFileSync(other, 'utf8')).toBe(ranOn)
  })
})

describe('Codex fork of a saved thread', () => {
  it('waits for a slow fork as long as Codex says something', async () => {
    const from = home()
    saveRollout(from, '2026/10/21', CHILD)
    const answer = Promise.withResolvers<JsonRpcValue>()
    const rpc = new FakeCodexRpc((method) => (method === 'thread/fork' ? answer.promise : {}))
    peers.queued.push(rpc)
    const adapter = new CodexAdapter({ accountHome: home() })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await adapter.start()
      const thread = adapter.forkThread('/repo', { threadId: CHILD, accountHome: from })
      while (!rpc.calls.some((call) => call.method === 'thread/fork'))
        await new Promise((resolve) => setImmediate(resolve))
      for (let waited = 0; waited < 3; waited += 1) {
        await vi.advanceTimersByTimeAsync(110_000)
        rpc.emitStderr('still starting MCP servers\n')
      }
      answer.resolve({ thread: { id: 'forked' }, model: 'gpt-6.1-sol' })
      await expect(thread).resolves.toMatchObject({ id: 'forked' })
    } finally {
      vi.useRealTimers()
      await adapter.dispose()
    }
  })

  it("opens the copied thread's ancestors before it forks it with the new chat's settings", async () => {
    const from = home()
    const accountHome = home()
    saveRollout(from, '2026/10/20', PARENT)
    saveRollout(from, '2026/10/21', CHILD, PARENT)
    const rpc = new FakeCodexRpc((method, params) => {
      if (method === 'thread/resume')
        return {
          thread: { id: (params as { threadId: string }).threadId, createdAt: 1 },
          model: 'm',
        }
      if (method === 'thread/fork') return { thread: { id: 'forked' }, model: 'gpt-6.1-sol' }
      return {}
    })
    peers.queued.push(rpc)
    const adapter = new CodexAdapter({ accountHome })
    try {
      await adapter.start()
      const thread = await adapter.forkThread(
        '/repo',
        { threadId: CHILD, accountHome: from },
        { model: 'gpt-6.1-sol', instructions: 'Be brief.', approval: 'full' },
      )

      expect(thread).toMatchObject({ id: 'forked', provider: 'codex', workspacePath: '/repo' })
      expect(
        existsSync(
          path.join(
            accountHome,
            'sessions/2026/10/20',
            `rollout-2026-10-20T10-00-00-${PARENT}.jsonl`,
          ),
        ),
      ).toBe(true)
      const calls = rpc.calls.filter((call) => call.method.startsWith('thread/'))
      expect(calls.map((call) => call.method)).toEqual([
        'thread/resume',
        'thread/unsubscribe',
        'thread/fork',
      ])
      expect(calls[0]?.params).toMatchObject({ threadId: PARENT, excludeTurns: true })
      // All turns of a long chat are more than one answer may hold.
      expect(calls.find(({ method }) => method === 'thread/fork')?.params).toMatchObject({
        excludeTurns: true,
      })
      expect(calls[2]?.params).toMatchObject({
        threadId: CHILD,
        cwd: '/repo',
        model: 'gpt-6.1-sol',
        developerInstructions: 'Be brief.',
      })
    } finally {
      await adapter.dispose()
    }
  })

  it('forks a thread of its own home without opening what it descends from', async () => {
    const same = home()
    saveRollout(same, '2026/10/20', PARENT)
    saveRollout(same, '2026/10/21', CHILD, PARENT)
    // Captured from Codex 0.163: another chat's process still holds the parent.
    const rpc = new FakeCodexRpc((method) => {
      if (method === 'thread/resume')
        throw new Error(`thread-store conflict: thread ${PARENT} already has an active writer`)
      if (method === 'thread/fork') return { thread: { id: 'forked' }, model: 'gpt-6-luna' }
      return {}
    })
    peers.queued.push(rpc)
    const adapter = new CodexAdapter({ accountHome: same })
    try {
      await adapter.start()
      await adapter.forkThread('/repo', { threadId: CHILD, accountHome: same })

      expect(
        rpc.calls.filter((call) => call.method.startsWith('thread/')).map((call) => call.method),
      ).toEqual(['thread/fork'])
    } finally {
      await adapter.dispose()
    }
  })

  it('forks a copied thread whose ancestor another chat holds open in this home', async () => {
    const from = home()
    const accountHome = home()
    saveRollout(from, '2026/10/20', PARENT)
    saveRollout(from, '2026/10/21', CHILD, PARENT)
    saveRollout(accountHome, '2026/10/20', PARENT)
    // Captured from Codex 0.163: another chat's process still holds the parent.
    const rpc = new FakeCodexRpc((method) => {
      if (method === 'thread/resume')
        throw new Error(`thread-store conflict: thread ${PARENT} already has an active writer`)
      if (method === 'thread/fork') return { thread: { id: 'forked' }, model: 'gpt-6-luna' }
      return {}
    })
    peers.queued.push(rpc)
    const adapter = new CodexAdapter({ accountHome })
    try {
      await adapter.start()
      await expect(
        adapter.forkThread('/repo', { threadId: CHILD, accountHome: from }),
      ).resolves.toMatchObject({ id: 'forked' })
      const calls = rpc.calls.filter((call) => call.method.startsWith('thread/'))
      expect(calls.map((call) => call.method)).toEqual(['thread/resume', 'thread/fork'])
    } finally {
      await adapter.dispose()
    }
  })

  it('refuses a thread the other home has no rollout of', async () => {
    peers.queued.push(new FakeCodexRpc())
    const adapter = new CodexAdapter({ accountHome: home() })
    try {
      await adapter.start()
      await expect(
        adapter.forkThread('/repo', { threadId: PARENT, accountHome: home() }),
      ).rejects.toThrow('Codex has no saved conversation to carry on.')
    } finally {
      await adapter.dispose()
    }
  })
})
