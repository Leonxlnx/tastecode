import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { onlyReads } from './git.js'

/**
 * git runs in folders the user merely opened, so it is started in one place that finds it
 * outside that folder and keeps the folder's config and hooks from starting anything (git.ts).
 * Every other program is started by its full path for the first of those reasons (locate.ts).
 * This reads the app's source and fails when a new start goes around them.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/** Code of the app itself: not its tests, and not the scripts that build it. */
const SOURCE = /\.[cm]?tsx?$/
const NOT_SHIPPED = /\.(?:test|test-support|bench|d)\.[cm]?tsx?$/

/**
 * The files that start a process themselves. Everything else uses `runGit` for git and
 * `spawnCli` or `spawnOwned` for the rest, which look the program up. A file added here has
 * to start its programs by a full path (`systemProgram`, `programFile`).
 */
const STARTS_PROCESSES = [
  'apps/desktop/src/crash-agent.ts',
  'apps/desktop/src/dmg-update.ts',
  'apps/desktop/src/host/editors.ts',
  'apps/desktop/src/host/panel.ts',
  'apps/desktop/src/host/sim-input.ts',
  'apps/desktop/src/host/tools.ts',
  'apps/desktop/src/macos-haptics.ts',
  'apps/desktop/src/notification-state.ts',
  'apps/desktop/src/old-notes.ts',
  'apps/desktop/src/open-project-file.ts',
  'apps/desktop/src/performance-memory.ts',
  'apps/desktop/src/server-supervisor.ts',
  // The launcher it writes to disk starts the app's own Node.js.
  'apps/server/src/simulator/agent-shim.ts',
  // Starts nothing: it hides the consoles of what the simulator tools start.
  'apps/server/src/simulator/hidden-console.ts',
  'packages/proc/src/desktop-path.ts',
  'packages/proc/src/kill.ts',
  'packages/proc/src/terminal-processes.ts',
]

/**
 * Starts whose program is a variable, by its name. Each of them holds a full path: the macOS
 * tools an update needs, written out where `run` is called; the app's own simulator helper;
 * the code editor found in one of its known folders; the user's login shell; an Office program, refused without a full path; reg.exe in the
 * system folder; what `programFile` found.
 */
const STARTS_A_VARIABLE = [
  'apps/desktop/src/dmg-update.ts file',
  'apps/desktop/src/host/editors.ts file',
  'apps/desktop/src/host/sim-input.ts HELPER',
  'apps/desktop/src/host/tools.ts shell',
  'apps/desktop/src/open-project-file.ts program',
  'packages/proc/src/desktop-path.ts reg',
  'packages/proc/src/kill.ts program',
]

type Source = { file: string; text: string }

function sources(): Source[] {
  return ['apps', 'packages'].flatMap((group) =>
    readdirSync(path.join(root, group)).flatMap((name) => {
      const folder = path.join(root, group, name, 'src')
      if (!existsSync(folder)) return []
      return readdirSync(folder, { recursive: true, encoding: 'utf8' })
        .filter((file) => SOURCE.test(file) && !NOT_SHIPPED.test(file))
        .map((file) => ({
          file: path.relative(root, path.join(folder, file)).split(path.sep).join('/'),
          text: readFileSync(path.join(folder, file), 'utf8'),
        }))
    }),
  )
}

