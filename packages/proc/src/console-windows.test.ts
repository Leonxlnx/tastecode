import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { systemProgram } from './locate.js'

/**
 * No black window on Windows. A console program opens a window whenever the program that starts
 * it has no console to hand down. The packaged app has none, so it asks for a hidden one with
 * `windowsHide`; everything an agent starts then shares that. A program started `detached` has
 * no console either, and `windowsHide` does nothing for it: the next console program it starts
 * opens a window, such as the real Python behind the python.exe of a virtual environment.
 */
const root = path.resolve(import.meta.dirname, '../../..')

const SOURCE = /\.[cm]?tsx?$/
const NOT_SHIPPED = /\.(?:test|test-support|bench|d)\.[cm]?tsx?$/
const MODULE = `['"](?:node:)?child_process['"]`
const STARTS = '(?:spawn|exec|execFile)(?:Sync)?|fork'
/** `promisify(execFile)`, or with the module's own name before it. */
const PROMISED = `(?:\\w+\\.)?promisify\\(\\s*(?:\\w+\\.)?(?:${STARTS})\\s*,?\\s*\\)`

/** Starts that say nothing about a window: `file: program`, and why that is right. */
const SHOWN_OR_NOT_WINDOWS = [
  // A terminal with an agent in it, which the person asked for on the crash screen.
  'apps/desktop/src/crash-agent.ts: programFile(command, process.env, directory)',
  // A code editor's own program (never its .cmd), whose window is what was asked for.
  'apps/desktop/src/host/editors.ts: file',
  // Word, Excel or PowerPoint, which open their own window.
  'apps/desktop/src/open-project-file.ts: program',
  // macOS and Linux only.
  'apps/desktop/src/dmg-update.ts: file',
  "apps/desktop/src/dmg-update.ts: '/usr/bin/hdiutil'",
  "apps/desktop/src/dmg-update.ts: '/usr/bin/hdiutil'",
  "apps/desktop/src/host/panel.ts: systemProgram('open')",
  "apps/desktop/src/host/panel.ts: systemProgram('xcrun')",
  "apps/desktop/src/host/sim-input.ts: systemProgram('xcode-select')",
  "apps/desktop/src/host/sim-input.ts: systemProgram('xcrun')",
  'apps/desktop/src/host/sim-input.ts: HELPER',
  'apps/desktop/src/host/tools.ts: shell',
  "apps/desktop/src/macos-haptics.ts: '/usr/bin/osascript'",
  "apps/desktop/src/performance-memory.ts: '/usr/bin/footprint'",
  "packages/proc/src/desktop-path.ts: '/usr/bin/defaults'",
  "packages/proc/src/kill.ts: systemProgram('ps')",
  "packages/proc/src/terminal-processes.ts: systemProgram('ps')",
  "packages/proc/src/terminal-processes.ts: systemProgram('ps')",
]

/** The text up to the bracket that closes the one at `open`, or up to a comma outside others. */
function upTo(text: string, open: number, comma: boolean): string {
  let depth = 0
  for (let index = open; index < text.length; index++) {
    if ('([{'.includes(text[index]!)) depth += 1
    else if (')]}'.includes(text[index]!)) depth -= 1
    if (depth === 0 || (comma && depth === 1 && text[index] === ','))
      return text.slice(open + 1, index)
  }
  return text.slice(open + 1)
}

/** Everything that starts a program in this source, also under a name of its own there. */
function startsIn(code: string): RegExp {
  const names = (pattern: string) =>
    [...code.matchAll(new RegExp(pattern, 'g'))].map((match) => match[1]!)
  const loaded = `(?:(?:await\\s+)?import|require)\\(\\s*${MODULE}\\s*\\)`
  const own = [
    ...names(`\\b(?:const|let|var)\\s+(\\w+)(?:\\s*:[^=;\\n]*)?\\s*=\\s*${PROMISED}(?!\\s*\\()`),
    // import { spawn as start }, const { spawn: start }
    ...names(
      `\\b(?:${STARTS})\\s*(?:\\bas\\b|:)\\s*(\\w+)(?=[^{}]*\\}\\s*(?:from\\s*${MODULE}|=\\s*${loaded}))`,
    ),
  ]
  const modules = [
    ...names(`\\bimport\\s+(?:\\*\\s*as\\s+)?(\\w+)(?:\\s*,\\s*\\{[^}]*\\})?\\s+from\\s*${MODULE}`),
    ...names(`\\b(?:const|let|var)\\s+(\\w+)\\s*=\\s*${loaded}`),
  ]
  const member = modules.length > 0 ? `|(?:${modules.join('|')})\\.(?:${STARTS})` : ''
  return new RegExp(
    `(?<![.\\w]|function )(?:${[PROMISED, STARTS, ...own].join('|')}${member})\\(`,
    'g',
  )
}

