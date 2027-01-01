import { spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { HIDDEN_CONSOLE } from '@harness/proc/own-environment'
import { systemProgram } from '@harness/proc/locate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  agentStarts,
  HiddenConsoles,
  HIDDEN_CONSOLES_SCRIPT,
  hideConsolesOfAgents,
} from './hidden-consoles.js'

const script = vi.hoisted(() => ({ start: vi.fn() }))
vi.mock('./windows-script.js', () => ({
  startWindowsScript: script.start,
  writeWindowsScript: () => 'helper.ps1',
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function helper() {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams
  return Object.assign(child, {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  })
}

describe('the helper that hides the console windows of agents', () => {
  it('is started with the first agent only, and again once it ended', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const started: ReturnType<typeof helper>[] = []
    const consoles = new HiddenConsoles(() => {
      started.push(helper())
      return started.at(-1)!
    })
    expect(started).toHaveLength(0)
    consoles.agentStarts()
    consoles.agentStarts()
    expect(started).toHaveLength(1)
    started[0]!.stdout.write('ready\n')
    await new Promise((resolve) => setImmediate(resolve))
    started[0]!.emit('close', 1)
    expect(said).toHaveBeenCalledOnce()
    consoles.agentStarts()
    expect(started).toHaveLength(2)
  })

  it('is not asked for again where it cannot run, and never stops an agent', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const ends = vi.fn(helper)
    const ended = new HiddenConsoles(ends)
    ended.agentStarts()
    ends.mock.results[0]!.value.emit('close', 1)
    ended.agentStarts()
    expect(ends).toHaveBeenCalledOnce()
    const fails = vi.fn(() => {
      throw new Error('not allowed')
    })
    const failed = new HiddenConsoles(fails)
    failed.agentStarts()
    failed.agentStarts()
    expect(fails).toHaveBeenCalledOnce()
  })

  it('comes back by itself when an agent ended it, but not when it cannot stay', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const start = vi.fn(helper)
    new HiddenConsoles(start).agentStarts()
    const works = (index: number) => start.mock.results[index]!.value.stdout.emit('data', 'ready')
    const ends = (index: number) => start.mock.results[index]!.value.emit('close', 1)
    works(0)
    await vi.advanceTimersByTimeAsync(3_600_000)
    ends(0)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(start).toHaveBeenCalledTimes(2)
    works(1)
    await vi.advanceTimersByTimeAsync(5_000)
    ends(1)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(start).toHaveBeenCalledTimes(2)
  })

  it('lets a server without the desktop app end beside it', () => {
    const child = helper()
    const held = [child, child.stdin, child.stdout, child.stderr].map((part) => {
      const unref = vi.fn()
      Object.assign(part, { unref })
      return unref
    })
    script.start.mockReturnValue(child)
    const { platform } = process
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      hideConsolesOfAgents('data')
      agentStarts()
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
    }
    expect(held.map((unref) => unref.mock.calls.length)).toEqual([1, 1, 1, 1])
  })

  it('is there for every kind of server that runs agents', () => {
    const starts = readdirSync(import.meta.dirname).filter((file) => {
      if (!/^[\w-]+\.ts$/.test(file) || file === 'server.ts') return false
      const code = readFileSync(path.join(import.meta.dirname, file), 'utf8')
      return (
        /\bstartServer\(|\bnew Orchestrator\(/.test(code) && !/hideConsolesOfAgents\(/.test(code)
      )
    })
    expect(starts, 'call hideConsolesOfAgents before the first agent can start').toEqual([])
  })

  it('looks for the variable that the app gives what it starts', () => {
    expect(HIDDEN_CONSOLES_SCRIPT).toContain(`"${HIDDEN_CONSOLE}="`)
    // The here-string of the script ends at a line that starts like this.
    expect(HIDDEN_CONSOLES_SCRIPT.match(/^'@/gm)).toHaveLength(1)
  })
})

/**
 * The windows themselves. GitHub's runners only: the runner is told to use the console host of
 * Windows, as in packages/proc/src/console-windows.test.ts, and nobody sits in front of it.
 */
describe.runIf(process.platform === 'win32' && process.env['GITHUB_ACTIONS'] === 'true')(
  'a console that opens behind a detached program of an agent',
  () => {
    const root = path.resolve(import.meta.dirname, '../../..')
    const node = [process.execPath, '--experimental-strip-types', '--no-warnings']
    let folder: string
    let probe: string
    const file = (name: string) => path.join(folder, name)
    const source = (name: string) => JSON.stringify(pathToFileURL(path.join(root, name)).href)

    beforeEach(() => {
      for (const part of ['DelegationConsole', 'DelegationTerminal']) {
        const set = ['HKCU\\Console\\%%Startup', '/v', part, '/t', 'REG_SZ', '/f', '/d']
        const host = '{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}'
        spawnSync(systemProgram('reg'), ['add', ...set, host], { windowsHide: true })
      }
      folder = mkdtempSync(path.join(tmpdir(), 'hidden-consoles-'))
      probe = file('console.exe')
      const built = spawnSync(
        path.join(
          process.env['SystemRoot'] ?? 'C:\\Windows',
          'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
        ),
        ['/nologo', `/out:${probe}`, path.join(root, 'tools', 'scripts', 'console-windows.cs')],
        { encoding: 'utf8', windowsHide: true },
      )
      expect(built.status, built.stdout).toBe(0)
    })

    afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10 }))

    /** The start of a stand-in for the app: it starts the helper, and waits for files. */
    const app = () => `import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
const typescript = (name) => name.replace(/^(\\.\\/.*)\\.js$/, '$1.ts')
registerHooks({
  resolve: (name, context, next) => next(context.parentURL?.endsWith('.ts') ? typescript(name) : name, context),
})
const { startHiddenConsoles } = await import(${source('apps/server/src/hidden-consoles.ts')})
const { spawnCli } = await import(${source('packages/proc/src/cli.ts')})
const started = async () => {
  const helper = startHiddenConsoles(${JSON.stringify(folder)})
  helper.stderr.pipe(process.stderr)
  await new Promise((resolve) => helper.stdout.once('data', resolve))
  return helper
}
const until = Date.now() + 100_000
const written = async (...notes) => {
  while (!notes.every((note) => existsSync(note)) && Date.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 100))
}
`

    it('loses its window, unless the person asked for it or opened it', () => {
      // An agent's background script, started detached, runs a command.
      writeFileSync(
        file('script.cjs'),
        `require('node:child_process').execFile(${JSON.stringify(probe)}, ['after', '2000', process.argv[2]])`,
      )
      // It also opens programs with a window, and the person a console from each. That window
      // is closed long before the console is done.
      writeFileSync(
        file('agent.cjs'),
        `const { spawn } = require('node:child_process')
const open = (program, args, env) =>
  spawn(program, args, { detached: true, stdio: 'ignore', env: { ...process.env, ...env } }).unref()
const probe = ${JSON.stringify(probe)}
const script = ${JSON.stringify(file('script.cjs'))}
open(process.execPath, [script, ${JSON.stringify(file('agent.txt'))}])
open(process.execPath, [script, ${JSON.stringify(file('asked.txt'))}], { ${HIDDEN_CONSOLE}: '0' })
open(probe, ['tab', '3000', ${JSON.stringify(file('agent-tab.txt'))}])
open(probe, ['window', '8000', probe, 'tab', '12000', ${JSON.stringify(file('person-tab.txt'))}])
open(probe, ['window', '8000', probe, 'after', '30000', ${JSON.stringify(file('person.txt'))}])
`,
      )
      writeFileSync(
        file('app.mjs'),
        `${app()}const first = await started()
spawnCli(process.execPath, [${JSON.stringify(file('agent.cjs'))}])
await written(...${JSON.stringify(['agent', 'asked', 'agent-tab', 'person-tab'].map((name) => file(`${name}.txt`)))})
// The app is started again while the person still works in that console.
first.stdin.end()
await started()
await written(${JSON.stringify(file('person.txt'))})
process.exit(0)
`,
      )
      const ran = spawnSync(
        probe,
        ['desktop', file('windows.txt'), '120000', ...node, file('app.mjs')],
        { encoding: 'utf8', windowsHide: true },
      )
      expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0)
      const note = (name: string) =>
        existsSync(file(name)) ? readFileSync(file(name), 'utf8') : 'not started'
      const notes = ['agent', 'agent-tab', 'asked', 'person-tab', 'person']
      expect(notes.map((name) => `${name}: ${note(`${name}.txt`)}`)).toEqual([
        'agent: a console without a window',
        'agent-tab: a console without a window',
        'asked: a console in a window',
        'person-tab: a console in a window',
        'person: a console in a window',
      ])
    }, 180_000)

    /**
     * On the runner's own desktop, since only a desktop in use has a front: what became of the
     * front while an agent's script ran `count` programs, one after the other.
     */
    function front(kind: 'typing' | 'busy', mode: 'after' | 'grab', count: number): string {
      const notes = Array.from({ length: count }, (_, index) => file(`${mode}-${index}.txt`))
      writeFileSync(
        file('script.cjs'),
        `${JSON.stringify(notes)}.forEach((note, index) => setTimeout(() =>
  require('node:child_process').execFile(${JSON.stringify(probe)}, [${JSON.stringify(mode)}, '1000', note]), index * 400))`,
      )
      writeFileSync(
        file('agent.cjs'),
        `require('node:child_process').spawn(process.execPath, [${JSON.stringify(file('script.cjs'))}], { detached: true, stdio: 'ignore' }).unref()`,
      )
      writeFileSync(
        file('app.mjs'),
        `${app()}await started()
spawnCli(process.execPath, [${JSON.stringify(file('agent.cjs'))}])
await written(...${JSON.stringify(notes)})
await new Promise((resolve) => setTimeout(resolve, 500))
console.log('now')
await new Promise((resolve) => setTimeout(resolve, 1500))
process.exit(0)
`,
      )
      const report = file('front.txt')
      const ran = spawnSync(probe, ['front', report, kind, ...node, file('app.mjs')], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 120_000,
      })
      expect(ran.status, `${ran.stdout}${ran.stderr}`).toBe(0)
      return readFileSync(report, 'utf8')
    }

    it('leaves the front to the window the person types in', ({ skip }) => {
      const opened = front('typing', 'after', 8)
      if (opened === 'no front here') skip('this runner gives no window the front')
      const grabbed = front('typing', 'grab', 1)
      const left = front('busy', 'after', 1)
      console.log(JSON.stringify({ opened, grabbed, left }))
      expect(opened).toMatch(/^\d+ ms away, then in front: the window$/)
      // Measured here: 2 to 8 ms for each of the eight, and 28 to 42 ms when Windows gives it back.
      expect(Number.parseInt(opened)).toBeLessThan(160)
      // A program puts its console in front that has long been hidden.
      expect(grabbed).toMatch(/^\d+ ms away, then in front: the window$/)
      // The window the person left was busy meanwhile. It does not come back later.
      expect(left).toMatch(/then in front: the other window$/)
    }, 180_000)
  },
)
