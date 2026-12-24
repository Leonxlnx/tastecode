import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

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
  'apps/desktop/src/host/panel.ts',
  'apps/desktop/src/host/sim-input.ts',
  'apps/desktop/src/host/tools.ts',
  'apps/desktop/src/macos-haptics.ts',
  'apps/desktop/src/open-project-file.ts',
  'apps/desktop/src/performance-memory.ts',
  'apps/desktop/src/server-supervisor.ts',
  'apps/server/src/computer-use/windows-driver.ts',
  // The launcher it writes to disk starts the app's own Node.js.
  'apps/server/src/simulator/agent-shim.ts',
  'packages/proc/src/desktop-path.ts',
  'packages/proc/src/kill.ts',
  'packages/proc/src/terminal-processes.ts',
]

/**
 * Starts whose program is a variable, by its name. Each of them holds a full path: the macOS
 * tools an update needs, written out where `run` is called; the app's own simulator helper;
 * the user's login shell; an Office program, refused without a full path; reg.exe in the
 * system folder; what `programFile` found.
 */
const STARTS_A_VARIABLE = [
  'apps/desktop/src/dmg-update.ts file',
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
      'start git with runGit or startGit from @harness/proc/git',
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
