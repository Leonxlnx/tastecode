import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { gitRepositoryTemplate, removeTestFolder } from './git-fixture.test-support.js'

/** The next `git restore` is cut off, and what it still writes until it has ended. */
const cutOff = vi.hoisted(() => ({ next: false, rest: Promise.resolve() as Promise<unknown> }))
vi.mock('@harness/proc/git', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@harness/proc/git')>()
  const runGit: typeof actual.runGit = async (args, options) => {
    if (!cutOff.next || args[0] !== 'restore') return actual.runGit(args, options)
    cutOff.next = false
    // With `quietMs` the answer comes when Git is gone; without it Git may still write.
    const waits = options.quietMs !== undefined
    cutOff.rest = new Promise((go) => setTimeout(go, waits ? 0 : 1_500)).then(() =>
      actual.runGit(args, options),
    )
    if (waits) await cutOff.rest
    throw new actual.GitError('git restore was cut off', null, '', undefined, true)
  }
  return { ...actual, runGit }
})
const { restoreSnapshot, takeSnapshot } = await import('./checkpoint.js')

let repo: string
const template = gitRepositoryTemplate('harness-restore-cut-off-', { 'plan.txt': 'before\n' })
beforeAll(() => template.build(), 30_000)
afterAll(() => template.dispose())
beforeEach(() => {
  repo = template.create()
})
afterEach(async () => {
  cutOff.next = false
  await cutOff.rest.catch(() => undefined)
  removeTestFolder(repo)
})

it.each([
  ['the whole folder', undefined],
  ['some files', ['plan.txt', 'mine.txt']],
])(
  'a restore of %s that is cut off leaves every file as it was',
  async (_, only) => {
    const { commit } = await takeSnapshot(repo)
    writeFileSync(path.join(repo, 'plan.txt'), 'my own words\n')
    writeFileSync(path.join(repo, 'mine.txt'), 'new\n')

    cutOff.next = true
    await expect(restoreSnapshot(repo, commit, undefined, only)).rejects.toThrow('cut off')
    await cutOff.rest

    expect(readFileSync(path.join(repo, 'plan.txt'), 'utf8')).toBe('my own words\n')
    expect(existsSync(path.join(repo, 'mine.txt'))).toBe(true)
  },
  60_000,
)
