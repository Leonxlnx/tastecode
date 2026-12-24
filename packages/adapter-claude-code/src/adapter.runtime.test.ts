import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DomainEvent } from '@harness/contracts'
import { spawnCli } from '@harness/proc'
import { afterEach, describe, expect, it } from 'vitest'
import { ClaudeCodeAdapter } from './adapter.js'
import { CLAUDE_RUNTIMES, type ClaudeRuntime } from './capabilities.js'
import { discoverClaudeProject } from './discovery.js'
import { claudeLimitSource } from './limits.js'
import type { ClaudeSpawn } from './sdk-runtime.js'
import { reduce, emptyThread } from '../../../apps/ui/src/engine/lib/thread-store.js'
import { ChatMirror } from '../../../apps/ui/src/engine/chat/mirror.js'

const FAKE_CLI = fileURLToPath(new URL('./fixtures/fake-claude-cli.mjs', import.meta.url))

type Launch = { argv: string[]; entrypoint: string | null; nodeOptions: string | null }

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** Starts the stand-in wherever the runtime would start `claude`, and records each launch. */
function fakeClaude() {
  const directory = mkdtempSync(path.join(tmpdir(), 'harness-claude-runtime-'))
  directories.push(directory)
  const log = path.join(directory, 'launches.jsonl')
  const spawn: ClaudeSpawn = (command, args, options = {}) => {
    expect(command).toBe('claude')
    return spawnCli(process.execPath, [FAKE_CLI, ...args], {
      ...options,
      env: { ...options.env, FAKE_CLAUDE_LOG: log },
    })
  }
  const launches = (): Launch[] =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Launch)
  // A Claude Code host (this test may run inside one) exports its own entrypoint and session.
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK)/.test(name),
    ),
  )
  return { spawn, launches, environment: { ...environment, NODE_OPTIONS: '--no-warnings' } }
}

function waitFor<T>(events: DomainEvent[], find: (event: DomainEvent) => T | undefined) {
  return new Promise<T>((resolve, reject) => {
    const deadline = Date.now() + 10_000
    const check = () => {
      for (const event of events) {
        const found = find(event)
        if (found !== undefined) return resolve(found)
      }
      if (Date.now() > deadline) return reject(new Error('timed out waiting for an event'))
      setTimeout(check, 10)
    }
    check()
  })
}

/** What a chat sees, without the ids and times that differ between runs. */
function shape(event: DomainEvent) {
  switch (event.type) {
    case 'item.started':
    case 'item.completed': {
      const { id: _id, turnId: _turnId, createdAt: _createdAt, ...item } = event.item
      return { type: event.type, item }
    }
    case 'item.delta':
      return { type: event.type, textDelta: event.textDelta }
    case 'turn.started':
      return { type: event.type }
    case 'turn.completed':
      return { type: event.type, status: event.status }
    case 'approval.requested': {
      const { id: _id, createdAt: _createdAt, ...request } = event.request
      return { type: event.type, request }
    }
    case 'approval.resolved':
      return { type: event.type }
    default:
      return event
  }
}

/** One session through every control the chat uses; returns what the chat saw. */
async function exercise(runtime: ClaudeRuntime) {
  const fake = fakeClaude()
  const adapter = new ClaudeCodeAdapter({
    runtime,
    spawn: fake.spawn,
    environment: fake.environment,
  })
  const events: DomainEvent[] = []
  adapter.on('event', (event) => events.push(event))
  try {
    const thread = await adapter.startThread(process.cwd(), {
      approval: 'ask',
      instructions: 'Answer briefly.',
    })
    const completed = (turnId: string) =>
      waitFor(events, (event) =>
        event.type === 'turn.completed' && event.turnId === turnId ? event.status : undefined,
      )

    const reply = await adapter.sendTurn(thread.id, 'Say hello')
    expect(await completed(reply)).toBe('completed')

    const tool = await adapter.sendTurn(thread.id, 'Use a tool')
    const approval = await waitFor(events, (event) =>
      event.type === 'approval.requested' ? event.request : undefined,
    )
    adapter.respondToApproval(approval.id, 'approve')
    expect(await completed(tool)).toBe('completed')

    const stopped = await adapter.sendTurn(thread.id, 'Please wait')
    await waitFor(events, (event) =>
      event.type === 'turn.started' && event.turn.id === stopped ? true : undefined,
    )
    await adapter.interrupt()
    expect(await completed(stopped)).toBe('interrupted')

    await adapter.setApproval('auto')
    const commands = await adapter.listCommands(thread.id)
    const servers = await adapter.listMcpServers(thread.id)
    const models = await adapter.listModels()
    return { events: events.map(shape), commands, servers, models, launches: fake.launches() }
  } finally {
    await adapter.dispose()
  }
}