/** Any call whose first argument is git by name: spawn('git', …), locateCommand('git'), … */
const NAMES_GIT = /[\w$)\]]\s*\(\s*(['"`])git(?:\.exe)?\1/g
/** A start of node:child_process, or a promise around it, with the program written out. */
const STARTS =
  /\b(?:spawn|spawnSync|execFile|execFileSync|execFileAsync|exec|execSync|fork)\(\s*(['"`])([^'"`]+)\1/g
/** The same with a variable in its place. Not `pattern.exec(text)` or a class's own `#spawn`. */
const STARTS_VARIABLE =
  /(?<![.#\w$])(?:spawn|spawnSync|execFile|execFileSync|execFileAsync|exec|execSync|fork)\(\s*([\w$.#]+)\s*[,)]/g
const IMPORTS = /(?:from|require\(|import\()\s*['"](?:node:)?child_process['"]/

/** git's own commands, however rarely the app uses one: `[ 'show-ref', '--verify'` is found by it. */
const GIT_COMMANDS =
  'add am apply archive bisect blame branch bundle cat-file check-attr check-ignore check-ref-format checkout checkout-index cherry cherry-pick clean clone commit commit-tree config count-objects describe diff diff-files diff-index diff-tree fetch for-each-ref fsck gc grep hash-object init log ls-files ls-remote ls-tree merge merge-base merge-file merge-tree mv name-rev notes pack-refs prune pull push range-diff read-tree rebase reflog remote repack replace reset restore rev-list rev-parse revert rm shortlog show show-branch show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref var verify-commit version worktree write-tree'
    .split(' ')
    .join('|')
const GIT_LINE = new RegExp(`(?<![\\w$.)\\]])\\[\\s*'(?:${GIT_COMMANDS})'(?:,\\s*'[^'\\n]*')*`, 'g')
/**
 * What the app runs that must not be started a second time when it is slow: it changes something,
 * or asks another computer, which may take its time.
 */
const RUN_ONCE = [
  'add',
  'apply',
  'branch',
  'checkout-index',
  'clone',
  'commit',
  'commit-tree',
  'hash-object', // Saving the corrected staged blob with -w changes the object store.
  'init',
  'ls-remote',
  'push',
  'read-tree',
  'reset',
  'restore',
  'switch',
  'update-index',
  'update-ref',
  'worktree add',
  'worktree prune',
  'worktree remove',
  'write-tree',
]

const lineOf = ({ text }: Source, index: number) => text.slice(0, index).split('\n').length

function gitByName(source: Source): string[] {
  return [...source.text.matchAll(NAMES_GIT)].map(
    (match) => `${source.file}:${lineOf(source, match.index)}`,
  )
}

/** A type alone starts nothing. */
const startsProcesses = ({ text }: Source) =>
  IMPORTS.test(text.replace(/import type [^;]*? from ['"](?:node:)?child_process['"]/g, ''))

function programsByName(source: Source): string[] {
  if (!startsProcesses(source)) return []
  return [...source.text.matchAll(STARTS)]
    .filter((match) => !path.posix.isAbsolute(match[2]!) && !path.win32.isAbsolute(match[2]!))
    .map((match) => `${source.file}:${lineOf(source, match.index)} ${match[2]}`)
}

function programsByVariable(source: Source): string[] {
  if (!startsProcesses(source)) return []
  return [...source.text.matchAll(STARTS_VARIABLE)].map((match) => `${source.file} ${match[1]}`)
}

describe('every program the app starts', () => {
  it('is git through git.ts, and anything else by its full path', () => {
    const all = sources()
    expect(all.length).toBeGreaterThan(300)
    expect(
      all.filter(({ file }) => file !== 'packages/proc/src/git.ts').flatMap(gitByName),
      'start git with runGit or prepareGit from @harness/proc/git',
    ).toEqual([])
    expect(
      all.flatMap(programsByName),
      'start a program by its full path: systemProgram or programFile from @harness/proc/locate',
    ).toEqual([])
    expect(
      all.flatMap(programsByVariable).sort(),
      'pass the program through programFile where it is started, or say here why not',
    ).toEqual([...STARTS_A_VARIABLE].sort())
    expect(
      all
        .filter(startsProcesses)
        .map(({ file }) => file)
        .sort(),
      'use spawnCli or spawnOwned from @harness/proc, or say here why not',
    ).toEqual([...STARTS_PROCESSES].sort())
  }, 120_000)

  it('says of every git command it runs whether a hanging one is started again', () => {
    const once = new Set<string>()
    let reads = 0
    // Only these run git; elsewhere such a list is something else (ways to merge).
    const app = /^(?:apps\/(?:desktop|server)|packages\/proc)\//
    for (const { text } of sources().filter(({ file }) => app.test(file)))
      for (const [line] of text.matchAll(GIT_LINE)) {
        const args = [...line.matchAll(/'([^']*)'/g)].map(([, word]) => word!)
        if (onlyReads(args)) reads += 1
        else once.add(args.slice(0, args[0] === 'worktree' ? 2 : 1).join(' '))
      }
    expect(reads).toBeGreaterThan(40)
    expect([...once].sort(), 'a command that only reads belongs in READS (git.ts)').toEqual(
      RUN_ONCE,
    )
  }, 120_000)

  it('would be noticed otherwise', () => {
    const source = (text: string): Source => ({ file: 'x.ts', text })
    for (const text of [
      `await execFileAsync('git', ['status'])`,
      `spawnOwned(\n  "git",\n  args)`,
      `spawnCli('git.exe', [])`,
      `const file = await locateCommand('git')`,
    ])
      expect(gitByName(source(text)), text).toHaveLength(1)
    expect(gitByName(source(`import { runGit } from '@harness/proc/git'`))).toEqual([])
    const imported = `import { spawn } from 'node:child_process'\n`
    expect(programsByName(source(`${imported}spawn('xcrun', [])`))).toEqual(['x.ts:2 xcrun'])
    expect(programsByName(source(`${imported}spawn('/usr/bin/open', [])`))).toEqual([])
    expect(programsByVariable(source(`${imported}spawn(command, args)`))).toEqual(['x.ts command'])
    expect(
      programsByVariable(source(`${imported}spawn(programFile(command), args)\n/a/.exec(text)`)),
    ).toEqual([])
    expect(startsProcesses(source(imported))).toBe(true)
    expect(startsProcesses(source(`import type { ChildProcess } from 'node:child_process'`))).toBe(
      false,
    )
  })
})