/** The program of every start in this source that does not hide its console. */
function shownStarts(text: string): string[] {
  // A type alone starts nothing.
  const code = text.replace(new RegExp(`import type [^;]*? from ${MODULE}`, 'g'), '')
  if (!new RegExp(MODULE).test(code)) return []
  return [...text.matchAll(startsIn(code))].flatMap((match) => {
    const open = match.index + match[0].length - 1
    return upTo(text, open, false).includes('windowsHide: true')
      ? []
      : [upTo(text, open, true).trim()]
  })
}

describe('a start of the app itself', () => {
  it('hides its console, or is listed here with the reason', () => {
    const shown: string[] = []
    const detached: string[] = []
    let files = 0
    for (const group of ['apps', 'packages'])
      for (const name of readdirSync(path.join(root, group))) {
        const folder = path.join(root, group, name, 'src')
        if (!existsSync(folder)) continue
        for (const entry of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
          if (!SOURCE.test(entry) || NOT_SHIPPED.test(entry)) continue
          files += 1
          const text = readFileSync(path.join(folder, entry), 'utf8')
          const file = path.relative(root, path.join(folder, entry)).split(path.sep).join('/')
          shown.push(...shownStarts(text).map((program) => `${file}: ${program}`))
          if (/\bdetached: true\b/.test(text)) detached.push(file)
        }
      }
    expect(files).toBeGreaterThan(300)
    expect(shown.sort(), 'give the start `windowsHide: true`').toEqual(
      [...SHOWN_OR_NOT_WINDOWS].sort(),
    )
    // Without a console of its own, every console program it starts would open a window.
    expect(detached.sort(), 'use spawnOwned, which detaches on macOS and Linux only').toEqual([
      'apps/desktop/src/crash-agent.ts',
      // A code editor, as from the Start menu: else Windows ends it, unsaved work and all, with
      // the app.
      'apps/desktop/src/host/editors.ts',
      'apps/desktop/src/open-project-file.ts',
    ])
  }, 120_000)

  it('would be noticed otherwise', () => {
    const source = (text: string) => `import { spawn } from 'node:child_process'\n${text}`
    expect(shownStarts(source(`spawn(tool(a, b), ['x'], { stdio: 'pipe' })`))).toEqual([
      'tool(a, b)',
    ])
    expect(shownStarts(source(`spawn(tool, [], { windowsHide: true })`))).toEqual([])
    expect(shownStarts(source(`function spawn(tool: string) {}; /x/.exec(text)`))).toEqual([])
  })

  it.each([
    [`import { execFile } from 'node:child_process'\nlet a\nconst go = promisify(execFile)`, 'go'],
    [
      `import { execFile } from 'node:child_process'\nconst go: Run = util.promisify(\n  execFile,\n)`,
      'go',
    ],
    [`import { execFile } from 'node:child_process'`, 'promisify(execFile)'],
    [`import * as cp from 'node:child_process'`, 'cp.spawn'],
    [`import cp from 'child_process'`, 'cp.execFile'],
    [`import cp, { fork } from 'node:child_process'`, 'cp.spawnSync'],
    [`import { fork, spawn as start } from 'node:child_process'`, 'start'],
    [`const cp = require('node:child_process')`, 'cp.exec'],
    [`const { spawn: start, fork } = await import('node:child_process')`, 'start'],
  ])('would be noticed behind %s', (head, start) => {
    expect(shownStarts(`${head}\nawait ${start}('tool.exe', ['x'])`)).toEqual([`'tool.exe'`])
    expect(shownStarts(`${head}\n${start}('tool.exe', [], { windowsHide: true })`)).toEqual([])
  })
})

/**
 * The windows themselves, counted on a desktop nobody sees. GitHub's runners only: Windows Terminal
 * may answer for a console and shows it on the real desktop, so the runner is told to use the
 * console host of Windows, a setting nobody may change on a person's computer.
 */
