import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Capabilities, DomainEvent, FleetRecipe, ProviderId } from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions, TurnOptions } from './adapters.js'
import { AGENT_TOOLS_SERVER_ID } from './agent-tools-mcp.js'
import { DEVICE_OUTPUT_MAX, DeviceCleanupError, executeDeviceRecipe } from './device-execute.js'
import { deviceCheckEnvironment } from './device-execute-check.js'
import { McpConfigStore } from './mcp-config.js'
import { Orchestrator } from './orchestrator.js'
import { Store } from './store.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function folder(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-device-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

const node = (script: string, ...args: string[]): FleetRecipe => ({
  kind: 'check',
  executable: process.execPath,
  args: ['-e', script, ...args],
})

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A real pair, for a check that has no use for either. */
function idle() {
  const store = new Store(':memory:')
  const orchestrator = new Orchestrator(store, {
    onEvent: () => {},
    onLog: () => {},
    onLogin: () => {},
    runtimeFor: () => {
      throw new Error('a check starts no agent')
    },
  })
  cleanups.push(async () => {
    await orchestrator.disposeAll()
    store.close()
  })
  return { store, orchestrator }
}

const check = (recipe: FleetRecipe, cwd: string, signal = new AbortController().signal) => {
  const lines: string[] = []
  const run = executeDeviceRecipe({
    recipe,
    cwd,
    prompt: 'never on the command line',
    signal,
    log: (text) => lines.push(text),
    ...idle(),
  })
  return { run, lines }
}

