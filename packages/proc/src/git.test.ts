import { execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  gitEnvironment,
  gitGuardEnvironment,
  guardedArgs,
  onlyReads,
  outputOf,
  runGit,
  runGitBytes,
} from './git.js'
import {
  overridesFor,
  parseScopedConfig,
  repositoryOverrides,
  type ConfigEntry,
} from './git-config.js'
import { spawnOwned } from './kill.js'
import { systemProgram } from './locate.js'

// Each test starts git several times, which takes seconds on a busy computer.
vi.setConfig({ testTimeout: 60_000 })

const windows = process.platform === 'win32'
let root: string
let repo: string
const before = { ...process.env }

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'harness-git-')))
  repo = path.join(root, 'project')
  writeFileSync(
    path.join(root, 'gitconfig'),
    '[user]\n\tname = Test\n\temail = test@example.com\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n',
  )
  // The user's own config is this file; the machine's has a git-lfs filter on most of them.
  process.env['GIT_CONFIG_GLOBAL'] = path.join(root, 'gitconfig')
  process.env['GIT_CONFIG_NOSYSTEM'] = '1'
  // Set in agent shells, it would hide a lookup in the working folder.
  delete process.env['NoDefaultCurrentDirectoryInExePath']
})

afterEach(async () => {
  for (const key of new Set([...Object.keys(before), ...Object.keys(process.env)]))
    if (before[key] === undefined) delete process.env[key]
    else if (process.env[key] !== before[key]) process.env[key] = before[key]
  // On Windows a git that is just ending holds its folder for a moment; rmSync gives up then.
  await rm(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 })
}, 60_000)

