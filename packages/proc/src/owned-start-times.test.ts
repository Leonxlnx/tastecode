import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const { questions } = vi.hoisted(() => ({ questions: [] as string[] }))
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  // Stands in for PowerShell and ps, and answers for every process it is asked about.
  execFile: vi.fn(
    (_program: string, args: string[], _options: object, done: (e: null, out: string) => void) => {
      const question = args.join(' ')
      questions.push(question)
      const pids = question.match(/(?<=ProcessId = |-p |,)\d+/g) ?? []
      const start = process.platform === 'win32' ? '\t1766570000000' : ' Thu Dec 24 12:50:00 2026'
      setImmediate(() => done(null, pids.map((pid) => `${pid}${start}\n`).join('')))
    },
  ),
}))

const { disableOwnedProcessTracking, enableOwnedProcessTracking, killTree, spawnOwned } =
  await import('./kill.js')

const folder = mkdtempSync(path.join(tmpdir(), 'harness-start-times-'))
afterEach(() => {
  vi.useRealTimers()
  disableOwnedProcessTracking()
  rmSync(folder, { recursive: true, force: true })
})

it('asks for its own start time together with that of the first child that lasts', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  enableOwnedProcessTracking(folder)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(questions).toEqual([])

  const child = spawnOwned(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  try {
    await vi.advanceTimersByTimeAsync(20_000)
    expect(questions).toHaveLength(1)
    expect(questions[0]).toContain(String(process.pid))
    expect(questions[0]).toContain(String(child.pid))

    await new Promise((resolve) => setImmediate(resolve))
    const registry = path.join(folder, 'owned-processes')
    const [file] = readdirSync(registry)
    const record: unknown = JSON.parse(readFileSync(path.join(registry, file!), 'utf8'))
    expect(record).toMatchObject({
      ownerStartedAt: expect.any(String),
      entries: [{ pid: child.pid, startedAt: expect.any(String) }],
    })
  } finally {
    vi.useRealTimers()
    await killTree(child)
  }
})