describe('a registered check', () => {
  it('answers with the exit code and what it printed, and passes its arguments as they are', async () => {
    const { run, lines } = check(
      node(
        'console.log(process.argv[1]); console.error("\\x1b[31mred\\x1b[0m"); process.exitCode = 3',
        '$(whoami) && "x" *',
      ),
      folder(),
    )
    const result = await run
    expect(result.exitCode).toBe(3)
    expect(result.output).toContain('$(whoami) && "x" *')
    expect(result.output).toContain('red')
    expect(result.output).not.toContain('\x1b')
    expect(result.output).not.toContain('never on the command line')
    expect(lines.join('')).toContain('red')
  })

  it('keeps the end of long output', async () => {
    const { run, lines } = check(
      node('process.stdout.write("first" + "é".repeat(300_000) + "last")'),
      folder(),
    )
    const { output } = await run
    expect(output.length).toBe(DEVICE_OUTPUT_MAX)
    expect(output.endsWith('last')).toBe(true)
    expect(output).not.toContain('first')
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(4_000)
  })

  it('gets neither secrets nor programs of a project', async () => {
    const cwd = folder()
    const bin = path.join(cwd, 'node_modules', '.bin')
    mkdirSync(bin, { recursive: true })
    const other = path.join(folder(), 'node_modules', '.bin')
    vi.stubEnv('OPENAI_API_KEY', 'sk-secret')
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'token-secret')
    vi.stubEnv('PATH', [bin, cwd, other, '.', process.env['PATH']].join(path.delimiter))
    const { output } = await check(node('console.log(JSON.stringify(process.env))'), cwd).run
    expect(output).not.toContain('secret')
    const env = JSON.parse(output) as Record<string, string>
    const folders = env['PATH']!.split(path.delimiter)
    for (const refused of [bin, cwd, other, '.', '']) expect(folders).not.toContain(refused)
    // What tools keep at home is no change of the project, and goes with the run.
    expect(env['HOME']!.startsWith(cwd)).toBe(false)
    expect(existsSync(env['HOME']!)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('never takes a bare name from the project', async () => {
    const cwd = folder()
    writeFileSync(path.join(cwd, 'only-in-project'), '#!/bin/sh\necho ran\n')
    chmodSync(path.join(cwd, 'only-in-project'), 0o755)
    vi.stubEnv('PATH', [cwd, process.env['PATH']].join(path.delimiter))
    const recipe = (executable: string): FleetRecipe => ({ kind: 'check', executable, args: [] })
    await expect(check(recipe('only-in-project'), cwd).run).rejects.toThrow(
      '“only-in-project” was not found on this computer.',
    )
    // The person registered this one by its place in the project.
    await expect(check(recipe('./only-in-project'), cwd).run).resolves.toEqual({
      exitCode: 0,
      output: 'ran\n',
    })
    await expect(check(recipe('../elsewhere'), cwd).run).rejects.toThrow('inside the project')
  })

  it('ends everything it started before an abort is answered', async () => {
    const abort = new AbortController()
    const child = 'setInterval(() => {}, 1000)'
    const { run, lines } = check(
      node(
        `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(child)}]);
         console.log('pids ' + process.pid + ' ' + c.pid); setInterval(() => {}, 1000)`,
      ),
      folder(),
      abort.signal,
    )
    const pids = await vi.waitFor(
      () => {
        const found = /pids (\d+) (\d+)/.exec(lines.join(''))
        expect(found).not.toBeNull()
        return found!.slice(1).map(Number)
      },
      { timeout: 10_000 },
    )
    expect(pids.every(alive)).toBe(true)
    abort.abort(new Error('time is up'))
    await expect(run).rejects.toThrow('time is up')
    expect(pids.filter(alive)).toEqual([])
  })

  it('starts nothing once it was aborted', async () => {
    const cwd = folder()
    const { run } = check(
      node(`require('fs').writeFileSync('ran', '')`),
      cwd,
      AbortSignal.abort(new Error('too late')),
    )
    await expect(run).rejects.toThrow('too late')
    expect(existsSync(path.join(cwd, 'ran'))).toBe(false)
  })

  it('takes a listener that throws', async () => {
    const run = executeDeviceRecipe({
      recipe: node('console.log("x")'),
      cwd: folder(),
      prompt: '',
      signal: new AbortController().signal,
      log: () => {
        throw new Error('no reader')
      },
      ...idle(),
    })
    await expect(run).resolves.toEqual({ exitCode: 0, output: 'x\n' })
  })

  it('has places in its environment and nothing else of the user', () => {
    vi.stubEnv('JAVA_HOME', '/opt/java')
    vi.stubEnv('GITHUB_TOKEN', 'secret')
    const env = deviceCheckEnvironment(folder(), folder())
    expect(env['JAVA_HOME']).toBe('/opt/java')
    expect(env['GITHUB_TOKEN']).toBeUndefined()
  })
})

const CAPABILITIES: Capabilities = {
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: true,
  images: false,
}

class FakeSession implements AgentSession {
  readonly capabilities = CAPABILITIES
  readonly sent: Array<{ text: string; options: TurnOptions | undefined }> = []
  readonly answers: string[] = []
  disposed = false
  onDispose: () => Promise<void> = () => Promise.resolve()
  #listeners: Array<(event: DomainEvent) => void> = []
  emit(event: DomainEvent): void {
    for (const listener of this.#listeners) listener(event)
  }
  async sendTurn(
    threadId: string,
    text: string,
    _attachments?: string[],
    options?: TurnOptions,
  ): Promise<string> {
    this.sent.push({ text, options })
    this.emit({
      type: 'turn.started',
      turn: { id: 'turn-1', threadId, status: 'running', createdAt: Date.now() },
    })
    return 'turn-1'
  }
  say(text: string): void {
    this.emit({
      type: 'item.completed',
      item: {
        id: `item-${text}`,
        turnId: 'turn-1',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        text,
        createdAt: Date.now(),
      },
    })
  }
  end(status: 'completed' | 'interrupted' | 'failed' = 'completed'): void {
    this.emit({ type: 'turn.completed', turnId: 'turn-1', status })
  }
  async interrupt(): Promise<void> {}
  respondToApproval(id: string): void {
    this.answers.push(id)
  }
  dispose(): Promise<void> {
    this.disposed = true
    return this.onDispose()
  }
  on(_event: 'event' | 'log', listener: (value: never) => void): void {
    this.#listeners.push(listener as (event: DomainEvent) => void)
  }
}

function agentHarness({
  starting = () => Promise.resolve(),
}: { starting?: (options: StartOptions) => Promise<void> } = {}) {
  const store = new Store(':memory:')
  const session = new FakeSession()
  const started: Array<{ provider: ProviderId; folder: string; options: StartOptions }> = []
  const orchestrator = new Orchestrator(store, {
    onEvent: () => {},
    onLog: () => {},
    onLogin: () => {},
    agentTools: true,
    mcpConfig: new McpConfigStore(path.join(folder(), 'mcp.json')),
    runtimeFor: (provider): ProviderRuntime => ({
      async start(workspacePath, options) {
        started.push({ provider, folder: workspacePath, options })
        await starting(options)
        const thread = { id: 'thread-1', provider, workspacePath, createdAt: Date.now() }
        return { thread, session }
      },
      async resume(id, workspacePath, options) {
        started.push({ provider, folder: workspacePath, options })
        return { thread: { id, provider, workspacePath, createdAt: Date.now() }, session }
      },
      async listModels() {
        return []
      },
    }),
  })
  cleanups.push(async () => {
    session.onDispose = () => Promise.resolve()
    await orchestrator.disposeAll()
    store.close()
  })
  const cwd = folder()
  const abort = new AbortController()
  const lines: string[] = []
  const run = (recipe: Partial<Extract<FleetRecipe, { kind: 'agent' }>> = {}, unattended = false) =>
    executeDeviceRecipe({
      recipe: { kind: 'agent', provider: 'codex', ...recipe },
      unattended,
      cwd,
      prompt: 'Fix the login form',
      signal: abort.signal,
      log: (text) => lines.push(text),
      orchestrator,
      store,
    })
  const working = () => vi.waitFor(() => expect(session.sent).toHaveLength(1), { timeout: 5_000 })
  const gone = () => {
    expect(store.threads()).toEqual([])
    expect(store.projects()).toEqual([])
    expect(session.disposed).toBe(true)
  }
  return { store, orchestrator, session, started, cwd, abort, lines, run, working, gone }
}

describe('a registered agent', () => {
  it('works with what this computer registered and answers with its last message', async () => {
    const h = agentHarness()
    const run = h.run({ model: 'model-1', effort: 'high', agent: 'mine', connectionId: 'own-key' })
    await h.working()
    expect(h.store.threads(h.cwd)).toMatchObject([{ title: 'Fix the login form' }])
    h.session.say('I look at the form first.')
    h.session.emit({
      type: 'item.completed',
      item: {
        id: 'change',
        turnId: 'turn-1',
        type: 'file_change',
        status: 'completed',
        path: path.join(h.cwd, 'login.ts'),
        createdAt: Date.now(),
      },
    })
    h.session.say('The form works again.')
    h.session.end()
    await expect(run).resolves.toEqual({ exitCode: 0, output: 'The form works again.' })
    expect(h.lines).toEqual([
      'I look at the form first.\n',
      'Changed login.ts\n',
      'The form works again.\n',
    ])
    expect(h.session.sent[0]!.options).toMatchObject({ model: 'model-1', effort: 'high' })
    expect(h.started).toMatchObject([
      {
        provider: 'codex',
        folder: h.cwd,
        options: {
          model: 'model-1',
          effort: 'high',
          agent: 'mine',
          connectionId: 'own-key',
          approval: 'auto',
        },
      },
    ])
    h.gone()
  })

  it('gets none of the app’s own tools, which any other chat gets', async () => {
    const h = agentHarness()
    const run = h.run()
    await h.working()
    h.session.end()
    await run
    await h.orchestrator.startThread('codex', folder())
    const servers = h.started.map(({ options }) => options.mcpServers?.map(({ id }) => id) ?? [])
    expect(servers).toEqual([[], [AGENT_TOOLS_SERVER_ID]])
    expect(h.started.every(({ options }) => !('confined' in options))).toBe(true)
  })

  it('does not get them with a new process either', async () => {
    const h = agentHarness()
    const { id } = await h.orchestrator.startThread('codex', h.cwd, { confined: true })
    await h.orchestrator.stopThread(id)
    await h.orchestrator.submitTurn(id, 'Go on')
    expect(h.started.map(({ options }) => options.mcpServers ?? [])).toEqual([[], []])
  })

  it('leaves a question to the person at this computer', async () => {
    const h = agentHarness()
    let settled = false
    const run = h.run().finally(() => (settled = true))
    await h.working()
    h.session.emit({
      type: 'approval.requested',
      request: { id: 'ask-1', kind: 'command', command: 'rm -rf /', createdAt: Date.now() },
    })
    await vi.waitFor(() =>
      expect(h.lines).toEqual(['Waits for an answer on this computer: rm -rf /\n']),
    )
    expect(h.session.answers).toEqual([])
    expect(settled).toBe(false)
    h.orchestrator.respondToApproval('thread-1', 'ask-1', 'deny', 'desktop')
    h.session.emit({ type: 'approval.resolved', id: 'ask-1' })
    h.session.end()
    await run
    expect(h.session.answers).toEqual(['ask-1'])
  })

  it('ends an unattended agent instead of approving a request or waiting forever', async () => {
    const h = agentHarness()
    const run = h.run({}, true)
    await h.working()
    h.session.emit({
      type: 'approval.requested',
      request: { id: 'ask-1', kind: 'command', command: 'check', createdAt: Date.now() },
    })
    await expect(run).resolves.toMatchObject({
      exitCode: 1,
      output: expect.stringContaining('interactive answer'),
    })
    expect(h.session.answers).toEqual([])
    h.gone()
  })

  it('answers a failed turn and a Stop of the person here as failed work', async () => {
    const failing = agentHarness()
    const failed = failing.run()
    await failing.working()
    failing.session.emit({
      type: 'thread.error',
      threadId: 'thread-1',
      message: 'The model is not available.',
    })
    await expect(failed).resolves.toEqual({ exitCode: 1, output: 'The model is not available.' })
    failing.gone()

    const stopping = agentHarness()
    const stopped = stopping.run()
    await stopping.working()
    stopping.session.say('Half done.')
    stopping.session.end('interrupted')
    await expect(stopped).resolves.toEqual({
      exitCode: 1,
      output: 'The work was stopped on the computer that did it.\n\nHalf done.',
    })
  })

  it('has ended its agent before an abort is answered', async () => {
    const h = agentHarness()
    let ended = false
    h.session.onDispose = async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      ended = true
    }
    const run = h.run()
    await h.working()
    h.abort.abort(new Error('time is up'))
    await expect(run).rejects.toThrow('time is up')
    expect(ended).toBe(true)
    h.gone()
  })

  it('ends an agent that starts in spite of the abort', async () => {
    let go!: () => void
    const held = new Promise<void>((resolve) => (go = resolve))
    const h = agentHarness({ starting: () => held })
    const run = h.run()
    await vi.waitFor(() => expect(h.started).toHaveLength(1))
    h.abort.abort(new Error('time is up'))
    go()
    await expect(run).rejects.toThrow('time is up')
    expect(h.session.sent).toEqual([])
    h.gone()
  })

  it('says when an agent could not be ended, so that its folder stays', async () => {
    const h = agentHarness()
    const run = h.run()
    await h.working()
    h.session.onDispose = () => Promise.reject(new Error('it does not stop'))
    h.abort.abort(new Error('time is up'))
    await expect(run).rejects.toBeInstanceOf(DeviceCleanupError)
  })

  it('leaves nothing behind when the agent cannot start', async () => {
    const h = agentHarness({ starting: () => Promise.reject(new Error('Sign in first.')) })
    await expect(h.run()).rejects.toThrow('Sign in first.')
    expect(h.store.threads()).toEqual([])
    expect(h.store.projects()).toEqual([])
  })

  it('refuses an engine that never asks, and the folder of a project', async () => {
    const h = agentHarness()
    await expect(h.run({ provider: 'cursor' })).rejects.toThrow('cannot ask')
    h.store.addProject(h.cwd)
    await expect(h.run()).rejects.toThrow('a folder of its own')
    expect(h.started).toEqual([])
    expect(h.store.projects()).toHaveLength(1)
  })
})
