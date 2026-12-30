import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ProviderId } from '@harness/contracts'
import { setCommandOverride } from '@harness/proc/cli'
import { dataFolder } from '@harness/proc/data-folder'
import { runGit } from '@harness/proc/git'
import { OWN_VARIABLES } from '@harness/proc/own-environment'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CustomHarnessStore } from './custom-harnesses.js'
import { runCustomHarness } from './custom-harness-launch.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { takeEdition } from './provider-edition.js'
import { Store } from './store.js'
import { TerminalManager } from './terminal.js'
import { runUntilCheck } from './until.js'

/** Every program here is this stand-in: it notes what it was started with and ends. */
const STAND_IN = `
const { appendFileSync } = require('node:fs')
const [file, ...args] = process.argv.slice(2)
appendFileSync(file, JSON.stringify({ args, env: process.env }) + '\\n')
if (args.includes('--version')) console.log('1.0.0')
else process.exitCode = 1
`

let root: string
let project: string
let script: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'own-environment-'))
  project = path.join(root, 'project')
  mkdirSync(project)
  script = path.join(root, 'stand-in.cjs')
  writeFileSync(script, STAND_IN)
  // As the desktop shell starts the server.
  for (const name of OWN_VARIABLES) vi.stubEnv(name, `${name} of the app`)
  vi.stubEnv('HARNESS_DATA_DIR', path.join(root, 'data'))
  vi.stubEnv('HARNESS_CONFIG_DIR', path.join(root, 'config'))
  vi.stubEnv('HARNESS_PORT', '4311')
  vi.stubEnv('PROJECT_SETTING', 'kept')
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

const noted = () => path.join(root, 'noted.jsonl')
const starts = (): { args: string[]; env: NodeJS.ProcessEnv }[] =>
  existsSync(noted())
    ? readFileSync(noted(), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : []
const started = () =>
  vi.waitFor(() => expect(starts().length).toBeGreaterThan(0), { timeout: 20_000, interval: 25 })
/** What a start was told about the app. */
const own = (env: NodeJS.ProcessEnv) =>
  Object.keys(env).filter((name) => OWN_VARIABLES.includes(name.toUpperCase()))
const expectNothing = () => {
  expect(starts().length).toBeGreaterThan(0)
  for (const { env } of starts()) {
    expect(own(env)).toEqual([])
    expect(env['PROJECT_SETTING']).toBe('kept')
  }
  // The server itself still knows.
  expect(dataFolder()).toBe(path.join(root, 'data'))
}
/** The stand-in as one line for a shell. */
const line = () => `"${process.execPath}" "${script}" "${noted()}"`

describe('what the server hands on about itself', { timeout: 60_000 }, () => {
  it('is nothing to a terminal, whether a shell or a command runs in it', async () => {
    const manager = new TerminalManager({ onOutput: () => {}, onExit: () => {} })
    try {
      manager.run('install', line(), project, 80, 24)
      await started()
      manager.open('chat', project, 80, 24, undefined, line())
      await vi.waitFor(() => expect(starts()).toHaveLength(2), { timeout: 20_000, interval: 25 })
    } finally {
      await manager.closeAll()
    }
    expectNothing()
  })

  it('is what a terminal is given on purpose', async () => {
    const manager = new TerminalManager({ onOutput: () => {}, onExit: () => {} })
    try {
      manager.run('sign-in', line(), project, 80, 24, { HARNESS_DATA_DIR: project })
      await started()
    } finally {
      await manager.closeAll()
    }
    expect(starts()[0]!.env['HARNESS_DATA_DIR']).toBe(project)
    expect(starts()[0]!.env['HARNESS_PORT']).toBeUndefined()
  })

  it('is nothing to the check of an Until', async () => {
    await runUntilCheck(line(), project, new AbortController().signal)
    expectNothing()
  })

  it.each([false, true])(
    'is nothing to git and what git starts (for the user: %s)',
    async (user) => {
      const slashes = (file: string) => file.replaceAll('\\', '/')
      const command = [process.execPath, script, noted()].map((file) => `'${slashes(file)}'`)
      await runGit(['-c', `alias.stand-in=!${command.join(' ')}`, 'stand-in'], {
        cwd: project,
        ...(user ? { userAction: true } : {}),
      }).catch(() => undefined)
      expectNothing()
    },
  )

  it('is only the project to an agent the user added, and what they set for it', async () => {
    await runCustomHarness(
      {
        id: 'mine',
        provider: 'codex',
        displayName: 'Mine',
        command: process.execPath,
        args: [script, noted()],
        environment: { HARNESS_DATA_DIR: path.join(root, 'theirs') },
        enabled: true,
      },
      project,
      [],
    ).catch(() => undefined)
    const [{ env }] = starts() as [{ env: NodeJS.ProcessEnv }]
    expect(env['HARNESS_WORKSPACE_PATH']).toBe(project)
    expect(env['HARNESS_DATA_DIR']).toBe(path.join(root, 'theirs'))
    expect(own(env)).toEqual(['HARNESS_DATA_DIR'])
  })

  /** Each agent's command, and the word its start for a chat carries. */
  const agents: [ProviderId, string, string][] = [
    ['codex', 'codex', 'app-server'],
    ['claude-code', 'claude', '--output-format'],
    ['grok', 'grok', 'agent'],
    ['cursor', 'cursor-agent', 'acp'],
    ['opencode', 'opencode', 'serve'],
    ['antigravity', 'agy', '-p'],
    ['pi', 'pi', '--mode'],
    ['acp', 'kiro-cli', 'acp'],
  ]
  it.each(agents)('is nothing to %s', async (provider, command, word) => {
    // Its own homes, so that no agent's real files are read.
    for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_DATA_HOME'])
      vi.stubEnv(name, path.join(root, 'home'))
    for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME', 'PI_CODING_AGENT_DIR'])
      vi.stubEnv(name, path.join(root, 'home', name))
    mkdirSync(path.join(root, 'home'))
    // Nor is a real agent ever found, whatever is installed here.
    vi.stubEnv('PATH', path.dirname(process.execPath))
    const windows = process.platform === 'win32'
    const shim = path.join(root, windows ? `${command}.cmd` : command)
    writeFileSync(shim, windows ? `@${line()} %*\r\n` : `#!/bin/sh\nexec ${line()} "$@"\n`)
    chmodSync(shim, 0o755)
    setCommandOverride(command, shim)
    takeEdition({ HARNESS_EDITION: 'dev' })
    const store = new Store(':memory:')
    const orchestrator = new Orchestrator(store, {
      onEvent: () => {},
      onLog: () => {},
      onLogin: () => {},
      mcpConfig: new McpConfigStore(path.join(root, 'mcp.json')),
      customHarnesses: new CustomHarnessStore(path.join(root, 'harnesses.json')),
    })
    try {
      // It ends at once, so the chat fails; how it was started is all that counts.
      void orchestrator
        .startThread(provider, project, {
          approval: 'ask',
          ...(provider === 'acp' ? { agent: 'kiro' } : {}),
        })
        .then((thread) => orchestrator.sendTurn(thread.id, 'hello'))
        .catch(() => undefined)
      await vi.waitFor(() => expect(starts().flatMap(({ args }) => args)).toContain(word), {
        timeout: 40_000,
        interval: 50,
      })
    } finally {
      await orchestrator.disposeAll()
      store.close()
      setCommandOverride(command)
      takeEdition({})
    }
    expectNothing()
  })
})
