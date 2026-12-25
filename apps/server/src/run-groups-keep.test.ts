import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PRODUCT_NAME, type ThreadInboxStatus } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { RunGroups, type RunCheckout, type RunGroupStarts } from './run-groups.js'
import { gitSentence, restoreBackup, saveWork } from './run-keep.js'
import { Store } from './store.js'
import { createWorktree, removeWorktree } from './worktree.js'
import { runGitCommand, type GitCommand } from './workspace-git.js'

/**
 * Keep with real git: what happens to every run's work, to the bytes that reach the
 * person's folder, and to that folder when something fails part-way.
 */

const roots: string[] = []
const stores: Store[] = []

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' }).trim()
}

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'harness-run-keep-'))
  roots.push(root)
  const repo = path.join(root, 'repo')
  execFileSync('git', ['init', '-b', 'main', repo], { windowsHide: true })
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'gc.auto', '0')
  git(repo, 'config', 'core.autocrlf', 'false')
  writeFileSync(path.join(repo, 'file.txt'), 'original\n')
  writeFileSync(path.join(repo, '.gitignore'), 'build/\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-m', 'first')
  return {
    root,
    repo,
    trees: path.join(root, 'trees'),
    database: path.join(root, 'tc.db'),
    backups: path.join(root, 'keep'),
  }
}

function chats(repo: string, trees: string) {
  const checkouts = new Map<string, RunCheckout & { repoPath: string }>()
  const statuses = new Map<string, ThreadInboxStatus>()
  const folders = new Map<string, string>()
  /** Each entry answers one look at the target folder: whether a chat works there. */
  const busyLooks: boolean[] = []
  const interrupted: string[] = []
  const removed: Array<{ threadId: string; force: boolean }> = []
  let started = 0
  let sendError: ((threadId: string) => Error | undefined) | undefined
  const starts: RunGroupStarts = {
    async startChat({ baseRef }) {
      const threadId = `thread-${started++}`
      const tree = await createWorktree(repo, threadId, trees, baseRef)
      checkouts.set(threadId, { path: tree.workPath, branch: tree.branch, repoPath: repo })
      return threadId
    },
    async sendPrompt(threadId) {
      statuses.set(threadId, 'working')
      const error = sendError?.(threadId)
      if (error) throw error
    },
  }
  const reads = {
    async interrupt(threadId: string) {
      interrupted.push(threadId)
      statuses.set(threadId, 'idle')
    },
    failure: () => undefined,
    folder: (threadId: string) => folders.get(threadId),
    async whileIdle<T>(_folder: string, work: () => Promise<T>): Promise<T> {
      if (busyLooks.shift()) throw new Error('Chats are still working in this folder.')
      return work()
    },
    checkout: (threadId: string) => {
      const checkout = checkouts.get(threadId)
      return checkout ? { path: checkout.path, branch: checkout.branch } : undefined
    },
    status: (threadId: string) => statuses.get(threadId) ?? 'idle',
    async removeCheckout(threadId: string, force: boolean) {
      removed.push({ threadId, force })
      const checkout = checkouts.get(threadId)
      if (!checkout) return
      await removeWorktree(checkout, force)
      checkouts.delete(threadId)
    },
  }
  return {
    starts,
    reads,
    statuses,
    folders,
    busyLooks,
    checkouts,
    interrupted,
    removed,
    failSend: (fn: typeof sendError) => (sendError = fn),
  }
}

function open(database: string): Store {
  const store = new Store(database)
  stores.push(store)
  return store
}

function hashFolder(folder: string): string {
  const hash = createHash('sha256')
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.name === '.git') continue
      const full = path.join(dir, entry.name)
      hash.update(`${path.relative(folder, full)}\0`)
      if (entry.isDirectory()) walk(full)
      else hash.update(readFileSync(full))
    }
  }
  walk(folder)
  return hash.digest('hex')
}

const PROMPT = 'Make the cart survive a sign-out.'

/** Starts a group and waits until each of its runs was started; `start` answers before that. */
async function startAll(groups: RunGroups, ...request: Parameters<RunGroups['start']>) {
  const { id } = await groups.start(...request)
  await groups.whenStarted(id)
  return (await groups.get(id))!
}

/** Whether two paths are the same folder (macOS hands out /var for /private/var, Windows runners an 8.3 short name). */
function isFolder(a: string, b: string): boolean {
  try {
    const real = (p: string) => {
      const full = realpathSync.native(p)
      return process.platform === 'win32' ? full.toLowerCase() : full
    }
    return real(a) === real(b)
  } catch {
    return false
  }
}

/** The apply that writes, not its check or its list of paths. */
const isRealApply = (args: string[]) =>
  args.includes('apply') && !args.includes('--check') && !args.includes('--numstat')

async function startGroup(
  groups: RunGroups,
  fake: ReturnType<typeof chats>,
  repo: string,
  count: number,
  extra: { sourceThreadId?: string } = {},
) {
  const group = await startAll(
    groups,
    {
      projectPath: repo,
      prompt: PROMPT,
      runs: Array.from({ length: count }, () => ({ provider: 'codex' as const })),
      ...extra,
    },
    fake.starts,
  )
  for (const run of group.runs) fake.statuses.set(run.threadId!, 'ready')
  return group
}