describe('Claude runtimes', () => {
  it('declares the Agent SDK as the default and claude -p beside it', () => {
    expect(CLAUDE_RUNTIMES.map((runtime) => runtime.id)).toEqual(['sdk', 'cli'])
  })

  it('gives a chat the same session through claude -p as through the Agent SDK', async () => {
    const sdk = await exercise('sdk')
    const cli = await exercise('cli')

    expect(cli.events).toEqual(sdk.events)
    expect(cli.commands).toEqual(sdk.commands)
    expect(cli.servers).toEqual(sdk.servers)
    expect(cli.models).toEqual(sdk.models)
    expect(cli.events).toContainEqual({ type: 'item.delta', textDelta: 'Hello ' })
    expect(cli.events).toContainEqual(expect.objectContaining({ type: 'approval.requested' }))
    expect(cli.commands.map((command) => command.name)).toContain('review')
    expect(cli.servers.map((server) => server.id)).toContain('fixture')
  }, 30_000)

  const SENTENCES = {
    '400':
      'Claude refused the request: Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required.',
    '429':
      "Claude's rate limit was reached: This request would exceed your rate limit. Try again in a few minutes.",
    '529': 'Claude is overloaded right now. Try again in a few minutes.',
  }

  it.each([
    ['sdk', '400'],
    ['sdk', '429'],
    ['sdk', '529'],
    ['cli', '529'],
  ] as const)(
    'shows a turn that ended on an API error as an error, then answers the next (%s, %s)',
    async (runtime, status) => {
      const fake = fakeClaude()
      const adapter = new ClaudeCodeAdapter({
        runtime,
        spawn: fake.spawn,
        environment: fake.environment,
      })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
        const thread = await adapter.startThread(process.cwd(), { approval: 'ask' })
        const completed = (turnId: string) =>
          waitFor(events, (event) =>
            event.type === 'turn.completed' && event.turnId === turnId ? event.status : undefined,
          )

        const failed = await adapter.sendTurn(thread.id, `apierror ${status}`)
        expect(await completed(failed)).toBe('failed')
        const failedItems = events.flatMap((event) =>
          event.type === 'item.completed' && event.item.turnId === failed ? [event.item] : [],
        )
        expect(failedItems.map((item) => item.type)).toEqual(['error'])
        // A sentence, not the API's JSON (api-error.ts).
        expect(failedItems[0]!.text).toBe(SENTENCES[status])
        // The window shows it as the chat's error, not as Claude's reply.
        const afterError = events.reduce(reduce, emptyThread)
        expect(afterError.error?.message).toBe(failedItems[0]!.text)
        expect(
          afterError.items.some((item) => item.type === 'message' && item.role === 'assistant'),
        ).toBe(false)
        // The chat view says it once: on the failed turn's line, with no note above it.
        const chat = new ChatMirror({
          cwd: process.cwd(),
          setup: { agent: 'claude-code', model: '', effort: '', mode: 'ask' },
        })
        for (const event of events) chat.apply(event)
        const rows = chat.history().items
        expect(rows.filter((row) => row.kind === 'notice' || row.kind === 'text')).toEqual([])
        expect(rows.filter((row) => row.kind === 'turn')).toEqual([
          expect.objectContaining({ state: 'failed', error: SENTENCES[status] }),
        ])

        const next = await adapter.sendTurn(thread.id, 'Say hello')
        expect(await completed(next)).toBe('completed')
        const answers = events.flatMap((event) =>
          event.type === 'item.completed' &&
          event.item.turnId === next &&
          event.item.type === 'message' &&
          event.item.role === 'assistant'
            ? [event.item.text]
            : [],
        )
        expect(answers).toEqual(['Hello there'])
        expect(events.filter((event) => event.type === 'thread.error')).toEqual([])
      } finally {
        await adapter.dispose()
      }
    },
    30_000,
  )

  it('holds a session to reading through both runtimes', async () => {
    const config = mkdtempSync(path.join(tmpdir(), 'harness-claude-config-'))
    directories.push(config)
    const launch = async (runtime: ClaudeRuntime, readOnly: boolean) => {
      const fake = fakeClaude()
      const adapter = new ClaudeCodeAdapter({
        runtime,
        spawn: fake.spawn,
        environment: { ...fake.environment, CLAUDE_CONFIG_DIR: config },
      })
      try {
        await adapter.startThread(process.cwd(), { approval: 'ask', readOnly })
      } finally {
        await adapter.dispose()
      }
      return fake.launches()[0]!.argv
    }
    for (const runtime of ['sdk', 'cli'] as const) {
      const argv = await launch(runtime, true)
      expect(argv).toContain('--permission-mode=default')
      expect(argv).toContain('--disallowedTools=Edit,Write,NotebookEdit')
      expect(JSON.parse(argv[argv.indexOf('--managed-settings') + 1]!)).toEqual({
        allowManagedPermissionRulesOnly: true,
        permissions: { ask: [], deny: [] },
        sandbox: { autoAllowBashIfSandboxed: false },
      })
      expect((await launch(runtime, false)).join(' ')).not.toMatch(/managed-settings|disallowed/)
    }
  }, 30_000)

  it('passes the same session flags through claude -p', async () => {
    const launch = async (runtime: ClaudeRuntime) => {
      const fake = fakeClaude()
      const adapter = new ClaudeCodeAdapter({
        runtime,
        spawn: fake.spawn,
        environment: fake.environment,
      })
      try {
        await adapter.startThread(process.cwd(), {
          model: 'claude-sonnet-5-5',
          effort: 'ultracode',
          approval: 'full',
          ephemeral: true,
          plugins: [path.join(tmpdir(), 'tastecode default skills')],
        })
      } finally {
        await adapter.dispose()
      }
      return fake.launches()[0]!.argv
    }
    const sdk = await launch('sdk')
    const cli = await launch('cli')
    const flags = (argv: string[]) =>
      argv
        .filter((arg) => arg !== '-p')
        .map((arg) => arg.replace(/^--session-id=.*/, '--session-id=<new>'))
        .sort()
    expect(flags(cli)).toEqual(flags(sdk))
    expect(cli).toEqual(
      expect.arrayContaining([
        '--model=claude-sonnet-5-5',
        '--effort=xhigh',
        '--settings',
        '{"ultracode":true}',
        '--permission-mode=bypassPermissions',
        '--no-session-persistence',
      ]),
    )
    expect(cli).toContain(`--plugin-dir=${path.join(tmpdir(), 'tastecode default skills')}`)
  }, 30_000)

  it('signals provider_session_missing when claude -p has no transcript for a resumed session, as through the SDK', async () => {
    const resume = async (runtime: ClaudeRuntime) => {
      const fake = fakeClaude()
      const adapter = new ClaudeCodeAdapter({
        runtime,
        spawn: fake.spawn,
        environment: fake.environment,
      })
      const sessionId = `missing-${crypto.randomUUID()}`
      try {
        await expect(
          adapter.resumeThread(`claude-${sessionId}`, process.cwd()),
        ).rejects.toMatchObject({ code: 'provider_session_missing' })
      } finally {
        await adapter.dispose()
      }
      return fake
        .launches()
        .map((launch) =>
          launch.argv.find((arg) => arg.startsWith('--resume=') || arg.startsWith('--session-id=')),
        )
    }
    const shapeOf = (flags: Array<string | undefined>) =>
      flags.map((flag) => flag?.replace(/=missing-.*/, '=<id>'))
    const sdk = await resume('sdk')
    const cli = await resume('cli')
    expect(shapeOf(cli)).toEqual(['--resume=<id>'])
    expect(shapeOf(cli)).toEqual(shapeOf(sdk))
  }, 30_000)

  it('starts claude -p itself, without the SDK entrypoint or the host NODE_OPTIONS', async () => {
    const sdk = await exercise('sdk')
    const cli = await exercise('cli')
    const session = (launches: Launch[]) => launches[0]!

    expect(session(sdk.launches).argv).not.toContain('-p')
    expect(session(sdk.launches).entrypoint).toBe('sdk-ts')
    expect(session(cli.launches).argv.slice(0, 6)).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--input-format',
      'stream-json',
    ])
    expect(session(cli.launches).entrypoint).toBeNull()
    for (const launch of [...sdk.launches, ...cli.launches]) expect(launch.nodeOptions).toBeNull()
    // Both runtimes pass the session the same flags after their own.
    const flags = (launch: Launch) =>
      launch.argv
        .filter((arg) => arg !== '-p')
        .map((arg) => arg.replace(/^--session-id=.*/, '--session-id=<new>'))
        .sort()
    expect(flags(session(cli.launches))).toEqual(flags(session(sdk.launches)))
  }, 30_000)

  it("reads a project's commands and MCP servers through claude -p as through the SDK", async () => {
    const discover = async (runtime: ClaudeRuntime) => {
      const fake = fakeClaude()
      const inventory = await discoverClaudeProject(process.cwd(), {
        runtime,
        spawn: fake.spawn,
        environment: fake.environment,
      })
      return { inventory, launch: fake.launches()[0]! }
    }
    const sdk = await discover('sdk')
    const cli = await discover('cli')
    expect(cli.inventory).toEqual(sdk.inventory)
    expect(cli.inventory.commands.map((command) => command.name)).toContain('review')
    expect(cli.launch.argv[0]).toBe('-p')
  }, 15_000)

  it('reads plan limits through claude -p when the sessions run through it', async () => {
    const read = async (runtime: ClaudeRuntime) => {
      const fake = fakeClaude()
      const limits = await claudeLimitSource({
        runtime,
        spawn: fake.spawn,
        environment: fake.environment,
      })
      return { limits, launch: fake.launches()[0]! }
    }
    const sdk = await read('sdk')
    const cli = await read('cli')
    expect(cli.limits).toEqual(sdk.limits)
    expect(cli.limits).toMatchObject({ limits: [expect.objectContaining({ usedPercent: 12 })] })
    expect(cli.launch.argv[0]).toBe('-p')
    expect(sdk.launch.argv).not.toContain('-p')
  }, 15_000)

  it('carries a chat on by itself when work it left running ends, through either runtime', async () => {
    const run = async (runtime: ClaudeRuntime) => {
      const fake = fakeClaude()
      const adapter = new ClaudeCodeAdapter({
        runtime,
        spawn: fake.spawn,
        environment: fake.environment,
      })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      const work: boolean[] = []
      adapter.on('backgroundWorkChanged', () => work.push(adapter.hasBackgroundWork()))
      try {
        const thread = await adapter.startThread(process.cwd())
        const asked = await adapter.sendTurn(thread.id, 'Run the check in the background')
        const own = await waitFor(events, (event) =>
          event.type === 'turn.started' && event.turn.id !== asked ? event.turn.id : undefined,
        )
        const status = await waitFor(events, (event) =>
          event.type === 'turn.completed' && event.turnId === own ? event.status : undefined,
        )
        expect(status).toBe('completed')
        expect(work).toEqual([true, false])
        return events.map(shape)
      } finally {
        await adapter.dispose()
      }
    }
    const sdk = await run('sdk')
    const cli = await run('cli')

    expect(cli).toEqual(sdk)
    // The asked turn ends first; the run Claude starts to report the check is a turn of its own.
    const ends = sdk.flatMap((event, index) => (event.type === 'turn.completed' ? [index] : []))
    const starts = sdk.flatMap((event, index) => (event.type === 'turn.started' ? [index] : []))
    expect(starts).toEqual([0, ends[0]! + 1])
    expect(ends).toEqual([expect.any(Number), sdk.length - 1])
    const said = (from: number, to: number) =>
      sdk
        .slice(from, to)
        .flatMap((event) =>
          event.type === 'item.completed' && event.item.type === 'message'
            ? [`${event.item.role}: ${event.item.text}`]
            : [],
        )
    expect(said(0, ends[0]!)).toEqual(['assistant: Waiting for the check.'])
    expect(said(ends[0]!, sdk.length)).toEqual(['assistant: Hello there'])
  }, 30_000)
})