describe.runIf(process.platform === 'win32' && process.env['GITHUB_ACTIONS'] === 'true')(
  'a console program that an agent starts',
  () => {
    let folder: string
    let probe: string
    let last = 0
    let log = ''

    beforeAll(() => {
      for (const part of ['DelegationConsole', 'DelegationTerminal']) {
        const set = ['HKCU\\Console\\%%Startup', '/v', part, '/t', 'REG_SZ', '/f', '/d']
        const host = '{B23D10C0-E52E-411E-9D5B-C09FDF709C7D}'
        const result = spawnSync(systemProgram('reg'), ['add', ...set, host], { windowsHide: true })
        expect(result.status).toBe(0)
      }
      folder = mkdtempSync(path.join(tmpdir(), 'console-windows-'))
      probe = path.join(folder, 'console.exe')
      const built = spawnSync(
        path.join(
          process.env['SystemRoot'] ?? 'C:\\Windows',
          'Microsoft.NET/Framework64/v4.0.30319/csc.exe',
        ),
        ['/nologo', `/out:${probe}`, path.join(root, 'tools', 'scripts', 'console-windows.cs')],
        { encoding: 'utf8', windowsHide: true },
      )
      expect(built.status, built.stdout).toBe(0)
      // The stand-in agent runs one command, as an agent's shell tool does, and says nothing about
      // windows. As an npm CLI it is a .cmd file that starts Node.js.
      writeFileSync(
        path.join(folder, 'agent.cjs'),
        `const { detached, command } = JSON.parse(process.env.STAND_IN)
require('node:child_process').spawn(command[0], command.slice(1), { detached, stdio: 'ignore' })
  .once('exit', (code) => process.exit(code ?? 1))
`,
      )
      writeFileSync(
        path.join(folder, 'agent.cmd'),
        `@"${process.execPath}" "%~dp0agent.cjs" %*\r\n`,
      )
      // The app: it has no console, and starts the agent or the terminal.
      const source = (name: string) =>
        JSON.stringify(pathToFileURL(path.join(import.meta.dirname, name)).href)
      writeFileSync(
        path.join(folder, 'app.mjs'),
        `import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
const note = (line) => appendFileSync(${JSON.stringify(path.join(folder, 'app.log'))}, line + '\\n')
process.on('uncaughtExceptionMonitor', (error) => note(String(error?.stack)))
const typescript = (name) => name.replace(/^(\\.\\/.*)\\.js$/, '$1.ts')
registerHooks({
  resolve: (name, context, next) => next(context.parentURL?.endsWith('.ts') ? typescript(name) : name, context),
})
const { spawnCli } = await import(${source('cli.ts')})
const { spawnOwned } = await import(${source('kill.ts')})
const agent = ${JSON.stringify(path.join(folder, 'agent.cjs'))}
const { command } = JSON.parse(process.env.STAND_IN)
const done = (code) => setTimeout(() => process.exit(code ?? 1), 300)
const starts = {
  shim: () => spawnCli(${JSON.stringify(path.join(folder, 'agent.cmd'))}, []).once('exit', done),
  program: () => spawnOwned(process.execPath, [agent], { stdio: 'ignore' }).once('exit', done),
  detached: () => spawn(process.execPath, [agent], { detached: true, windowsHide: true, stdio: 'ignore' }).once('exit', done),
  terminal: () => createRequire(${JSON.stringify(path.join(root, 'apps/server/package.json'))})('node-pty')
    .spawn(command[0], command.slice(1), { cols: 80, rows: 24 }).onExit(({ exitCode }) => done(exitCode)),
  simulators: async () => {
    const { LocalSimulatorHost } = await import(${JSON.stringify(
      pathToFileURL(path.join(root, 'apps/server/dist/simulator/host.js')).href,
    )})
    const host = new LocalSimulatorHost(${JSON.stringify(path.join(folder, 'simulators'))}, note)
    const { agentDevice, run } = await host.ensureAgentReady()
    // The Devices panel, then an agent. The stand-in ends without coming online, so both fail.
    await host.bootDevice({ id: 'Phone', name: 'Phone', platform: 'android' }).catch((error) => note(error.message))
    const boot = [agentDevice.entryPath, 'boot', '--platform', 'android', '--device', 'Phone', '--headless']
    const daemon = ['--daemon-base-url', agentDevice.baseUrl, '--daemon-auth-token', agentDevice.token]
    // The daemon answers late on a busy machine, and then nothing has been started yet.
    for (let attempt = 1; attempt <= 5; attempt++) {
      const answer = JSON.stringify(await run(process.execPath, [...boot, ...daemon], { timeoutMs: 30_000 }))
      note(answer)
      if (!answer.includes('Remote daemon is unavailable')) break
      await new Promise((resolve) => setTimeout(resolve, 3_000))
    }
    await host.stop()
    done(0)
  },
}
starts[process.argv[2]]()
`,
      )
    })

    afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10 }))

    /** The windows seen while the app ran one of its starts. */
    function windowsOf(start: string, limit: number, env: NodeJS.ProcessEnv): number {
      const report = path.join(folder, `windows-${++last}.txt`)
      const result = spawnSync(
        probe,
        [
          'desktop',
          report,
          String(limit),
          process.execPath,
          '--experimental-strip-types',
          '--no-warnings',
          path.join(folder, 'app.mjs'),
          start,
        ],
        {
          encoding: 'utf8',
          windowsHide: true,
          env: { STAND_IN: '{}', ...process.env, ...env },
        },
      )
      const appLog = path.join(folder, 'app.log')
      log = `Left on the desktop:\n${result.stdout}${existsSync(appLog) ? readFileSync(appLog, 'utf8') : ''}`
      expect(result.status, `${result.stderr}${log}`).toBe(0)
      return readFileSync(report, 'utf8').split('\n').filter(Boolean).length
    }

    /** One agent behind the app: the windows, and what console the last program had. */
    function run(
      start: 'shim' | 'program' | 'detached' | 'terminal',
      launcher: boolean,
      detached = false,
    ) {
      const file = path.join(folder, `program-${last + 1}.txt`)
      const program = [probe, 'hold', '2000', file]
      const command = launcher ? [probe, 'launch', ...program] : program
      const windows = windowsOf(start, 45_000, { STAND_IN: JSON.stringify({ detached, command }) })
      return { windows, program: readFileSync(file, 'utf8') }
    }

    const hidden = { windows: 0, program: 'a console without a window' }

    it('opens no window behind an npm CLI, a plain program or the terminal', () => {
      for (const start of ['shim', 'program', 'terminal'] as const) {
        expect(run(start, false), `${start}. ${log}`).toEqual(hidden)
        // The launcher of a virtual environment starts a second program.
        expect(run(start, true), `${start}. ${log}`).toEqual(hidden)
      }
    }, 300_000)

    it('opens one when its agent has no console, so an agent is never started detached', () => {
      expect(run('detached', false), log).toEqual({ windows: 1, program: 'a console in a window' })
    }, 60_000)

    it('opens none behind an Android emulator that the simulator tools start', () => {
      const sdk = path.join(folder, 'sdk')
      const emulator = path.join(sdk, 'emulator')
      const commands = path.join(sdk, 'cmdline-tools', 'latest', 'bin')
      for (const directory of [emulator, path.join(sdk, 'platform-tools'), commands])
        mkdirSync(directory, { recursive: true })
      for (const name of ['emulator/emulator.exe', 'emulator/qemu.exe', 'platform-tools/adb.exe'])
        copyFileSync(probe, path.join(sdk, name))
      writeFileSync(
        path.join(commands, 'avdmanager.bat'),
        '@echo Available Android Virtual Devices:\r\n',
      )
      // The real tools, installed from npm as the app does it.
      const windows = windowsOf('simulators', 400_000, {
        ANDROID_HOME: sdk,
        ANDROID_SDK_ROOT: sdk,
      })
      const started = readdirSync(emulator).filter((name) => name.startsWith('started-'))
      const consoles = started.map((name) => readFileSync(path.join(emulator, name), 'utf8'))
      expect({ windows, consoles }, log).toEqual({
        windows: 0,
        consoles: [hidden.program, hidden.program],
      })
    }, 420_000)

    it('is out of reach once the agent detaches a launcher itself', () => {
      // A program detached on its own has no console and no window …
      expect(run('shim', false, true), log).toEqual({ windows: 0, program: 'no console' })
      // … but the one it starts gets both, whatever the app does: it has no part in that start.
      // The server hides such a window once it is there (apps/server/src/hidden-consoles.ts).
      expect(run('shim', true, true), log).toEqual({ windows: 1, program: 'a console in a window' })
    }, 120_000)
  },
)
