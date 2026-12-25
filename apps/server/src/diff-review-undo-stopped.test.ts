import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { gitRepositoryTemplate, removeTestFolder } from './git-fixture.test-support.js'

/**
 * Files in the folder `in` whose next writes fail, as while another program has them open;
 * `saves` is the file it saves in that moment.
 */
const locked = vi.hoisted(() => ({ files: [] as string[], in: '', times: 0, saves: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const writeFile = (async (...args: Parameters<typeof actual.writeFile>) => {
    const [file] = args
    if (
      locked.times > 0 &&
      typeof file === 'string' &&
      file.includes(locked.in) &&
      locked.files.some((one) => file.endsWith(one))
    ) {
      locked.times -= 1
      if (locked.saves) await actual.writeFile(locked.saves, 'saved meanwhile\n')
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
    }
    return actual.writeFile(...args)
  }) as typeof actual.writeFile
  return { ...actual, writeFile, default: { ...actual, writeFile } }
})

/** All of its work, before it could say so. */
const everything = vi.hoisted(() => () => undefined)
/** What Git has done to the files when it is cut off while it reverses a patch. */
const cutOff = vi.hoisted(() => ({ after: undefined as (() => Promise<void> | void) | undefined }))
vi.mock('@harness/proc/git', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@harness/proc/git')>()
  const runGit: typeof actual.runGit = async (args, options) => {
    const { after } = cutOff
    if (!after || !args.includes('apply') || args.includes('--check'))
      return actual.runGit(args, options)
    cutOff.after = undefined
    if (after === everything) await actual.runGit(args, options)
    else await after()
    throw new actual.GitError('git apply printed nothing for 30 seconds', null, '', undefined, true)
  }
  return { ...actual, runGit }
})
const { reverseUnifiedDiff } = await import('./diff-review.js')

let repo: string
const template = gitRepositoryTemplate('harness-undo-stopped-', {
  'old.txt': 'moved\n',
  'other.txt': 'before\n',
})
beforeAll(() => template.build(), 30_000)
afterAll(() => template.dispose())
beforeEach(() => {
  repo = template.create()
})
afterEach(() => {
  Object.assign(locked, { files: [], in: '', times: 0, saves: '' })
  cutOff.after = undefined
  removeTestFolder(repo)
})

/** The turn moved old.txt into a new folder, edited it there and edited other.txt. */
const PATCH = [
  'diff --git a/old.txt b/new/name.txt\nrename from old.txt\nrename to new/name.txt',
  'diff --git a/new/name.txt b/new/name.txt\n--- a/new/name.txt\n+++ b/new/name.txt\n@@ -1,1 +1,1 @@\n-moved\n+edited',
  'diff --git a/other.txt b/other.txt\n--- a/other.txt\n+++ b/other.txt\n@@ -1,1 +1,1 @@\n-before\n+after',
  '',
].join('\n')

const read = (...file: string[]) => readFileSync(path.join(repo, ...file), 'utf8')

describe('an Undo that cannot write one of its files', () => {
  beforeEach(() => {
    rmSync(path.join(repo, 'old.txt'))
    mkdirSync(path.join(repo, 'new'))
    writeFileSync(path.join(repo, 'new', 'name.txt'), 'edited\n')
    writeFileSync(path.join(repo, 'other.txt'), 'after\n')
  })

  it('leaves every file as it was, so it can be tried again', async () => {
    Object.assign(locked, { files: ['other.txt'], in: path.basename(repo), times: 1 })
    await expect(reverseUnifiedDiff(repo, PATCH)).rejects.toThrow('nothing was changed')
    expect(locked.times).toBe(0)
    expect(read('new', 'name.txt')).toBe('edited\n')
    expect(read('other.txt')).toBe('after\n')
    expect(existsSync(path.join(repo, 'old.txt'))).toBe(false)

    await reverseUnifiedDiff(repo, PATCH)
    expect(read('old.txt')).toBe('moved\n')
    expect(read('other.txt')).toBe('before\n')
    expect(existsSync(path.join(repo, 'new'))).toBe(false)
  })

  it.each([
    ['it stopped at', 'other.txt', 'could not put these files back: other.txt.'],
    ['it had not come to yet', 'old.txt', 'nothing was changed'],
  ])('keeps what another program saved in a file %s', async (_which, stopsAt, says) => {
    const saves = path.join(repo, 'other.txt')
    Object.assign(locked, { files: [stopsAt], in: path.basename(repo), times: 1, saves })
    await expect(reverseUnifiedDiff(repo, PATCH)).rejects.toThrow(says)
    expect(read('other.txt')).toBe('saved meanwhile\n')
    expect(read('new', 'name.txt')).toBe('edited\n')
    expect(existsSync(path.join(repo, 'old.txt'))).toBe(false)
  })

  it('names a file it could not put back either', async () => {
    Object.assign(locked, { files: ['old.txt', 'name.txt'], in: path.basename(repo), times: 2 })
    await expect(reverseUnifiedDiff(repo, PATCH)).rejects.toThrow(
      'could not put these files back: new/name.txt.',
    )
    // The rest is as it was.
    expect(read('other.txt')).toBe('after\n')
    expect(existsSync(path.join(repo, 'old.txt'))).toBe(false)
  })
})

describe('an Undo whose Git is cut off', () => {
  /** The turn made new.txt and edited other.txt; the user has added a line to new.txt since. */
  const patch = [
    'diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+made\n+my own line',
    'diff --git a/other.txt b/other.txt\n--- a/other.txt\n+++ b/other.txt\n@@ -1,1 +1,1 @@\n-before\n+after',
    '',
  ].join('\n')
  beforeEach(() => {
    writeFileSync(path.join(repo, 'new.txt'), 'made\nmy own line\n')
    writeFileSync(path.join(repo, 'other.txt'), 'after\n')
  })
  const stands = () => {
    expect(read('new.txt')).toBe('made\nmy own line\n')
    expect(read('other.txt')).toBe('after\n')
  }

  it('puts back what Git had taken away when it was cut off in the middle', async () => {
    cutOff.after = () => {
      rmSync(path.join(repo, 'new.txt'))
      rmSync(path.join(repo, 'other.txt'))
    }
    await expect(reverseUnifiedDiff(repo, patch)).rejects.toThrow('nothing was changed')
    stands()
  })

  it('does not say nothing was changed while the files are gone', async () => {
    cutOff.after = everything
    await expect(reverseUnifiedDiff(repo, patch)).rejects.toThrow(
      'This took too long, so nothing was changed. Try again.',
    )
    stands()

    await reverseUnifiedDiff(repo, patch)
    expect(existsSync(path.join(repo, 'new.txt'))).toBe(false)
    expect(read('other.txt')).toBe('before\n')
  })
})
