import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { gitRepositoryTemplate, removeTestFolder } from './git-fixture.test-support.js'
import { Orchestrator } from './orchestrator.js'
import { Store } from './store.js'

// Counts the git processes the server starts, while still running real git.
const counted = vi.hoisted(() => ({ calls: [] as string[][] }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const { promisify } = await import('node:util')
  const record = (file: unknown, args: unknown) => {
    if (file === 'git' && Array.isArray(args)) counted.calls.push(args.map(String))
  }
  const promised = promisify(actual.execFile) as (...args: unknown[]) => unknown
  const execFile = (...args: unknown[]) => {
    record(args[0], args[1])
    return (actual.execFile as (...args: unknown[]) => unknown)(...args)
  }
  Object.defineProperty(execFile, promisify.custom, {
    value: (...args: unknown[]) => {
      record(args[0], args[1])
      return promised(...args)
    },
  })
  return { ...actual, execFile }
})

let repo: string
let store: Store
let orchestrator: Orchestrator
const logs: string[] = []
const template = gitRepositoryTemplate('harness-cp-protect-', { 'tracked.txt': 'original\n' })
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, windowsHide: true }).toString()

beforeAll(() => {
  template.build()
})
afterAll(() => template.dispose())
beforeEach(() => {
  repo = template.create()
  store = new Store(':memory:')
  store.addProject(repo)
  store.addThread({ id: 'thread', projectPath: repo, provider: 'codex', title: 'Saved' })
  orchestrator = new Orchestrator(store, {
    onEvent: () => {},
    onLog: (line) => logs.push(line),
    onLogin: () => {},
  })
})
afterEach(async () => {
  await orchestrator.disposeAll()
  store.close()
  logs.length = 0
  counted.calls.length = 0
  removeTestFolder(repo)
})

/** Writes `count` distinct commit objects with one git process. */
function commitObjects(count: number): string[] {
  const tree = git('rev-parse', 'HEAD^{tree}').trim()
  const bodies = mkdtempSync(path.join(os.tmpdir(), 'harness-cp-protect-bodies-'))
  try {
    const files = Array.from({ length: count }, (_, index) => {
      const file = path.join(bodies, `${index}.txt`)
      writeFileSync(
        file,
        `tree ${tree}\nauthor Test <test@example.com> 1700000000 +0000\ncommitter Test <test@example.com> 1700000000 +0000\n\nSaved checkpoint ${index}\n`,
      )
      return file
    })
    return execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin-paths'], {
      cwd: repo,
      input: `${files.join('\n')}\n`,
      windowsHide: true,
    })
      .toString()
      .trim()
      .split('\n')
  } finally {
    removeTestFolder(bodies)
  }
}

const saveCheckpoints = (commits: string[]) =>
  commits.forEach((commit, index) =>
    store.addCheckpoint({ threadId: 'thread', seq: index + 1, commit, label: `${index}` }),
  )
const updateRefCalls = () => counted.calls.filter((args) => args[0] === 'update-ref')
const protectedRefs = () =>
  new Set(
    git(
      'for-each-ref',
      '--format=%(refname) %(objectname)',
      `refs/harness/checkpoints/${store.checkpointNamespace}/`,
    )
      .trim()
      .split('\n')
      .filter(Boolean),
  )
const refsFor = (commits: string[]) =>
  new Set(
    commits.map(
      (commit) => `refs/harness/checkpoints/${store.checkpointNamespace}/${commit} ${commit}`,
    ),
  )

it('retries only the missing checkpoint when every other one is already protected', async () => {
  const present = commitObjects(300)
  const missing = 'f'.repeat(40)
  saveCheckpoints([...present.slice(0, 150), missing, ...present.slice(150)])
  // Protected by an earlier launch.
  execFileSync('git', ['update-ref', '--stdin'], {
    cwd: repo,
    input: present
      .map(
        (
          commit,
        ) => `update refs/harness/checkpoints/${store.checkpointNamespace}/${commit} ${commit}
`,
      )
      .join(''),
    windowsHide: true,
  })

  await orchestrator.protectStoredCheckpoints()

  // One listing, the one rejected batch, and one attempt for the missing object alone.
  expect(counted.calls.filter((args) => args[0] === 'for-each-ref')).toHaveLength(1)
  expect(updateRefCalls()).toEqual([
    ['update-ref', '--stdin'],
    ['update-ref', `refs/harness/checkpoints/${store.checkpointNamespace}/${missing}`, missing],
  ])
  expect(logs.filter((line) => line.startsWith('Could not protect a saved checkpoint'))).toEqual([
    expect.stringContaining(missing),
  ])
  expect(protectedRefs()).toEqual(refsFor(present))
}, 60_000)

it('keeps protecting later batches after one batch is rejected', async () => {
  const present = commitObjects(600)
  const missing = 'e'.repeat(40)
  // The second batch of 256 holds the missing object; the third must still be written.
  saveCheckpoints([...present.slice(0, 300), missing, ...present.slice(300)])

  await orchestrator.protectStoredCheckpoints()

  const calls = updateRefCalls()
  expect(calls.filter((args) => args[1] === '--stdin')).toHaveLength(3)
  expect(calls.filter((args) => args[1] !== '--stdin')).toHaveLength(256)
  expect(logs.filter((line) => line.startsWith('Could not protect a saved checkpoint'))).toEqual([
    expect.stringContaining(missing),
  ])
  expect(protectedRefs()).toEqual(refsFor(present))
}, 60_000)
