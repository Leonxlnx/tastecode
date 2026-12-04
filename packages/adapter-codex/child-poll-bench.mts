// Build adapter-codex on dev, then switch to the branch without rebuilding.
// Run with pnpm --dir apps/server exec tsx ../../packages/adapter-codex/child-poll-bench.mts
import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { readCodexSubagentTranscript as base } from './dist/subagent-transcript.js'
import { readCodexSubagentTranscript as candidate } from './src/subagent-transcript.ts'

const child = '01a14938-3aa8-7d40-b113-7f848c86d071'
const row = (record: unknown) => JSON.stringify(record) + '\n'
const message = (ordinal: number, message: string) =>
  row({ ordinal, type: 'event_msg', payload: { type: 'agent_message', message } })
const header = row({
  type: 'session_meta',
  payload: { id: child, cwd: '.', subagent_history_start_ordinal: 10 },
})
const inherited = message(1, 'p'.repeat(4096))
const compacted = row({ type: 'compacted', payload: { message: 'c'.repeat(1024 * 1024) } })
const polls = 12

async function measurePair(seed: string, pass: number) {
  const home = await mkdtemp(path.join(import.meta.dirname, '.child-poll-'))
  try {
    const dir = path.join(home, 'sessions', '2026', '12', '04')
    await mkdir(dir, { recursive: true })
    const file = path.join(dir, 'rollout-' + child + '.jsonl')
    await writeFile(file, seed)
    await base(home, child)
    await candidate(home, child)
    const readers = { base, candidate }
    const elapsed = { base: 0, candidate: 0 }
    for (let poll = 0; poll < polls; poll++) {
      await appendFile(file, message(11 + poll, 'added-' + poll))
      const order =
        (pass + poll) % 2 ? (['candidate', 'base'] as const) : (['base', 'candidate'] as const)
      const snapshots = []
      for (const name of order) {
        const start = performance.now()
        const items = await readers[name](home, child)
        elapsed[name] += performance.now() - start
        snapshots.push(items)
      }
      assert.deepEqual(snapshots[0], snapshots[1])
    }
    return elapsed
  } finally {
    if (path.dirname(home) !== import.meta.dirname) throw new Error('Unexpected fixture directory')
    await rm(home, { recursive: true, force: true })
  }
}

for (const [fixture, prefix] of [
  ['inherited', inherited.repeat(4096)],
  ['compaction', inherited.repeat(64) + compacted.repeat(32)],
] as const) {
  const seed = header + prefix + message(10, 'first')
  const baseMs: number[] = []
  const candidateMs: number[] = []
  // Alternate who reads the same snapshot first. Exclude one warm-up pair.
  for (let pass = 0; pass <= 5; pass++) {
    const elapsed = await measurePair(seed, pass)
    if (pass) {
      baseMs.push(elapsed.base)
      candidateMs.push(elapsed.candidate)
    }
  }
  const median = (ms: number[]) => Number(ms.sort((a, b) => a - b)[2]!.toFixed(1))
  console.log({
    fixture,
    bytes: Buffer.byteLength(seed),
    polls,
    baseMs: median(baseMs),
    candidateMs: median(candidateMs),
  })
}