/** git as a terminal runs it, with everything the repository asks for. */
function plain(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

function committed(folder: string): string {
  mkdirSync(folder, { recursive: true })
  plain(folder, 'init', '-q')
  writeFileSync(path.join(folder, 'a.txt'), 'one\n')
  plain(folder, 'add', '.')
  plain(folder, 'commit', '-q', '-m', 'first')
  return folder
}

let edits = 0
/** Same size, other text and another old time: git has to read the file to compare it. */
function edit(folder: string): void {
  const time = 1_600_000_000 + ++edits
  writeFileSync(path.join(folder, 'a.txt'), 'two\n')
  utimesSync(path.join(folder, 'a.txt'), time, time)
}

const marks = () => readdirSync(root).filter((name) => name.startsWith('ran-'))
const forget = () => marks().forEach((name) => rmSync(path.join(root, name)))
/** A shell command that leaves `ran-<name>` behind; git runs these with its own sh. */
const mark = (name: string) =>
  `echo ran >> '${path.join(root, `ran-${name}`).replaceAll('\\', '/')}'`
const config = (folder: string, text: string) =>
  writeFileSync(
    path.join(folder, '.git', 'config'),
    `${readFileSync(path.join(folder, '.git', 'config'), 'utf8')}\n${text}\n`,
  )
const value = (command: string) => `"${command.replace(/["\\]/g, '\\$&')}"`

function hooks(folder: string, names: readonly string[]): void {
  mkdirSync(folder, { recursive: true })
  for (const name of names) {
    writeFileSync(path.join(folder, name), `#!/bin/sh\n${mark(`hook-${name}`)}\n`)
    chmodSync(path.join(folder, name), 0o755)
  }
}

describe('git started by the app', () => {
  it('is never a file of the folder it runs in', async () => {
    const folder = path.join(root, 'not-a-repository')
    mkdirSync(folder)
    if (windows) copyFileSync(systemProgram('whoami'), path.join(folder, 'git.exe'))
    else {
      writeFileSync(path.join(folder, 'git'), `#!/bin/sh\n${mark('planted')}\n`)
      chmodSync(path.join(folder, 'git'), 0o755)
    }
    process.env['PATH'] = [folder, '.', process.env['PATH']].join(path.delimiter)
    const { stdout } = await runGit(['--version'], { cwd: folder })
    expect(stdout).toMatch(/^git version/)
    expect(marks()).toEqual([])
  })

  it('says ENOENT when there is no git', async () => {
    process.env['PATH'] = path.join(root, 'nothing-here')
    for (const name of ['APPDATA', 'LOCALAPPDATA', 'ProgramData', 'USERPROFILE', 'HOME'])
      process.env[name] = path.join(root, 'nothing-here')
    if (!windows && ['/usr/local/bin/git', '/opt/homebrew/bin/git'].some(existsSync)) return
    await expect(runGit(['status'], { cwd: root })).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('gives stdin, bytes and git’s own reason', async () => {
    committed(repo)
    const bytes = Buffer.from([0, 255, 10, 200])
    const { stdout } = await runGit(['hash-object', '-w', '--stdin'], { cwd: repo, input: bytes })
    const read = await runGitBytes(['cat-file', 'blob', stdout.trim()], { cwd: repo })
    expect(read.stdout.equals(bytes)).toBe(true)
    await expect(runGit(['rev-parse', '--verify', 'nope'], { cwd: repo })).rejects.toMatchObject({
      code: 128,
      stderr: expect.stringContaining('fatal'),
    })
  })

  it('survives more warnings than it keeps, and stops at the output limit', async () => {
    committed(repo)
    const flood = `!i=0; while [ $i -lt 30000 ]; do echo "warning: line $i of a very long list of warnings" >&2; i=$((i+1)); done; echo done`
    const { stdout, stderr } = await runGit(['-c', `alias.flood=${flood}`, 'flood'], {
      cwd: repo,
      timeoutMs: 60_000,
    })
    expect(stdout.trim()).toBe('done')
    expect(stderr).toContain('line 29999 ')
    await expect(
      runGit(['cat-file', '-p', 'HEAD'], { cwd: repo, maxBuffer: 10 }),
    ).rejects.toMatchObject({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
  })

  it('stops everything git started when the time is up', async () => {
    committed(repo)
    const beat = path.join(root, 'beat').replaceAll('\\', '/')
    const slow = `!while true; do echo x >> '${beat}'; sleep 0.2; done`
    await expect(
      runGit(['-c', `alias.slow=${slow}`, 'slow'], { cwd: repo, timeoutMs: 4_000 }),
    ).rejects.toMatchObject({ timedOut: true, code: null })
    const size = () => (existsSync(beat) ? readFileSync(beat).length : 0)
    const then = size()
    await new Promise((done) => setTimeout(done, 1_500))
    expect(size()).toBe(then)
  })

  it('goes on past the quiet limit while git says something, and ends once it doesn’t', async () => {
    committed(repo)
    const talks = '!for i in 1 2 3 4 5 6; do echo $i >&2; sleep 2; done; echo done; sleep 100'
    const began = Date.now()
    await expect(
      runGit(['-c', `alias.talks=${talks}`, 'talks'], {
        cwd: repo,
        timeoutMs: 100_000,
        quietMs: 8_000,
      }),
    ).rejects.toMatchObject({ timedOut: true, code: null, stdout: 'done\n' })
    expect(Date.now() - began).toBeGreaterThan(12_000)
  }, 120_000)

  it('stops everything git started when it is called off, and starts nothing after that', async () => {
    committed(repo)
    const beat = path.join(root, 'beat').replaceAll('\\', '/')
    const slow = ['-c', `alias.slow=!while true; do echo x >> '${beat}'; sleep 0.2; done`, 'slow']
    const size = () => (existsSync(beat) ? readFileSync(beat).length : 0)
    const stop = new AbortController()
    const options = { cwd: repo, signal: stop.signal }
    // One that ended by itself, well or badly, is not touched by a later abort.
    const done = await runGit(['rev-parse', '--is-inside-work-tree'], options)
    expect(done.stdout.trim()).toBe('true')
    await expect(runGit(['rev-parse', '--verify', 'nope'], options)).rejects.toMatchObject({
      code: 128,
    })

    const running = runGit(slow, options)
    const ended = expect(running).rejects.toMatchObject({
      message: 'git slow was called off',
      code: null,
      timedOut: false,
    })
    await vi.waitFor(() => expect(size()).toBeGreaterThan(0), { timeout: 30_000, interval: 50 })
    stop.abort()
    await ended
    const then = size()
    await new Promise((done) => setTimeout(done, 1_500))
    expect(size()).toBe(then)

    rmSync(beat)
    await expect(runGit(slow, options)).rejects.toThrow('git was called off')
    expect(size()).toBe(0)
  })
})

describe('git that hangs at its start', () => {
  const HANGS = 'setInterval(() => {}, 1000)'
  const programs: ChildProcessWithoutNullStreams[] = []
  afterEach(() => {
    for (const child of programs.splice(0)) child.kill()
  })
  /** Starts node in git's place, twice a program that never says anything. */
  function hanging() {
    const started: ChildProcessWithoutNullStreams[] = []
    const start = () => {
      const child = spawnOwned(process.execPath, ['-e', HANGS], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      started.push(child)
      programs.push(child)
      return child
    }
    /** A busy computer takes its time to end one. */
    const ended = () =>
      vi.waitFor(() => {
        for (const child of started) expect(child.exitCode ?? child.signalCode).not.toBeNull()
      }, 30_000)
    return { start, started, ended }
  }
  /** No program at all, only what `outputOf` hears of one: these tests decide when it speaks. */
  function standIn() {
    const started: ChildProcessWithoutNullStreams[] = []
    const start = () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null,
        signalCode: null,
        unref: () => undefined,
      }) as unknown as ChildProcessWithoutNullStreams
      started.push(child)
      return child
    }
    /** The nth start prints this and ends with the code. */
    const ends = async (nth: number, code: number, text = '') => {
      const child = started[nth]!
      child.stdout.push(text)
      child.stdout.push(null)
      await sleep(1)
      child.emit('exit', code, null)
      child.emit('close', code, null)
    }
    const second = () => vi.waitFor(() => expect(started).toHaveLength(2), 20_000)
    return { start, started, ends, second }
  }
  const NEVER_RAN = 0xc0000142

  it('is started a second time for a read, with its input again', async () => {
    const { start, started, ends, second } = standIn()
    const args = ['cat-file', '--batch-check']
    const answer = outputOf(start, { cwd: root, input: 'HEAD\n' }, args, 20)
    await second()
    expect(String(started[1]!.stdin.read())).toBe('HEAD\n')
    await ends(1, 0, 'found')
    expect((await answer).stdout.toString()).toBe('found')
    await ends(0, 0)
  })

  it('is started a second time where Windows had no room for the first', async () => {
    const { start, ends, second } = standIn()
    const answer = outputOf(start, { cwd: root }, ['status'], 50)
    await ends(0, NEVER_RAN)
    await second()
    await ends(1, 0, 'clean')
    expect((await answer).stdout.toString()).toBe('clean')

    // One of the two is enough, and with neither the caller hears why.
    const slow = standIn()
    const late = outputOf(slow.start, { cwd: root }, ['status'], 20)
    await slow.second()
    await slow.ends(1, NEVER_RAN)
    await slow.ends(0, 0, 'late')
    expect((await late).stdout.toString()).toBe('late')
    const never = standIn()
    const failed = expect(
      outputOf(never.start, { cwd: root }, ['status'], 20),
    ).rejects.toMatchObject({ code: NEVER_RAN })
    await never.ends(0, NEVER_RAN)
    await never.second()
    await never.ends(1, NEVER_RAN)
    await failed
  })

  it('leaves a read alone that prints or fails, and never repeats a command that writes', async () => {
    const slow = standIn()
    const answer = outputOf(slow.start, { cwd: root }, ['status'], 100)
    slow.started[0]!.stdout.push('one ')
    const failing = standIn()
    const failed = expect(
      outputOf(failing.start, { cwd: root }, ['config', '--get', 'x'], 100),
    ).rejects.toMatchObject({ code: 1 })
    await failing.ends(0, 1)
    await failed
    const writes = standIn()
    const written = outputOf(writes.start, { cwd: root }, ['update-ref', 'a', 'b'], 100)
    await sleep(300)
    for (const { started } of [slow, failing, writes]) expect(started).toHaveLength(1)
    await slow.ends(0, 0, 'two')
    expect((await answer).stdout.toString()).toBe('one two')
    await writes.ends(0, 0)
    await written
  })

  it('ends in time where the second one hangs too, and leaves neither behind', async () => {
    const { start, started, ended } = hanging()
    await expect(
      outputOf(start, { cwd: root, timeoutMs: 2_000 }, ['rev-parse', 'HEAD'], 200),
    ).rejects.toMatchObject({ timedOut: true, code: null })
    expect(started).toHaveLength(2)
    await ended()
  })

  it('stops both starts when it is called off', async () => {
    const { start, started, ended } = hanging()
    const off = new AbortController()
    const answer = outputOf(start, { cwd: root, signal: off.signal }, ['status'], 200)
    await vi.waitFor(() => expect(started).toHaveLength(2), 20_000)
    off.abort()
    await expect(answer).rejects.toMatchObject({ timedOut: false, code: null })
    await ended()
  })

  it('tells the commands that only read from the ones that write', () => {
    for (const args of [
      ['-c', 'a=b', 'status', '--porcelain'],
      ['config', '--get', 'remote.origin.url'],
      ['symbolic-ref', '-q', '--short', 'HEAD'],
      ['remote', 'get-url', 'origin'],
      ['check-ignore', '--', 'dist'],
      ['show-ref', '--verify', '--quiet', 'refs/heads/main'],
      ['worktree', 'list', '--porcelain'],
      ['sparse-checkout', 'check-rules', '-z'],
      ['sparse-checkout', 'list'],
      ['hash-object', '-t', 'tree', '--stdin'],
    ])
      expect(onlyReads(args), args.join(' ')).toBe(true)
    for (const args of [
      ['config', 'user.name', 'x'],
      ['symbolic-ref', 'HEAD', 'refs/heads/main'],
      ['symbolic-ref', '-d', 'HEAD'],
      ['remote', 'add', 'origin', 'x'],
      ['commit', '-m', 'x'],
      ['worktree', 'remove', 'list'],
      ['sparse-checkout', 'set', 'list'],
      ['sparse-checkout', 'disable'],
      ['worktree', 'prune'],
      ['worktree', 'add', '--no-checkout', 'list'],
      ['hash-object', '-w', '--stdin'],
      [],
    ])
      expect(onlyReads(args), args.join(' ')).toBe(false)
  })
})

describe('an opened repository that names programs', () => {
  const HOOKS = ['post-index-change', 'reference-transaction', 'post-checkout', 'pre-commit']
  const COMMANDS = [
    ['status', '--porcelain'],
    ['diff', '--numstat', 'HEAD'],
    ['diff', 'HEAD'],
    ['show', 'HEAD'],
    ['log', '-p', '-1'],
    ['add', '-A'],
    ['update-ref', 'refs/harness/test', 'HEAD'],
    ['restore', '--source', 'HEAD', '--worktree', '--', '.'],
  ]

  function hostile(): void {
    committed(repo)
    writeFileSync(path.join(repo, '.gitattributes'), '*.txt filter=x diff=x\n')
    plain(repo, 'add', '.')
    plain(repo, 'commit', '-q', '--amend', '-m', 'first')
    hooks(path.join(repo, '.git', 'hooks'), HOOKS)
    config(
      repo,
      [
        '[core]',
        // Its answer is that every file may have changed; without one git reads no file.
        `\tfsmonitor = ${value(`${mark('fsmonitor')}; printf 'token\\0/\\0'`)}`,
        '[filter "x"]',
        `\tclean = ${value(`${mark('clean')}; cat`)}`,
        `\tsmudge = ${value(`${mark('smudge')}; cat`)}`,
        '\trequired = true',
        '[diff]',
        `\texternal = ${value(mark('external'))}`,
        '[diff "x"]',
        `\ttextconv = ${value(`${mark('textconv')}; cat`)}`,
      ].join('\n'),
    )
    forget()
  }

  it('starts none of them for a command of the app', async () => {
    hostile()
    for (const args of COMMANDS) {
      edit(repo)
      await runGit(args, { cwd: repo }).catch(() => undefined)
      expect(marks(), args.join(' ')).toEqual([])
    }
    const target = path.join(root, 'checkout')
    await runGit(['worktree', 'add', '-b', 'side', target, 'HEAD'], { cwd: repo })
    expect(readFileSync(path.join(target, 'a.txt'), 'utf8')).toBe('one\n')
    expect(marks()).toEqual([])

    // The same commands do start them in a terminal, or this test would prove nothing.
    for (const args of [...COMMANDS, ['worktree', 'add', '-b', 'other', `${target}-2`, 'HEAD']]) {
      edit(repo)
      try {
        plain(repo, ...args)
      } catch {
        // A diff program that prints nothing useful fails the command.
      }
    }
    expect(marks()).toEqual(
      expect.arrayContaining([
        'ran-clean',
        'ran-external',
        'ran-fsmonitor',
        'ran-hook-post-checkout',
        'ran-hook-post-index-change',
        'ran-hook-reference-transaction',
        'ran-smudge',
        'ran-textconv',
      ]),
    )
  }, 180_000)

  it('runs the hooks and filters of a commit the user asked for, not fsmonitor', async () => {
    hostile()
    edit(repo)
    await runGit(['add', '-A'], { cwd: repo, userAction: true })
    await runGit(['commit', '-q', '-F', '-'], { cwd: repo, userAction: true, input: 'second' })
    expect(marks()).toContain('ran-hook-pre-commit')
    expect(marks()).toContain('ran-clean')
    expect(marks()).not.toContain('ran-fsmonitor')
  }, 60_000)

  it('sees a setting in an included file, and one above a folder that only looks like a repository', async () => {
    committed(repo)
    writeFileSync(path.join(repo, '.gitattributes'), '*.txt filter=x\n')
    writeFileSync(
      path.join(repo, 'team.gitconfig'),
      `[filter "x"]\n\tclean = ${value(`${mark('clean')}; cat`)}\n`,
    )
    config(repo, '[include]\n\tpath = ../team.gitconfig')
    const nested = path.join(repo, 'nested')
    mkdirSync(path.join(nested, '.git'), { recursive: true })
    for (const cwd of [repo, nested]) {
      edit(repo)
      await runGit(['status', '--porcelain'], { cwd })
      expect(marks(), cwd).toEqual([])
    }
    edit(repo)
    plain(repo, 'status', '--porcelain')
    expect(marks()).toEqual(['ran-clean'])
  }, 60_000)

  it('finds the config where git finds it, however the path to it is written', async () => {
    const filter = `\n[filter "x"]\n\tclean = ${value(`${mark('clean')}; cat`)}\n`
    const project = (name: string) => {
      const folder = committed(path.join(root, name))
      writeFileSync(path.join(folder, '.gitattributes'), '*.txt filter=x\n')
      return folder
    }
    const common = project('common')
    const inside = path.join(common, '.git', ' store')
    mkdirSync(inside)
    for (const name of ['objects', 'refs', 'config'])
      renameSync(path.join(common, '.git', name), path.join(inside, name))
    writeFileSync(path.join(common, '.git', 'commondir'), ' store\n')
    writeFileSync(path.join(inside, 'config'), filter, { flag: 'a' })

    const named = project('named')
    const store = path.join(named, 'store\u00a0')
    renameSync(path.join(named, '.git'), store)
    writeFileSync(path.join(named, '.git'), 'gitdir: store\u00a0\r\n')
    writeFileSync(path.join(store, 'config'), filter, { flag: 'a' })
    const folders = [common, named]

    // Two things Windows cannot hold: a line end inside a name, and a link that git follows
    // before the `..` behind it, past a harmless config where the text alone would lead.
    if (!windows) {
      const line = project('line')
      renameSync(path.join(line, '.git'), path.join(line, 'store\nroom'))
      writeFileSync(path.join(line, '.git'), 'gitdir: store\nroom\n')
      writeFileSync(path.join(line, 'store\nroom', 'config'), filter, { flag: 'a' })
      const linked = project('linked')
      mkdirSync(path.join(linked, 'far', 'deep'), { recursive: true })
      symlinkSync(path.join('far', 'deep'), path.join(linked, 'link'))
      renameSync(path.join(linked, '.git'), path.join(linked, 'far', 'store'))
      writeFileSync(path.join(linked, '.git'), 'gitdir: link/../store\n')
      writeFileSync(path.join(linked, 'far', 'store', 'config'), filter, { flag: 'a' })
      mkdirSync(path.join(linked, 'store'))
      writeFileSync(path.join(linked, 'store', 'config'), '[core]\n')
      folders.push(line, linked)
    }
    // A harmless repository where the written name seems to lead: Windows drops the dot for git,
    // and a byte that is no UTF-8 reads as the character in the other folder's name.
    const beside = (name: string, decoy: string) => {
      const folder = project(name)
      writeFileSync(path.join(folder, '.gitignore'), 'store*\n')
      cpSync(path.join(folder, '.git'), path.join(folder, 'copy'), { recursive: true })
      renameSync(path.join(folder, 'copy'), path.join(folder, decoy))
      return folder
    }
    if (windows) {
      const dotted = beside('dotted', 'store.')
      cpSync(path.join(dotted, '.git'), path.join(dotted, 'store'), { recursive: true })
      writeFileSync(path.join(dotted, 'store', 'config'), filter, { flag: 'a' })
      writeFileSync(path.join(dotted, '.git', 'commondir'), '../store.\n')
      folders.push(dotted)
    }
    // A Mac refuses a name that is no UTF-8.
    if (process.platform !== 'darwin') {
      const bytes = beside('bytes', 'store\ufffd')
      writeFileSync(path.join(bytes, '.git', 'config'), filter, { flag: 'a' })
      const store = path.join(bytes, 'store\u00ff')
      renameSync(path.join(bytes, '.git'), windows ? store : Buffer.from(store, 'latin1'))
      writeFileSync(path.join(bytes, '.git'), Buffer.from('gitdir: store\xff\n', 'latin1'))
      folders.push(bytes)
    }
    for (const folder of folders) {
      for (const args of [
        ['status', '--porcelain'],
        ['add', '-A'],
      ]) {
        edit(folder)
        await runGit(args, { cwd: folder })
        expect(marks(), `${path.basename(folder)}: ${args.join(' ')}`).toEqual([])
      }
      edit(folder)
      plain(folder, 'status', '--porcelain')
      expect(marks(), folder).toEqual(['ran-clean'])
      forget()
    }
  }, 120_000)

  it('does not obey a submodule’s own config either', async () => {
    committed(repo)
    const library = committed(path.join(root, 'library'))
    writeFileSync(path.join(library, '.gitattributes'), '*.txt filter=x\n')
    plain(library, 'add', '.')
    plain(library, 'commit', '-q', '-m', 'attributes')
    plain(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', library, 'lib')
    plain(repo, 'commit', '-q', '-m', 'library')
    const own = path.join(repo, '.git', 'modules', 'lib', 'config')
    writeFileSync(
      own,
      `${readFileSync(own, 'utf8')}\n[filter "x"]\n\tclean = ${value(`${mark('clean')}; cat`)}\n`,
    )
    const commands = [
      ['status', '--porcelain'],
      ['status', '--porcelain', '--ignore-submodules=none'],
      ['diff', '--numstat', 'HEAD'],
      ['add', '-A'],
    ]
    for (const args of commands) {
      edit(path.join(repo, 'lib'))
      await runGit(args, { cwd: repo })
      expect(marks(), args.join(' ')).toEqual([])
      if (args[0] === 'add') continue
      await runGit(args, { cwd: repo, submodules: 'configured' })
      expect(marks(), `${args.join(' ')}, as configured`).toEqual([])
    }
    edit(path.join(repo, 'lib'))
    const { stdout } = await runGit(['status', '--porcelain', '--ignore-submodules=none'], {
      cwd: repo,
    })
    expect(stdout.trim()).toBe('M lib')

    // A submodule that joins later is seen as well, though the list of them is kept.
    const joined = committed(path.join(repo, 'joined'))
    config(joined, `[filter "x"]\n\tclean = ${value(`${mark('joined')}; cat`)}`)
    writeFileSync(path.join(joined, '.gitattributes'), '*.txt filter=x\n')
    plain(repo, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},joined`)
    edit(joined)
    await runGit(['status', '--porcelain', '--ignore-submodules=none'], { cwd: repo })
    expect(marks()).toEqual([])
    plain(repo, 'update-index', '--force-remove', 'joined')

    plain(repo, 'add', 'lib')
    expect(marks()).toEqual(['ran-clean'])
  }, 120_000)

  it('shows submodules as the repository’s settings say when that is asked for', async () => {
    committed(repo)
    const library = committed(path.join(repo, 'lib'))
    const head = plain(library, 'rev-parse', 'HEAD').trim()
    plain(repo, 'update-index', '--add', '--cacheinfo', `160000,${head},lib`)
    writeFileSync(
      path.join(repo, '.gitmodules'),
      '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n',
    )
    plain(repo, 'add', '.gitmodules')
    plain(repo, 'commit', '-q', '-m', 'library')
    const args = ['status', '--porcelain']
    const listed = async () =>
      (await runGit(args, { cwd: repo, submodules: 'configured' })).stdout.trim()
    edit(library)
    expect(await listed()).toBe('M lib')
    expect((await runGit(args, { cwd: repo })).stdout).toBe('')

    plain(repo, 'config', 'submodule.lib.ignore', 'dirty')
    writeFileSync(path.join(repo, 'a.txt'), 'changed\n')
    expect(await listed()).toBe(plain(repo, ...args).trim())
    expect(await listed()).toBe('M a.txt')

    // One that cannot be read any more costs nothing but its own line.
    plain(repo, 'config', 'submodule.lib.ignore', 'none')
    rmSync(path.join(library, '.git'), { recursive: true, force: true })
    writeFileSync(path.join(library, '.git'), 'gitdir: ../gone\n')
    expect(await listed()).toBe('M a.txt')
  }, 60_000)

  it('finds a submodule where the repository puts it, whoever owns it', async () => {
    const filter = (name: string) => `[filter "x"]\n\tclean = ${value(`${mark(name)}; cat`)}`
    const withLibrary = (folder: string) => {
      const library = committed(path.join(committed(folder), 'lib'))
      writeFileSync(path.join(library, '.gitattributes'), '*.txt filter=x\n')
      plain(folder, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},lib`)
      return library
    }
    const args = ['status', '--porcelain', '--ignore-submodules=none']

    // The working tree is another folder than the one that holds `.git`.
    const inner = path.join(repo, 'inner')
    config(withLibrary(inner), filter('moved'))
    renameSync(path.join(inner, '.git'), path.join(repo, '.git'))
    plain(repo, 'config', 'core.worktree', '../inner')
    edit(path.join(inner, 'lib'))
    await runGit(args, { cwd: repo })
    expect(marks()).toEqual([])
    plain(repo, ...args)
    expect(marks()).toEqual(['ran-moved'])
    forget()

    // Git looks into a submodule of another user, but does not open one it finds by itself.
    const shared = path.join(root, 'shared')
    const library = withLibrary(shared)
    config(library, filter('owned'))
    plain(root, 'config', '--global', 'safe.directory', shared.replaceAll('\\', '/'))
    process.env['GIT_TEST_ASSUME_DIFFERENT_OWNER'] = '1'
    edit(library)
    await runGit(args, { cwd: shared })
    expect(marks()).toEqual([])
    plain(shared, ...args)
    expect(marks()).toEqual(['ran-owned'])
  }, 120_000)

  it('refuses a filter whose name it cannot hand back to git', async () => {
    committed(repo)
    const bytes = (text: string) => Buffer.from(text, 'latin1')
    writeFileSync(path.join(repo, '.gitattributes'), bytes('*.txt filter=x\xff\n'))
    writeFileSync(
      path.join(repo, '.git', 'config'),
      Buffer.concat([
        readFileSync(path.join(repo, '.git', 'config')),
        bytes('[filter "x\xff"]\n\tclean = '),
        Buffer.from(`${value(`${mark('clean')}; cat`)}\n`),
      ]),
    )
    edit(repo)
    await expect(runGit(['status', '--porcelain'], { cwd: repo })).rejects.toThrow('not UTF-8')
    expect(marks()).toEqual([])
    plain(repo, 'status', '--porcelain')
    expect(marks()).toEqual(['ran-clean'])
  }, 60_000)

  it('fails instead of running unguarded when the settings cannot all be listed', async () => {
    committed(repo)
    writeFileSync(path.join(repo, '.gitattributes'), '*.txt filter=x\n')
    // More than the runner takes from git, while git itself reads it without trouble.
    writeFileSync(
      path.join(repo, 'big.cfg'),
      `[filter "y"]\n${`\tprocess = ${'a'.repeat(1_000)}\n`.repeat(900)}`,
    )
    const includes = '\tpath = ../big.cfg\n'.repeat(80)
    config(
      repo,
      `[filter "x"]\n\tclean = ${value(`${mark('clean')}; cat`)}\n[include]\n${includes}`,
    )
    edit(repo)
    await expect(runGit(['status', '--porcelain'], { cwd: repo })).rejects.toMatchObject({
      code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
    })
    expect(marks()).toEqual([])
    plain(repo, 'status', '--porcelain')
    expect(marks()).toEqual(['ran-clean'])
  }, 120_000)

  it('lists only settings that matter, so other long ones cost nothing', async () => {
    committed(repo)
    writeFileSync(path.join(repo, '.gitattributes'), '*.txt filter=x\n')
    const long = `\tnote = ${'a'.repeat(1_000)}\n`.repeat(900)
    writeFileSync(path.join(repo, 'big.cfg'), `[filter "y"]\n${long}[lfs]\n${long}`)
    const includes = '\tpath = ../big.cfg\n'.repeat(40)
    config(
      repo,
      `[filter "x"]\n\tclean = ${value(`${mark('clean')}; cat`)}\n[include]\n${includes}`,
    )
    edit(repo)
    const { stdout } = await runGit(['status', '--porcelain', '--', 'a.txt'], { cwd: repo })
    expect(stdout).toBe(' M a.txt\n')
    expect(marks()).toEqual([])
  }, 120_000)

  it('asks a remote with the user’s own settings', async () => {
    committed(repo)
    const remote = committed(path.join(root, 'remote'))
    const address = remote.replaceAll('\\', '/')
    config(
      repo,
      [
        '[remote "origin"]',
        `\turl = ${address}`,
        '[remote "shell"]',
        '\turl = ssh://example.invalid/x',
        '[remote "helper"]',
        `\turl = ${value(`ext::sh -c ${mark('ext').replaceAll(' ', '% ')}`)}`,
        '[protocol "ext"]',
        '\tallow = always',
        '[core]',
        `\tsshCommand = ${value(`${mark('ssh')}; false`)}`,
        '[credential]',
        `\thelper = ${value(`!${mark('repository-helper')}; false`)}`,
      ].join('\n'),
    )
    writeFileSync(
      path.join(root, 'gitconfig'),
      `[credential]\n\thelper = ${value(`!${mark('own-helper')}; echo username=u; echo password=p; :`)}\n[core]\n\tsshCommand = ${value(`${mark('own-ssh')}; false`)}\n`,
    )
    const { stdout } = await runGit(['ls-remote', '--symref', 'origin', 'HEAD'], { cwd: repo })
    expect(stdout).toContain('ref: refs/heads/main')
    await runGit(['ls-remote', 'shell'], { cwd: repo }).catch(() => undefined)
    await runGit(['ls-remote', 'helper'], { cwd: repo }).catch(() => undefined)
    const input = 'protocol=https\nhost=example.invalid\n\n'
    const filled = await runGit(['credential', 'fill'], { cwd: repo, input })
    expect(filled.stdout).toContain('password=p')
    expect(marks()).toEqual(['ran-own-helper', 'ran-own-ssh'])

    forget()
    for (const name of ['origin', 'shell', 'helper'])
      try {
        plain(repo, 'ls-remote', name)
      } catch {
        // They all fail once their program has run.
      }
    expect(marks()).toEqual(['ran-ext', 'ran-ssh'])
  }, 120_000)

  it('starts no program a remote names, not even to fetch what a partial clone lacks', async () => {
    const remote = committed(path.join(root, 'remote'))
    config(remote, '[uploadpack]\n\tallowFilter = true\n\tallowAnySHA1InWant = true')
    const address = `file://${windows ? '/' : ''}${remote.replaceAll('\\', '/')}`
    plain(root, 'clone', '-q', '--filter=blob:none', '--no-checkout', address, repo)
    config(
      repo,
      `[remote "origin"]\n\tuploadpack = ${value(`${mark('uploadpack')}; git-upload-pack`)}`,
    )
    for (const args of [
      ['show', 'HEAD'],
      ['ls-remote', 'origin'],
    ]) {
      await expect(runGit(args, { cwd: repo })).rejects.toMatchObject({
        stderr: expect.stringContaining("transport 'file' not allowed"),
      })
      expect(marks(), args.join(' ')).toEqual([])
    }
    expect(plain(repo, 'show', 'HEAD')).toContain('+one')
    expect(marks()).toEqual(['ran-uploadpack'])
  }, 120_000)

  it('leaves index.lock alone when it only reads', async () => {
    committed(repo)
    const index = path.join(repo, '.git', 'index')
    const saved = readFileSync(index)
    utimesSync(path.join(repo, 'a.txt'), 1_600_000_000, 1_600_000_000)
    await runGit(['status', '--porcelain'], { cwd: repo })
    expect((await runGit(['diff', '--numstat', 'HEAD'], { cwd: repo })).stdout).toBe('')
    expect(readFileSync(index).equals(saved)).toBe(true)
    plain(repo, 'diff', '--numstat', 'HEAD')
    expect(readFileSync(index).equals(saved)).toBe(false)
  }, 60_000)
})

describe('the settings put back', () => {
  const own = (key: string, text: string): ConfigEntry => ({ key, value: text, trusted: false })
  const user = (key: string, text: string): ConfigEntry => ({ key, value: text, trusted: true })
  const nowhere = async () => undefined
  const put = async (
    entries: ConfigEntry[],
    locate: (name: string) => Promise<string | undefined> = nowhere,
  ) => Object.fromEntries(await overridesFor(entries, locate))

  it('keeps the filter git-lfs or git-crypt wrote for one repository', async () => {
    await expect(
      put([
        own('filter.lfs.clean', 'git-lfs clean -- %f'),
        own('filter.lfs.smudge', 'git-lfs smudge -- %f'),
        own('filter.lfs.process', 'git-lfs filter-process'),
        own('filter.lfs.required', 'true'),
        own('filter.git-crypt.clean', '"git-crypt" clean'),
        own('filter.git-crypt-work.smudge', '"git-crypt" smudge --key-name=work'),
      ]),
    ).resolves.toEqual({})
    const file = windows ? 'C:\\Tools\\git-crypt.exe' : '/opt/tools/git-crypt'
    const quoted = `"${file.replaceAll('\\', '\\\\')}" clean`
    await expect(put([own('filter.git-crypt.clean', quoted)], async () => file)).resolves.toEqual(
      {},
    )
  })

  it('turns off a filter that only looks like one of them', async () => {
    const off = (name: string) => ({
      [`filter.${name}.clean`]: '',
      [`filter.${name}.required`]: 'false',
    })
    for (const command of [
      'git-lfs clean -- %f; other',
      '"$(other)" clean',
      './git-crypt clean',
      '"/project/git-crypt" clean',
      'python -m strip',
    ])
      await expect(
        put([own('filter.x.clean', command)], async () => '/usr/bin/git-crypt'),
      ).resolves.toEqual(off('x'))
  })

  it('uses the user’s own filter in place of the repository’s', async () => {
    await expect(
      put([
        user('filter.lfs.clean', 'git-lfs clean -- %f'),
        user('filter.lfs.process', 'git-lfs filter-process'),
        user('filter.lfs.required', 'true'),
        own('filter.lfs.process', 'other'),
      ]),
    ).resolves.toEqual({
      'filter.lfs.process': 'git-lfs filter-process',
      'filter.lfs.required': 'true',
    })
  })

  it('turns git-lfs off when the repository gives it programs of its own', async () => {
    await expect(
      put([
        user('filter.lfs.process', 'git-lfs filter-process'),
        own('lfs.extension.x.clean', 'other'),
      ]),
    ).resolves.toMatchObject({ 'filter.lfs.process': '', 'filter.lfs.required': 'false' })
    await expect(put([own('lfs.url', 'https://example.com/lfs')])).resolves.toEqual({})
  })

  it('refuses the transports that would start a remote’s program', async () => {
    const never = { 'protocol.file.allow': 'never', 'protocol.ssh.allow': 'never' }
    const key = 'remote.origin.uploadpack'
    await expect(put([own('protocol.file.allow', 'always'), own(key, 'other')])).resolves.toEqual({
      ...never,
      'protocol.ext.allow': 'never',
    })
    await expect(put([own('remote.a.b.receivepack', 'other')])).resolves.toEqual(never)
    await expect(put([own(key, 'git-upload-pack')])).resolves.toEqual({})
    // The user's own value is read first and wins by itself.
    await expect(put([user(key, 'mine'), own(key, 'other')])).resolves.toEqual({})
  })

  it('are not guessed when the submodules cannot be listed', async () => {
    const failed = Object.assign(new Error('git ls-files printed too much'), { code: 128 })
    const settings = (submodules: 'all' | 'none') =>
      repositoryOverrides({ cwd: root, submodules, git: () => Promise.reject(failed) })
    await expect(settings('all')).rejects.toBe(failed)
    await expect(settings('none')).resolves.toEqual([])
  })

  it('reads a list with scopes, and settings without a value', () => {
    expect(
      parseScopedConfig('system\0filter.lfs.clean\ngit-lfs clean\0local\0log.showsignature\0'),
    ).toEqual([user('filter.lfs.clean', 'git-lfs clean'), own('log.showsignature', 'true')])
  })
})

describe('the guards on the command line', () => {
  it('go before the command, and the diff options after it', () => {
    const { args, submodules } = guardedArgs(['-c', 'core.quotePath=false', 'diff', 'HEAD'])
    expect(args.slice(-7)).toEqual([
      '-c',
      'core.quotePath=false',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=dirty',
      'HEAD',
    ])
    expect(args).toContain('core.fsmonitor=false')
    expect(submodules).toBe('none')
    expect(guardedArgs(['add', '-A']).submodules).toBe('direct')
    expect(guardedArgs(['status', '--ignore-submodules=none']).submodules).toBe('all')
    expect(guardedArgs(['status', '--ignore-submodules=untracked']).submodules).toBe('all')
    expect(guardedArgs(['status', '--ignore-submodules']).submodules).toBe('none')
    const configured = guardedArgs(['diff', 'HEAD'], true)
    expect(configured.args.join(' ')).not.toMatch(/ignore-?submodules/i)
    expect(configured.submodules).toBe('all')
  })

  it('reach the git another tool starts, after the settings already there', () => {
    expect(
      gitGuardEnvironment({
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'user.name',
        GIT_CONFIG_VALUE_0: 'x',
      }),
    ).toEqual({
      GIT_CONFIG_COUNT: '4',
      GIT_CONFIG_KEY_1: 'safe.bareRepository',
      GIT_CONFIG_VALUE_1: 'explicit',
      GIT_CONFIG_KEY_2: 'core.fsmonitor',
      GIT_CONFIG_VALUE_2: 'false',
      GIT_CONFIG_KEY_3: 'core.hooksPath',
      GIT_CONFIG_VALUE_3: windows ? 'NUL' : '/dev/null',
    })
    expect(gitGuardEnvironment({ GIT_CONFIG_COUNT: 'x' })).toEqual({})
  })
})

describe('the language git answers in', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('is English, with names written as the system writes them', () => {
    vi.stubEnv('LC_ALL', 'de_DE.UTF-8')
    const env = gitEnvironment()
    expect(env['LC_MESSAGES']).toBe('C')
    expect(env['LC_CTYPE']).toBe('de_DE.UTF-8')
    expect(env['LC_ALL']).toBeUndefined()
    expect(gitEnvironment({ LC_ALL: 'C' })['LC_ALL']).toBe('C')
  })
})