describe('keeping a run', { timeout: 120_000 }, () => {
  it('saves every run uncommitted and untracked work on its own branch before its checkout goes', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, { ...fake.reads }, { backups })
    const group = await startGroup(groups, fake, repo, 3)
    for (const [at, run] of group.runs.entries()) {
      writeFileSync(path.join(run.checkout!, 'file.txt'), `run ${at + 1}\n`)
      mkdirSync(path.join(run.checkout!, 'notes'), { recursive: true })
      writeFileSync(path.join(run.checkout!, 'notes', `new-${at + 1}.md`), `new ${at + 1}\n`)
      mkdirSync(path.join(run.checkout!, 'build'), { recursive: true })
      writeFileSync(path.join(run.checkout!, 'build', 'out.js'), 'ignored\n')
    }
    const kept = await groups.keep(group.id, group.runs[0]!.threadId!)

    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('run 1\n')
    expect(readFileSync(path.join(repo, 'notes', 'new-1.md'), 'utf8')).toBe('new 1\n')
    for (const [at, run] of group.runs.entries()) {
      const view = kept.runs[at]!
      expect(view.checkoutRemoved).toBe(true)
      expect(view.cleanupError).toBeUndefined()
      expect(view.saved?.branch).toBe(run.branch)
      expect(existsSync(run.checkout!)).toBe(false)
      // Everything the run left is on its branch, ignored files aside.
      expect(git(repo, 'show', `${run.branch}:file.txt`)).toBe(`run ${at + 1}`)
      expect(git(repo, 'show', `${run.branch}:notes/new-${at + 1}.md`)).toBe(`new ${at + 1}`)
      expect(git(repo, 'ls-tree', '-r', '--name-only', run.branch!)).not.toContain('build/out.js')
      expect(git(repo, 'log', '-1', '--format=%an|%s', run.branch!)).toMatch(
        new RegExp(`^${PRODUCT_NAME}\\|Saved by ${PRODUCT_NAME}: run ${at + 1}`),
      )
      expect(git(repo, 'rev-parse', run.branch!)).toBe(view.saved?.commit)
    }
    // Never with force.
    expect(fake.removed.every((entry) => !entry.force)).toBe(true)
    expect(kept.keptInto).toEqual({ folder: repo, branch: 'main' })
  })

  it('leaves a checkout whose work cannot be saved, and says so', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const other = group.runs[1]!
    writeFileSync(path.join(other.checkout!, 'other.txt'), 'mine\n')
    // A checkout that is not on a branch has nowhere to save its work.
    git(other.checkout!, 'checkout', '-q', '--detach')
    const kept = await groups.keep(group.id, group.runs[0]!.threadId!)
    expect(kept.keptThreadId).toBe(group.runs[0]!.threadId)
    expect(kept.runs[1]!.checkoutRemoved).toBe(false)
    expect(kept.runs[1]!.cleanupError).toMatch(/could not be saved/)
    expect(readFileSync(path.join(other.checkout!, 'other.txt'), 'utf8')).toBe('mine\n')
  })

  it('carries the kept run bytes unchanged: Latin-1 text, a binary file and more than 4 MB', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const checkout = group.runs[1]!.checkout!
    const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
    writeFileSync(path.join(checkout, 'latin1.txt'), latin)
    writeFileSync(
      path.join(checkout, 'file.txt'),
      Buffer.concat([Buffer.from('original\n'), Buffer.from([0x6e, 0xe4, 0x0a])]),
    )
    const binary = Buffer.from(Array.from({ length: 4096 }, (_, at) => (at * 7) % 256))
    writeFileSync(path.join(checkout, 'image.bin'), binary)
    const big = Buffer.from(
      Array.from({ length: 120_000 }, (_, at) => `line ${at} of a long generated file\n`).join(''),
    )
    expect(big.length).toBeGreaterThan(4 * 1024 * 1024)
    writeFileSync(path.join(checkout, 'big.txt'), big)
    await groups.keep(group.id, group.runs[1]!.threadId!)
    expect(readFileSync(path.join(repo, 'latin1.txt')).equals(latin)).toBe(true)
    expect(readFileSync(path.join(repo, 'file.txt')).toString('hex')).toBe(
      Buffer.concat([Buffer.from('original\n'), Buffer.from([0x6e, 0xe4, 0x0a])]).toString('hex'),
    )
    expect(readFileSync(path.join(repo, 'image.bin')).equals(binary)).toBe(true)
    expect(readFileSync(path.join(repo, 'big.txt')).equals(big)).toBe(true)
  })

  it('makes the patch the same whatever the person configured for diff and apply', async () => {
    const { repo, trees, database, backups } = fixture()
    writeFileSync(path.join(repo, '.gitattributes'), '*.dat diff=up\n')
    mkdirSync(path.join(repo, 'src'))
    writeFileSync(path.join(repo, 'src', 'keep.txt'), 'one\ntwo\nthree\nfour\nfive\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'attributes')
    for (const [key, value] of [
      ['diff.noprefix', 'true'],
      ['diff.mnemonicPrefix', 'true'],
      ['diff.relative', 'true'],
      ['diff.context', '0'],
      ['diff.suppressBlankEmpty', 'true'],
      ['diff.external', 'definitely-not-a-diff-tool'],
      ['diff.up.textconv', 'tr a-z A-Z <'],
      ['color.diff', 'always'],
      ['color.ui', 'always'],
      ['apply.whitespace', 'fix'],
      ['diff.renames', 'copies'],
    ])
      git(repo, 'config', key!, value!)
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const checkout = group.runs[0]!.checkout!
    writeFileSync(path.join(checkout, 'x.dat'), 'abc\n')
    writeFileSync(path.join(checkout, 'src', 'new.txt'), 'trailing space   \n\nafter a blank\n')
    writeFileSync(path.join(checkout, 'src', 'keep.txt'), 'one\ntwo\n3\nfour\nfive\n')
    await groups.keep(group.id, group.runs[0]!.threadId!)
    expect(readFileSync(path.join(repo, 'x.dat'), 'utf8')).toBe('abc\n')
    expect(readFileSync(path.join(repo, 'src', 'new.txt'), 'utf8')).toBe(
      'trailing space   \n\nafter a blank\n',
    )
    expect(existsSync(path.join(repo, 'new.txt'))).toBe(false)
    expect(readFileSync(path.join(repo, 'src', 'keep.txt'), 'utf8')).toBe(
      'one\ntwo\n3\nfour\nfive\n',
    )
  })

  it('runs one Keep of a group at a time', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    writeFileSync(path.join(group.runs[0]!.checkout!, 'a.txt'), 'a\n')
    writeFileSync(path.join(group.runs[1]!.checkout!, 'b.txt'), 'b\n')
    const results = await Promise.allSettled([
      groups.keep(group.id, group.runs[0]!.threadId!),
      groups.keep(group.id, group.runs[1]!.threadId!),
    ])
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(existsSync(path.join(repo, 'a.txt'))).toBe(true)
    expect(existsSync(path.join(repo, 'b.txt'))).toBe(false)
    // The run that was not kept still has its file, on its branch.
    expect(git(repo, 'show', `${group.runs[1]!.branch}:b.txt`)).toBe('b')
  })

  it('puts the folder back exactly when applying fails after it was touched', async () => {
    const { repo, trees, database, backups } = fixture()
    const lines = Array.from({ length: 12 }, (_, at) => `line ${at + 1}`)
    writeFileSync(path.join(repo, 'long.txt'), `${lines.join('\n')}\n`)
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'long')
    // The person's own uncommitted work in the folder, in a file the run also changes.
    const mine = ['mine', ...lines.slice(1)]
    writeFileSync(path.join(repo, 'long.txt'), `${mine.join('\n')}\n`)
    writeFileSync(path.join(repo, 'scratch.txt'), 'untracked of mine\n')
    const fake = chats(repo, trees)
    let failApply = true
    const flaky: GitCommand = async (cwd, args, options) => {
      const result = await runGitCommand(cwd, args, options)
      if (failApply && isRealApply(args) && isFolder(cwd, repo)) {
        // The files are written, then the apply dies before it reports.
        return { code: -1, stdout: '', stderr: 'Git did not finish in time.' }
      }
      return result
    }
    const groups = new RunGroups(
      open(database).runGroups,
      { ...fake.reads, git: flaky },
      { backups },
    )
    const group = await startGroup(groups, fake, repo, 2)
    const checkout = group.runs[0]!.checkout!
    writeFileSync(path.join(checkout, 'long.txt'), `${[...lines.slice(0, 11), 'run'].join('\n')}\n`)
    mkdirSync(path.join(checkout, 'deep', 'er'), { recursive: true })
    writeFileSync(path.join(checkout, 'deep', 'er', 'added.txt'), 'added\n')
    writeFileSync(path.join(checkout, 'second.txt'), 'second\n')
    const before = hashFolder(repo)
    await expect(groups.keep(group.id, group.runs[0]!.threadId!)).rejects.toThrow(
      /put back as it was/,
    )
    expect(hashFolder(repo)).toBe(before)
    expect(existsSync(path.join(repo, 'deep'))).toBe(false)
    expect(existsSync(checkout)).toBe(true)
    const after = await groups.get(group.id)
    expect(after?.keptThreadId).toBeUndefined()
    expect(after?.keeping).toBeFalsy()
    // And it can be kept once the trouble is gone.
    failApply = false
    await groups.keep(group.id, group.runs[0]!.threadId!)
    expect(readFileSync(path.join(repo, 'deep', 'er', 'added.txt'), 'utf8')).toBe('added\n')
    expect(readFileSync(path.join(repo, 'long.txt'), 'utf8')).toBe(
      `${[...mine.slice(0, 11), 'run'].join('\n')}\n`,
    )
  })

  it('puts the folder back after the app closed during Keep, at the next start', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const hang: GitCommand = async (cwd, args, options) => {
      const result = await runGitCommand(cwd, args, options)
      if (isRealApply(args) && isFolder(cwd, repo)) return new Promise(() => undefined)
      return result
    }
    const store = open(database)
    const groups = new RunGroups(store.runGroups, { ...fake.reads, git: hang }, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    writeFileSync(path.join(group.runs[0]!.checkout!, 'landed.txt'), 'landed\n')
    const before = hashFolder(repo)
    void groups.keep(group.id, group.runs[0]!.threadId!)
    await expect
      .poll(() => existsSync(path.join(repo, 'landed.txt')), { timeout: 20_000 })
      .toBe(true)
    expect((await groups.get(group.id))?.keeping).toBe(true)
    store.close()
    stores.splice(stores.indexOf(store), 1)

    const restarted = new RunGroups(open(database).runGroups, fake.reads, { backups })
    expect(hashFolder(repo)).toBe(before)
    const view = await restarted.get(group.id)
    expect(view?.keeping).toBeFalsy()
    expect(view?.keptThreadId).toBeUndefined()
    expect(view?.keepNote).toMatch(/closed during Keep.*put back/)
  })

  it('stops every run first and never calls a run with an unconfirmed prompt failed', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    fake.failSend((threadId) =>
      threadId === 'thread-1' || threadId === 'thread-2'
        ? new Error('The request timed out.')
        : undefined,
    )
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        runs: [{ provider: 'codex' }, { provider: 'codex' }, { provider: 'codex' }],
      },
      fake.starts,
    )
    fake.statuses.set('thread-0', 'ready')
    // thread-1 works after all; thread-2's prompt never arrived.
    fake.statuses.set('thread-2', 'idle')
    const view = (await groups.get(group.id))!
    expect(view.runs.map((run) => run.state)).toEqual(['done', 'working', 'unconfirmed'])
    writeFileSync(path.join(view.runs[1]!.checkout!, 'late.txt'), 'still writing\n')
    const kept = await groups.keep(group.id, 'thread-0')
    expect(fake.interrupted).toContain('thread-1')
    expect(kept.runs[1]!.state).not.toBe('failed')
    expect(git(repo, 'show', `${view.runs[1]!.branch}:late.txt`)).toBe('still writing')
  })

  it('refuses a Keep that would touch a submodule, naming it', async () => {
    const { root, repo, trees, database, backups } = fixture()
    const sub = path.join(root, 'sub')
    execFileSync('git', ['init', '-b', 'main', sub], { windowsHide: true })
    git(sub, 'config', 'user.email', 'test@example.com')
    git(sub, 'config', 'user.name', 'Test')
    writeFileSync(path.join(sub, 's.txt'), 's\n')
    git(sub, 'add', '.')
    git(sub, 'commit', '-m', 's1')
    const first = git(sub, 'rev-parse', 'HEAD')
    writeFileSync(path.join(sub, 's.txt'), 's2\n')
    git(sub, 'commit', '-am', 's2')
    const second = git(sub, 'rev-parse', 'HEAD')
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${first},vendor/lib`)
    git(repo, 'commit', '-m', 'submodule')
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const checkout = group.runs[0]!.checkout!
    git(checkout, 'update-index', '--cacheinfo', `160000,${second},vendor/lib`)
    git(checkout, 'commit', '-m', 'move the submodule')
    writeFileSync(path.join(checkout, 'f.txt'), 'f\n')
    const before = hashFolder(repo)
    await expect(groups.keep(group.id, group.runs[0]!.threadId!)).rejects.toThrow(/vendor\/lib/)
    expect(hashFolder(repo)).toBe(before)
    expect(existsSync(checkout)).toBe(true)
  })

  it('asks again when the folder switched branch, and says where the changes went', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    expect(group.startTarget).toEqual({ folder: repo, branch: 'main' })
    writeFileSync(path.join(group.runs[0]!.checkout!, 'a.txt'), 'a\n')
    git(repo, 'checkout', '-q', '-b', 'other')
    const now = (await groups.get(group.id))!
    expect(now.target).toEqual({ folder: repo, branch: 'other' })
    await expect(groups.keep(group.id, group.runs[0]!.threadId!)).rejects.toThrow(/other/)
    expect(existsSync(path.join(repo, 'a.txt'))).toBe(false)
    await expect(
      groups.keep(group.id, group.runs[0]!.threadId!, { folder: repo, branch: 'main' }),
    ).rejects.toThrow(/other/)
    const kept = await groups.keep(group.id, group.runs[0]!.threadId!, {
      folder: repo,
      branch: 'other',
    })
    expect(kept.keptInto).toEqual({ folder: repo, branch: 'other' })
    expect(existsSync(path.join(repo, 'a.txt'))).toBe(true)
  })

  it('refuses while the source chat works, and limits the runs working at once', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2, { sourceThreadId: 'source' })
    fake.statuses.set('source', 'working')
    await expect(groups.keep(group.id, group.runs[0]!.threadId!)).rejects.toThrow(
      /chat you started these runs from/,
    )
    fake.statuses.set('source', 'idle')
    const busy = await startAll(
      groups,
      {
        projectPath: repo,
        prompt: PROMPT,
        runs: Array.from({ length: 7 }, () => ({ provider: 'codex' as const })),
      },
      fake.starts,
    )
    expect(busy.runs.every((run) => run.state === 'working')).toBe(true)
    await expect(
      groups.start(
        { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' }, { provider: 'codex' }] },
        fake.starts,
      ),
    ).rejects.toThrow(/at once/)
  })

  it('leaves the folder alone while any chat works in it, before and after the runs stop', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const [kept, other] = group.runs.map((run) => run.threadId!)
    writeFileSync(path.join(group.runs[0]!.checkout!, 'new.txt'), 'from run 1\n')
    fake.statuses.set(other!, 'working')
    const before = hashFolder(repo)

    // Busy when Keep is pressed: refused before a run is stopped.
    fake.busyLooks.push(true)
    await expect(groups.keep(group.id, kept!)).rejects.toThrow(/still working in this folder/)
    expect(fake.interrupted).toEqual([])

    // A chat that began there while the runs stopped: nothing is written.
    fake.busyLooks.push(false, true)
    await expect(groups.keep(group.id, kept!)).rejects.toThrow(/still working in this folder/)
    expect(fake.interrupted).toEqual([other])
    expect(hashFolder(repo)).toBe(before)

    await groups.keep(group.id, kept!)
    expect(readFileSync(path.join(repo, 'new.txt'), 'utf8')).toBe('from run 1\n')
  })

  it('saves a run work before removing its checkout on request', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const run = group.runs[1]!
    writeFileSync(path.join(run.checkout!, 'wip.txt'), 'wip\n')
    const after = await groups.removeCheckout(group.id, run.threadId!, true)
    expect(after.runs[1]!.checkoutRemoved).toBe(true)
    expect(git(repo, 'show', `${run.branch}:wip.txt`)).toBe('wip')
    expect(fake.removed.at(-1)).toEqual({ threadId: run.threadId, force: false })
  })

  it('counts a file that still holds its saved bytes as put back, even when it cannot be written', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'keep-restore-'))
    const backup = path.join(root, '.backup')
    mkdirSync(backup)
    try {
      // The apply could not replace held.txt (held open by another program), so it is
      // unchanged; changed.txt was changed and cannot be written back.
      writeFileSync(path.join(root, 'held.txt'), 'as before\n')
      writeFileSync(path.join(backup, '0.bin'), 'as before\n')
      writeFileSync(path.join(root, 'changed.txt'), 'half applied\n')
      writeFileSync(path.join(backup, '1.bin'), 'as before\n')
      chmodSync(path.join(root, 'held.txt'), 0o444)
      chmodSync(path.join(root, 'changed.txt'), 0o444)
      writeFileSync(
        path.join(backup, 'manifest.json'),
        JSON.stringify({
          root,
          entries: [
            { path: 'held.txt', existed: true, copy: '0.bin' },
            { path: 'changed.txt', existed: true, copy: '1.bin' },
          ],
          createdDirs: [],
        }),
      )
      const manifest = JSON.parse(readFileSync(path.join(backup, 'manifest.json'), 'utf8'))
      // changed.txt holds what the apply wrote, so it should go back, but cannot be written.
      manifest.entries[1].after = createHash('sha256').update('half applied\n').digest('hex')
      writeFileSync(path.join(backup, 'manifest.json'), JSON.stringify(manifest))
      expect(restoreBackup(backup)).toEqual({ left: ['changed.txt'], changed: [] })
    } finally {
      for (const name of ['held.txt', 'changed.txt']) chmodSync(path.join(root, name), 0o644)
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('ends what git said with a full stop before the next sentence', () => {
    expect(gitSentence("warning: unable to unlink 'z-todo.md': Invalid argument\nmore")).toBe(
      "warning: unable to unlink 'z-todo.md': Invalid argument.",
    )
    expect(gitSentence('Git did not finish in time.')).toBe('Git did not finish in time.')
    expect(gitSentence('  ')).toBe('Git gave no reason.')
  })
})

describe('keeping a run, second review', { timeout: 120_000 }, () => {
  it('after a crash during Keep, leaves and names every file changed since the apply', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const hang: GitCommand = async (cwd, args, options) => {
      const result = await runGitCommand(cwd, args, options)
      if (isRealApply(args) && isFolder(cwd, repo)) return new Promise(() => undefined)
      return result
    }
    const store = open(database)
    const groups = new RunGroups(store.runGroups, { ...fake.reads, git: hang }, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const checkout = group.runs[0]!.checkout!
    writeFileSync(path.join(checkout, 'file.txt'), 'run\n')
    writeFileSync(path.join(checkout, 'landed.txt'), 'landed\n')
    writeFileSync(path.join(checkout, 'other.txt'), 'other\n')
    void groups.keep(group.id, group.runs[0]!.threadId!)
    await expect
      .poll(() => existsSync(path.join(repo, 'other.txt')), { timeout: 20_000 })
      .toBe(true)
    store.close()
    stores.splice(stores.indexOf(store), 1)
    // The person goes on working before the app starts again.
    writeFileSync(path.join(repo, 'file.txt'), 'run\nmy edit\n')
    writeFileSync(path.join(repo, 'landed.txt'), 'landed\nmy edit\n')

    const restarted = new RunGroups(open(database).runGroups, fake.reads, { backups })
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('run\nmy edit\n')
    expect(readFileSync(path.join(repo, 'landed.txt'), 'utf8')).toBe('landed\nmy edit\n')
    // What nobody touched since is put back.
    expect(existsSync(path.join(repo, 'other.txt'))).toBe(false)
    const view = await restarted.get(group.id)
    expect(view?.keepNote).toMatch(/file\.txt, landed\.txt changed after the apply wrote them/)
    expect(view?.keepNote).not.toMatch(/put back as it was/)
    expect(existsSync(path.join(backups, group.id))).toBe(true)
  })

  it('saves an edit of the same length made in the second the checkout was written', async () => {
    const { repo } = fixture()
    git(repo, 'switch', '-c', 'harness/run')
    // Only the second a file was written in tells git here, as where it knows no finer time.
    git(repo, 'config', 'core.trustctime', 'false')
    const file = path.join(repo, 'file.txt')
    const second = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000)
    utimesSync(file, second, second)
    git(repo, 'update-index', '--refresh')
    writeFileSync(file, 'changed!\n')
    utimesSync(file, second, second)
    utimesSync(path.join(repo, '.git', 'index'), second, second)
    const saved = await saveWork(runGitCommand, repo, 'save')
    expect(saved && git(repo, 'show', `${saved.commit}:file.txt`)).toBe('changed!')
  })

  it('puts back what the Keep before could not, and never deletes the only copy of it', async () => {
    const { repo, trees, database, backups } = fixture()
    const lines = (first: string, last: string) =>
      [first, ...Array.from({ length: 20 }, (_, at) => `line ${at}`), last, ''].join('\n')
    mkdirSync(path.join(repo, 'sub'))
    const file = path.join(repo, 'sub', 'long.txt')
    writeFileSync(file, lines('top', 'end'))
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'long')
    const fake = chats(repo, trees)
    let breaks = true
    const flaky: GitCommand = async (cwd, args, options) => {
      if (!breaks || !isRealApply(args) || !isFolder(cwd, repo))
        return runGitCommand(cwd, args, options)
      // The apply took the file away and stopped, and its folder cannot be written.
      rmSync(path.join(repo, 'sub'), { recursive: true })
      writeFileSync(path.join(repo, 'sub'), 'in the way')
      return { code: 1, stdout: '', stderr: 'error: unable to write' }
    }
    const groups = new RunGroups(
      open(database).runGroups,
      { ...fake.reads, git: flaky },
      { backups },
    )
    const group = await startGroup(groups, fake, repo, 2)
    const chosen = group.runs[0]!
    writeFileSync(path.join(chosen.checkout!, 'sub', 'long.txt'), lines('run', 'end'))
    // Not committed: this edit exists nowhere but in the file.
    writeFileSync(file, lines('top', 'mine'))

    await expect(groups.keep(group.id, chosen.threadId!)).rejects.toThrow(/could not be put back/)
    // The second one puts that back and then breaks in the same way itself.
    rmSync(path.join(repo, 'sub'))
    await expect(groups.keep(group.id, chosen.threadId!)).rejects.toThrow(
      /could not be applied.*could not be put back/,
    )
    breaks = false
    // Still in the way: refused, and the copy stays.
    await expect(groups.keep(group.id, chosen.threadId!)).rejects.toThrow(/could not be put back/)
    rmSync(path.join(repo, 'sub'))
    await groups.keep(group.id, chosen.threadId!)
    expect(readFileSync(file, 'utf8')).toBe(lines('run', 'mine'))
    expect(readdirSync(backups)).toEqual([])
  })

  it('never overwrites an edit saved while the apply ran', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const flaky: GitCommand = async (cwd, args, options) => {
      const result = await runGitCommand(cwd, args, options)
      if (isRealApply(args) && isFolder(cwd, repo)) {
        writeFileSync(path.join(cwd, 'file.txt'), 'saved by my editor meanwhile\n')
        return { code: 1, stdout: '', stderr: 'error: unable to write' }
      }
      return result
    }
    const groups = new RunGroups(
      open(database).runGroups,
      { ...fake.reads, git: flaky },
      { backups },
    )
    const group = await startGroup(groups, fake, repo, 2)
    writeFileSync(path.join(group.runs[0]!.checkout!, 'file.txt'), 'run\n')
    writeFileSync(path.join(group.runs[0]!.checkout!, 'new.txt'), 'new\n')
    await expect(groups.keep(group.id, group.runs[0]!.threadId!)).rejects.toThrow(
      /file\.txt changed after the apply wrote it, so it was left as it is/,
    )
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('saved by my editor meanwhile\n')
    expect(existsSync(path.join(repo, 'new.txt'))).toBe(false)

    // The other files were put back, so the next Keep leaves what the person did with them.
    writeFileSync(path.join(repo, 'new.txt'), 'new\n')
    await expect(groups.keep(group.id, group.runs[0]!.threadId!)).rejects.toThrow(/do not fit/)
    expect(readFileSync(path.join(repo, 'new.txt'), 'utf8')).toBe('new\n')
    expect(existsSync(path.join(backups, group.id))).toBe(true)
  })

  it('leaves the copies of a Keep that could not put a file back when Keep is pressed again', async () => {
    const { repo, trees, database, backups } = fixture()
    const lines = Array.from({ length: 12 }, (_, at) => `line ${at + 1}`)
    writeFileSync(path.join(repo, 'long.txt'), `${lines.join('\n')}\n`)
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'long')
    // In no commit: once the file is damaged, the copy is the only place this is left in.
    const mine = `${['mine', ...lines.slice(1)].join('\n')}\n`
    writeFileSync(path.join(repo, 'long.txt'), mine)
    const fake = chats(repo, trees)
    const flaky: GitCommand = async (cwd, args, options) => {
      const result = await runGitCommand(cwd, args, options)
      if (isRealApply(args) && isFolder(cwd, repo)) {
        writeFileSync(path.join(cwd, 'long.txt'), 'half of it\n')
        return { code: 1, stdout: '', stderr: 'error: unable to write' }
      }
      return result
    }
    const groups = new RunGroups(
      open(database).runGroups,
      { ...fake.reads, git: flaky },
      { backups },
    )
    const group = await startGroup(groups, fake, repo, 2)
    const checkout = group.runs[0]!.checkout!
    writeFileSync(path.join(checkout, 'long.txt'), `${[...lines.slice(0, 11), 'run'].join('\n')}\n`)
    const said = await groups.keep(group.id, group.runs[0]!.threadId!).then(
      () => '',
      (error: Error) => error.message,
    )
    const copies = path.join(backups, group.id)
    expect(said).toContain(`The earlier copies are in ${copies}.`)
    expect(readFileSync(path.join(copies, '0.bin'), 'utf8')).toBe(mine)

    await expect(groups.keep(group.id, group.runs[0]!.threadId!)).rejects.toThrow(/do not fit/)
    expect(readFileSync(path.join(copies, '0.bin'), 'utf8')).toBe(mine)
  })

  it('refuses to keep a run stopped in the middle of a merge, and leaves such a run alone', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 3)
    // Run 2 and run 3 each start a merge that stops on a conflict.
    git(repo, 'branch', 'side')
    const side = path.join(trees, 'side')
    git(repo, 'worktree', 'add', '-q', side, 'side')
    writeFileSync(path.join(side, 'file.txt'), 'side\n')
    git(side, 'commit', '-qam', 'side')
    for (const run of group.runs.slice(1)) {
      writeFileSync(path.join(run.checkout!, 'file.txt'), 'mine\n')
      git(run.checkout!, '-c', 'user.name=T', '-c', 'user.email=t@x', 'commit', '-qam', 'mine')
      try {
        git(run.checkout!, '-c', 'user.name=T', '-c', 'user.email=t@x', 'merge', 'side')
      } catch {
        // The conflict.
      }
    }
    await expect(groups.keep(group.id, group.runs[1]!.threadId!)).rejects.toThrow(
      /Run 2 stopped in the middle of a merge.*Nothing was changed/,
    )
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('original\n')
    const kept = await groups.keep(group.id, group.runs[0]!.threadId!)
    expect(kept.runs[2]!.checkoutRemoved).toBe(false)
    expect(kept.runs[2]!.cleanupError).toMatch(/middle of a merge/)
    expect(readFileSync(path.join(group.runs[2]!.checkout!, 'file.txt'), 'utf8')).toMatch(/<<<<<<</)
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).not.toMatch(/<<<<<<</)
  })

  it('makes the same patch whatever GIT_DIFF_OPTS and the GIT_DIR family say', async () => {
    const { repo, trees, database, backups } = fixture()
    const lines = Array.from({ length: 12 }, (_, at) => `line ${at + 1}`)
    writeFileSync(path.join(repo, 'long.txt'), `${lines.join('\n')}\n`)
    git(repo, 'add', '.')
    git(repo, 'commit', '-m', 'long')
    const fake = chats(repo, trees)
    const seen: Array<Record<string, string | undefined>> = []
    const watch: GitCommand = async (cwd, args, options) => {
      seen.push({ ...options?.env })
      return runGitCommand(cwd, args, options)
    }
    const groups = new RunGroups(
      open(database).runGroups,
      { ...fake.reads, git: watch },
      { backups },
    )
    const group = await startGroup(groups, fake, repo, 2)
    const changed = [...lines]
    changed[5] = 'run'
    writeFileSync(path.join(group.runs[0]!.checkout!, 'long.txt'), `${changed.join('\n')}\n`)
    const saved = { ...process.env }
    process.env['GIT_DIFF_OPTS'] = '--unified=0'
    process.env['GIT_EXTERNAL_DIFF'] = 'false'
    try {
      await groups.keep(group.id, group.runs[0]!.threadId!)
    } finally {
      for (const name of ['GIT_DIFF_OPTS', 'GIT_EXTERNAL_DIFF']) {
        if (saved[name] === undefined) delete process.env[name]
        else process.env[name] = saved[name]
      }
    }
    expect(readFileSync(path.join(repo, 'long.txt'), 'utf8')).toBe(`${changed.join('\n')}\n`)
    const keepCalls = seen.filter((env) => 'GIT_DIFF_OPTS' in env)
    expect(keepCalls.length).toBeGreaterThan(0)
    for (const env of keepCalls) {
      expect(env['GIT_DIFF_OPTS']).toBeUndefined()
      expect(env['GIT_EXTERNAL_DIFF']).toBeUndefined()
    }
  })

  it('saves a staged version and a staged-only mode change, starting from the run index', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const run = group.runs[1]!
    git(run.checkout!, 'config', 'core.filemode', 'false')
    writeFileSync(path.join(run.checkout!, 'file.txt'), 'staged\n')
    git(run.checkout!, 'add', 'file.txt')
    writeFileSync(path.join(run.checkout!, 'file.txt'), 'on disk\n')
    writeFileSync(path.join(run.checkout!, 'tool.sh'), 'echo hi\n')
    git(run.checkout!, 'add', 'tool.sh')
    git(run.checkout!, 'update-index', '--chmod=+x', 'tool.sh')
    const kept = await groups.keep(group.id, group.runs[0]!.threadId!)
    expect(kept.runs[1]!.checkoutRemoved).toBe(true)
    expect(git(repo, 'show', `${run.branch}:file.txt`)).toBe('on disk')
    expect(git(repo, 'show', `${run.branch}~1:file.txt`)).toBe('staged')
    expect(git(repo, 'ls-tree', run.branch!, 'tool.sh')).toMatch(/^100755 /)
  })

  it('never saves onto a branch of the person: a new harness branch gets the work', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const run = group.runs[1]!
    git(repo, 'branch', 'feature')
    const feature = git(repo, 'rev-parse', 'feature')
    git(run.checkout!, 'checkout', '-q', 'feature')
    writeFileSync(path.join(run.checkout!, 'wip.txt'), 'wip\n')
    const kept = await groups.keep(group.id, group.runs[0]!.threadId!)
    expect(git(repo, 'rev-parse', 'feature')).toBe(feature)
    expect(kept.runs[1]!.saved?.branch).toBe(`${run.branch}-saved`)
    expect(git(repo, 'show', `${run.branch}-saved:wip.txt`)).toBe('wip')
    expect(kept.runs[1]!.checkoutRemoved).toBe(true)
  })

  it('refuses Keep while the group is still starting runs', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    let calls = 0
    const slow: RunGroupStarts = {
      ...fake.starts,
      async startChat(input) {
        if (calls++ === 1) await gate
        return fake.starts.startChat(input)
      },
    }
    const starting = startAll(
      groups,
      { projectPath: repo, prompt: PROMPT, runs: [{ provider: 'codex' }, { provider: 'codex' }] },
      slow,
    )
    let first: { id: string; threadId: string } | undefined
    await expect
      .poll(
        async () => {
          const [group] = await groups.list()
          const threadId = group?.runs[0]?.threadId
          if (group && threadId) first = { id: group.id, threadId }
          return Boolean(first)
        },
        { timeout: 20_000 },
      )
      .toBe(true)
    fake.statuses.set(first!.threadId, 'ready')
    await expect(groups.keep(first!.id, first!.threadId)).rejects.toThrow(/still starting/)
    release()
    await starting
  })

  it.skipIf(process.platform === 'win32')('puts a mode-only change back', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'keep-mode-'))
    roots.push(root)
    const backup = path.join(root, '.backup')
    mkdirSync(backup)
    writeFileSync(path.join(root, 'run.sh'), 'echo\n')
    chmodSync(path.join(root, 'run.sh'), 0o755)
    writeFileSync(path.join(backup, '0.bin'), 'echo\n')
    writeFileSync(
      path.join(backup, 'manifest.json'),
      JSON.stringify({
        root,
        entries: [{ path: 'run.sh', existed: true, copy: '0.bin', mode: 0o100644 }],
        createdDirs: [],
      }),
    )
    expect(restoreBackup(backup)).toEqual({ left: [], changed: [] })
    expect(statSync(path.join(root, 'run.sh')).mode & 0o777).toBe(0o644)
  })

  it('rejects a conflicting Keep before interrupting other working runs (S063)', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 3)
    const [first, second, third] = group.runs
    // Run 1 finished with a change that conflicts with the user's own edit in repo.
    writeFileSync(path.join(first!.checkout!, 'file.txt'), 'run 1 edit\n')
    writeFileSync(path.join(repo, 'file.txt'), 'my own edit\n')
    // Runs 2 and 3 are still working.
    fake.statuses.set(second!.threadId!, 'working')
    fake.statuses.set(third!.threadId!, 'working')

    await expect(groups.keep(group.id, first!.threadId!)).rejects.toThrow(
      /do not fit.*Nothing was changed/,
    )
    expect(fake.interrupted).toEqual([])
    expect(fake.statuses.get(second!.threadId!)).toBe('working')
    expect(fake.statuses.get(third!.threadId!)).toBe('working')
    expect(readFileSync(path.join(repo, 'file.txt'), 'utf8')).toBe('my own edit\n')
  })

  it('refuses to keep a chosen run that is still working (S063)', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const [first, second] = group.runs
    writeFileSync(path.join(first!.checkout!, 'half.txt'), 'half written\n')
    fake.statuses.set(first!.threadId!, 'working')
    fake.statuses.set(second!.threadId!, 'working')

    await expect(groups.keep(group.id, first!.threadId!)).rejects.toThrow(/still working/)
    expect(fake.interrupted).toEqual([])
    expect(existsSync(path.join(repo, 'half.txt'))).toBe(false)
  })

  it('does not jam Keep when another run has a held queue (S063)', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const heldQueues = new Set<string>()
    const groups = new RunGroups(
      open(database).runGroups,
      { ...fake.reads, queueHeld: (id) => heldQueues.has(id) },
      { backups, stopWaitMs: 500 },
    )
    const group = await startGroup(groups, fake, repo, 2)
    const [first, second] = group.runs
    writeFileSync(path.join(first!.checkout!, 'winner.txt'), 'win\n')
    // Run 2 has a held queue whose status stays 'queued' even if interrupt is called.
    fake.statuses.set(second!.threadId!, 'queued')
    heldQueues.add(second!.threadId!)

    const kept = await groups.keep(group.id, first!.threadId!)
    expect(kept.keptThreadId).toBe(first!.threadId)
    expect(fake.interrupted).toEqual([])
    expect(readFileSync(path.join(repo, 'winner.txt'), 'utf8')).toBe('win\n')
  })

  it('keeps a clean-branch-switched run after its checkout was removed (S063)', async () => {
    const { repo, trees, database, backups } = fixture()
    const fake = chats(repo, trees)
    const groups = new RunGroups(open(database).runGroups, fake.reads, { backups })
    const group = await startGroup(groups, fake, repo, 2)
    const first = group.runs[0]!
    git(first.checkout!, 'checkout', '-q', '-b', 'run1-branch')
    writeFileSync(path.join(first.checkout!, 'switched.txt'), 'from switched branch\n')
    git(first.checkout!, 'add', '.')
    git(first.checkout!, 'commit', '-q', '-m', 'switched work')

    await groups.removeCheckout(group.id, first.threadId!, false)
    const kept = await groups.keep(group.id, first.threadId!)
    expect(kept.keptThreadId).toBe(first.threadId)
    expect(readFileSync(path.join(repo, 'switched.txt'), 'utf8')).toBe('from switched branch\n')
  })
})
