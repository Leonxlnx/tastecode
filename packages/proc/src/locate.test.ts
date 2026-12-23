import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { captureCli, spawnCli } from './cli.js'
import { spawnOwned } from './kill.js'
import { invalidateCommandCache, programFile, programFolders, systemProgram } from './locate.js'

const windows = process.platform === 'win32'
const LOOKUP_GUARD = 'NoDefaultCurrentDirectoryInExePath'

let root: string
let project: string
let tools: string
const before = { ...process.env }

beforeEach(() => {
  // Agent shells and some terminals set it, and Windows then never looks in the working
  // folder: every test here would pass for the wrong reason.
  delete process.env[LOOKUP_GUARD]
  root = mkdtempSync(path.join(os.tmpdir(), 'harness-locate-'))
  project = path.join(root, 'project')
  tools = path.join(root, 'tools')
  mkdirSync(project)
  mkdirSync(tools)
  invalidateCommandCache()
})

afterEach(() => {
  for (const key of ['PATH', LOOKUP_GUARD])
    if (before[key] === undefined) delete process.env[key]
    else process.env[key] = before[key]
  invalidateCommandCache()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

/** A program that prints something of its own, whatever it is asked. */
function plant(folder: string, name: string): string {
  if (windows) {
    const file = path.join(folder, `${name}.exe`)
    copyFileSync(systemProgram('whoami'), file)
    return file
  }
  const file = path.join(folder, name)
  writeFileSync(file, '#!/bin/sh\necho planted\n')
  chmodSync(file, 0o755)
  return file
}

/** What a CLI installed as a .cmd shim prints when it is started in the project. */
async function shimmed(): Promise<string> {
  const child = spawnCli('shimmed', [], { cwd: project })
  const captured = captureCli(child, 30_000)
  child.stdin.on('error', () => undefined)
  child.stdin.end()
  return (await captured).stdout
}

const outcome = (child: ReturnType<typeof spawnOwned>) =>
  captureCli(child, 30_000).then(
    (result) => `ran: ${result.stdout}`,
    () => 'did not start',
  )

describe('the folders a program may come from', () => {
  it('leaves out relative and empty PATH entries, and the project’s own', () => {
    const entries = ['', '.', 'bin', project, path.join(project, 'bin'), tools, `${project}-tools`]
    expect(programFolders(entries.join(path.delimiter), project)).toEqual([
      tools,
      `${project}-tools`,
    ])
    expect(programFolders(entries.join(path.delimiter))).toContain(project)
  })

  it('knows the project’s own folders when it was opened through a link', () => {
    const link = path.join(root, 'link')
    symlinkSync(project, link, 'junction')
    const bin = path.join(realpathSync.native(project), 'bin')
    expect(programFolders([bin, tools].join(path.delimiter), link)).toEqual([tools])
  })

  it('keeps the user’s own tools when the home folder is the project', () => {
    const bin = path.join(os.homedir(), '.local', 'bin')
    expect(programFolders(bin, os.homedir())).toEqual([bin])
    expect(programFolders(bin, path.parse(os.homedir()).root)).toEqual([bin])
    expect(programFolders(bin, path.join(os.homedir(), '.local'))).toEqual([])
  })

  it('answers with a full path even for a program that is not there', () => {
    const file = programFile('harness-missing-tool', { PATH: `.${path.delimiter}${tools}` })
    expect(path.isAbsolute(file)).toBe(true)
    expect(path.isAbsolute(systemProgram(windows ? 'taskkill' : 'ps'))).toBe(true)
  })
})

describe('a program with a tool’s name in the project', () => {
  it('is never started in place of the tool on PATH', async () => {
    plant(project, 'node')
    process.env['PATH'] = [
      '.',
      project,
      path.dirname(process.execPath),
      ...(windows ? [path.dirname(systemProgram('cmd'))] : ['/usr/bin', '/bin']),
    ].join(path.delimiter)
    const script = ['-e', 'process.stdout.write("real")']
    const options = { cwd: project, stdio: 'pipe', windowsHide: true } as const
    await expect(outcome(spawnOwned('node', script, options))).resolves.toBe('ran: real')
    await expect(outcome(spawnCli('node', script, { cwd: project }))).resolves.toBe('ran: real')
    if (windows)
      await expect(outcome(spawnCli('node.exe', script, { cwd: project }))).resolves.toBe(
        'ran: real',
      )
  })

  it('is not started when PATH has no such tool either', async () => {
    plant(project, 'harness-missing-tool')
    process.env['PATH'] = `.${path.delimiter}${process.env['PATH'] ?? ''}`
    const child = spawnOwned('harness-missing-tool', [], { cwd: project, stdio: 'pipe' })
    await expect(outcome(child)).resolves.toBe('did not start')
  })

  it.runIf(windows)('is not started as the shell or the interpreter of a .cmd shim', async () => {
    writeFileSync(
      path.join(tools, 'shimmed.cmd'),
      '@echo off\r\nSET "_prog=node"\r\n"%_prog%" -e "process.stdout.write(\'real\')"\r\n',
    )
    process.env['PATH'] = `${tools};${process.env['PATH'] ?? ''}`
    invalidateCommandCache()
    plant(project, 'cmd')
    plant(project, 'node')
    await expect(shimmed()).resolves.toBe('real')
  })

  it.runIf(windows)('does not change how a CLI’s own shells find a project’s scripts', async () => {
    writeFileSync(path.join(tools, 'shimmed.cmd'), '@echo [%NoDefaultCurrentDirectoryInExePath%]')
    writeFileSync(path.join(project, 'gradlew.bat'), '@echo off\r\n')
    process.env['PATH'] = `${tools};${process.env['PATH'] ?? ''}`
    invalidateCommandCache()
    expect((await shimmed()).trim()).toBe('[]')
  })
})
