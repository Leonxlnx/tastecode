import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  McpServerStatus,
  ModelInfo,
  Options,
  PermissionUpdate,
  SDKControlInitializeResponse,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import type { DomainEvent } from '@harness/contracts'
import { spawnCli } from '@harness/proc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ClaudeCodeAdapter,
  claudeLiveEffortSettings,
  claudeUserMessage,
  sessionPermissionUpdates,
} from './adapter.js'
import type { ClaudeRuntime } from './capabilities.js'
import { historyItems } from './history-items.js'
import type { ClaudeQueryFactory, ClaudeQueryRuntime, ClaudeSpawn } from './sdk-runtime.js'
import { claudeProjectFolder } from './session-copy.js'

const FAKE_CLI = fileURLToPath(new URL('./fixtures/fake-claude-cli.mjs', import.meta.url))

const tempDirs: string[] = []
const adapters: ClaudeCodeAdapter[] = []

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
const b64 = (value: string) => Buffer.from(value).toString('base64')

const addRules = (
  rules: Array<{ toolName: string; ruleContent?: string }>,
  destination: PermissionUpdate['destination'] = 'session',
): PermissionUpdate => ({ type: 'addRules', rules, behavior: 'allow', destination })

const resultMessage = (): SDKMessage =>
  ({
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    result: 'ok',
    stop_reason: 'end_turn',
    session_id: 'session-1',
    total_cost_usd: 0.001,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
    modelUsage: {},
    permission_denials: [],
    uuid: crypto.randomUUID(),
  }) as unknown as SDKMessage

const backgroundTasksMessage = (): SDKMessage =>
  ({
    type: 'system',
    subtype: 'background_tasks_changed',
    tasks: [{ task_id: 'bg-dev', task_type: 'local_bash', description: 'pnpm dev' }],
    session_id: 'session-1',
    uuid: crypto.randomUUID(),
  }) as unknown as SDKMessage

interface LiveQueryOptions {
  failLiveFlags?: string
  failInit?: (options: Options) => Error
}

class LiveFakeQuery implements ClaudeQueryRuntime {
  readonly #messages: SDKMessage[] = []
  readonly #waiters: Array<(result: IteratorResult<SDKMessage>) => void> = []
  readonly #failInit?: () => Error
  closed = false
  readonly modelsSet: Array<string | undefined> = []
  readonly appliedFlags: Array<Record<string, unknown>> = []
  readonly events: string[] = []
  applyFlagSettings: NonNullable<ClaudeQueryRuntime['applyFlagSettings']>

  constructor(options: { failLiveFlags?: string; failInit?: () => Error } = {}) {
    this.#failInit = options.failInit
    this.applyFlagSettings = async (settings) => {
      this.events.push(`flags:${JSON.stringify(settings)}`)
      if (options.failLiveFlags) throw new Error(options.failLiveFlags)
      this.appliedFlags.push({ ...settings })
    }
  }

  emitMessage(message: SDKMessage): void {
    const waiter = this.#waiters.shift()
    if (waiter) waiter({ value: message, done: false })
    else this.#messages.push(message)
  }

  close(): void {
    this.closed = true
    for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true })
  }

  interrupt = async () => undefined
  setPermissionMode = async () => {}
  supportedModels = async (): Promise<ModelInfo[]> => []
  mcpServerStatus = async (): Promise<McpServerStatus[]> => []
  setMcpServers = async () => ({ added: [], removed: [], errors: {} })
  supportedCommands = async () => []

  async setModel(model?: string): Promise<void> {
    this.events.push(`model:${model ?? 'undefined'}`)
    this.modelsSet.push(model)
  }

  async initializationResult(): Promise<SDKControlInitializeResponse> {
    if (this.#failInit) throw this.#failInit()
    return {
      commands: [],
      agents: [],
      output_style: 'default',
      available_output_styles: [],
      models: [],
      account: {},
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
    return {
      next: () => {
        const message = this.#messages.shift()
        if (message) return Promise.resolve({ value: message, done: false })
        if (this.closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => this.#waiters.push(resolve))
      },
    }
  }
}

function trackAdapter(adapter: ClaudeCodeAdapter) {
  adapters.push(adapter)
  const events: DomainEvent[] = []
  const lost = vi.fn()
  adapter.on('event', (event) => events.push(event))
  adapter.on('backgroundTasksLost', lost)
  return { adapter, events, lost }
}

function liveAdapter(options: LiveQueryOptions & { accountHome?: string } = {}) {
  const inputs: Array<{ prompt: AsyncIterable<SDKUserMessage>; options: Options }> = []
  const queries: LiveFakeQuery[] = []
  const createQuery: ClaudeQueryFactory = (input) => {
    inputs.push(input)
    const query = new LiveFakeQuery({
      failLiveFlags: options.failLiveFlags,
      failInit: options.failInit ? () => options.failInit!(input.options) : undefined,
    })
    queries.push(query)
    return query
  }
  return {
    ...trackAdapter(new ClaudeCodeAdapter({ createQuery, accountHome: options.accountHome })),
    inputs,
    queries,
  }
}

function cliAdapter(runtime: ClaudeRuntime) {
  const dir = tempDir('harness-claude-fix115-')
  const launchLog = path.join(dir, 'launches.jsonl')
  const controlLog = path.join(dir, 'controls.jsonl')
  const spawn: ClaudeSpawn = (command, args, options = {}) => {
    expect(command).toBe('claude')
    return spawnCli(process.execPath, [FAKE_CLI, ...args], {
      ...options,
      env: { ...options.env, FAKE_CLAUDE_LOG: launchLog, FAKE_CLAUDE_CONTROLS: controlLog },
    })
  }
  const readJsonl = <T>(file: string): T[] => {
    try {
      return readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as T)
    } catch {
      return []
    }
  }
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(CLAUDE_CODE_|CLAUDECODE$|CLAUDE_AGENT_SDK)/.test(name),
    ),
  )
  return {
    ...trackAdapter(new ClaudeCodeAdapter({ runtime, spawn, environment })),
    launches: () => readJsonl<{ argv: string[] }>(launchLog),
    controls: () => readJsonl<Record<string, unknown>>(controlLog),
  }
}

function waitFor<T>(events: DomainEvent[], find: (event: DomainEvent) => T | undefined) {
  return new Promise<T>((resolve, reject) => {
    const deadline = Date.now() + 10_000
    const check = () => {
      for (const event of events) {
        const found = find(event)
        if (found !== undefined) return resolve(found)
      }
      if (Date.now() > deadline) return reject(new Error('timed out waiting for event'))
      setTimeout(check, 10)
    }
    check()
  })
}

async function emitBackgroundTurn(query: LiveFakeQuery) {
  query.emitMessage(backgroundTasksMessage())
  query.emitMessage(resultMessage())
  await tick()
}

describe('S007 & S012: session approval permissions never broaden or persist', () => {
  it('filters setMode, directory grants, non-allow/non-add updates, cross-tool and wildcard rules, and rewrites destination to session', () => {
    const suggestions: PermissionUpdate[] = [
      addRules(
        [
          { toolName: 'Bash', ruleContent: 'touch *' },
          { toolName: 'Bash', ruleContent: '*' },
          { toolName: 'Bash' },
          { toolName: 'Write', ruleContent: '/repo/a.txt' },
        ],
        'localSettings',
      ),
      { type: 'addDirectories', directories: ['/repo'], destination: 'session' },
      { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      {
        type: 'replaceRules',
        rules: [{ toolName: 'Bash', ruleContent: 'touch *' }],
        behavior: 'allow',
        destination: 'projectSettings',
      },
      addRules([{ toolName: 'Bash', ruleContent: 'npm run *' }], 'userSettings'),
    ]

    expect(sessionPermissionUpdates('Bash', suggestions)).toEqual([
      addRules([{ toolName: 'Bash', ruleContent: 'touch *' }]),
      addRules([{ toolName: 'Bash', ruleContent: 'npm run *' }]),
    ])
  })

  it('keeps scoped WebFetch and exact MCP tool rules as session-only while dropping unscoped broad rules', () => {
    expect(
      sessionPermissionUpdates('WebFetch', [
        addRules([{ toolName: 'WebFetch', ruleContent: 'domain:example.com' }], 'localSettings'),
        addRules([{ toolName: 'WebFetch' }], 'localSettings'),
      ]),
    ).toEqual([addRules([{ toolName: 'WebFetch', ruleContent: 'domain:example.com' }])])

    expect(
      sessionPermissionUpdates('mcp__github__list_issues', [
        addRules(
          [
            { toolName: 'mcp__github__list_issues' },
            { toolName: 'mcp__github' },
            { toolName: 'mcp__github__list_issues', ruleContent: '**' },
          ],
          'cliArg',
        ),
      ]),
    ).toEqual([addRules([{ toolName: 'mcp__github__list_issues' }])])
  })

  it('returns only session-scoped allow rules for Bash approve-session and degrades Write setMode to a one-time allow', async () => {
    const { adapter, inputs, events } = liveAdapter()
    const thread = await adapter.startThread('/repo', { approval: 'ask' })
    await adapter.sendTurn(thread.id, 'Run touch')
    const canUseTool = inputs[0]!.options.canUseTool!

    const approveSession = (
      toolName: string,
      input: Record<string, unknown>,
      toolUseID: string,
      suggestions: PermissionUpdate[],
    ) => {
      const priorApprovals = events.filter((e) => e.type === 'approval.requested').length
      const pending = canUseTool(toolName, input, {
        signal: new AbortController().signal,
        toolUseID,
        suggestions,
      })
      const req = events.filter((e) => e.type === 'approval.requested')[priorApprovals]
      if (req?.type !== 'approval.requested') throw new Error(`missing ${toolName} approval`)
      adapter.respondToApproval(req.request.id, 'approve-session')
      return pending
    }

    await expect(
      approveSession('Bash', { command: 'touch t1' }, 'tool-bash', [
        addRules([{ toolName: 'Bash', ruleContent: 'touch *' }], 'localSettings'),
        { type: 'addDirectories', directories: ['/repo'], destination: 'session' },
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      ]),
    ).resolves.toEqual({
      behavior: 'allow',
      updatedInput: { command: 'touch t1' },
      updatedPermissions: [addRules([{ toolName: 'Bash', ruleContent: 'touch *' }])],
      toolUseID: 'tool-bash',
      decisionClassification: 'user_permanent',
    })

    const writeResult = await approveSession(
      'Write',
      { file_path: '/repo/a.txt', content: 'hi' },
      'tool-write',
      [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
    )
    expect(writeResult).toEqual({
      behavior: 'allow',
      updatedInput: { file_path: '/repo/a.txt', content: 'hi' },
      toolUseID: 'tool-write',
      decisionClassification: 'user_temporary',
    })
    expect(writeResult).not.toHaveProperty('updatedPermissions')
  })

  it('remembers "for this session" for the one file its card named, and for nothing else', async () => {
    const { adapter, inputs, events } = liveAdapter()
    const thread = await adapter.startThread('/repo', { approval: 'ask' })
    await adapter.sendTurn(thread.id, 'Edit it')
    const canUseTool = inputs[0]!.options.canUseTool!
    const acceptEdits: PermissionUpdate = {
      type: 'setMode',
      mode: 'acceptEdits',
      destination: 'session',
    }
    const asked = () => events.flatMap((e) => (e.type === 'approval.requested' ? [e.request] : []))
    /** Whether the edit was put to the user; `answer` is what they say to it. */
    const asks = async (
      toolName: string,
      input: Record<string, unknown>,
      answer: 'approve-session' | 'deny' = 'deny',
      more: { blockedPath?: string; suggestions?: PermissionUpdate[] } = {},
    ) => {
      const before = asked().length
      const result = canUseTool(toolName, input, {
        signal: new AbortController().signal,
        toolUseID: crypto.randomUUID(),
        suggestions: [acceptEdits],
        ...more,
      })
      await tick()
      const request = asked()[before]
      if (request) adapter.respondToApproval(request.id, answer)
      expect((await result)?.behavior).toBe(request && answer === 'deny' ? 'deny' : 'allow')
      return request !== undefined
    }
    const file = { file_path: '/repo/a.txt' }

    expect(await asks('Edit', file, 'approve-session')).toBe(true)
    expect(await asks('Edit', file)).toBe(false)
    expect(await asks('Write', { ...file, content: 'new' })).toBe(false)

    expect(await asks('Edit', { file_path: '/repo/b.txt' })).toBe(true)
    expect(await asks('Bash', { command: 'rm /repo/a.txt' })).toBe(true)
    expect(await asks('NotebookEdit', { notebook_path: '/repo/a.txt' })).toBe(true)
    // Claude no longer takes it for an ordinary file of the project.
    expect(await asks('Edit', file, 'deny', { suggestions: [] })).toBe(true)
    expect(await asks('Edit', file, 'deny', { blockedPath: '/etc/hosts' })).toBe(true)

    await adapter.setApproval('ask')
    expect(await asks('Edit', file)).toBe(true)
  })

  it.each(['sdk', 'cli'] as const)(
    'sends only session-scoped addRules over the wire through the %s runtime',
    async (runtime: ClaudeRuntime) => {
      const { adapter, events, controls } = cliAdapter(runtime)
      const thread = await adapter.startThread(process.cwd(), { approval: 'ask' })
      const turnId = await adapter.sendTurn(thread.id, 'Run suggest-tool')
      const request = await waitFor(events, (e) =>
        e.type === 'approval.requested' ? e.request : undefined,
      )
      adapter.respondToApproval(request.id, 'approve-session')
      const status = await waitFor(events, (e) =>
        e.type === 'turn.completed' && e.turnId === turnId ? e.status : undefined,
      )
      expect(status).toBe('completed')

      const answer = controls().find((entry) => entry.kind === 'can_use_tool_answer')?.answer as
        Record<string, unknown> | undefined
      expect(answer).toMatchObject({
        behavior: 'allow',
        updatedPermissions: [addRules([{ toolName: 'Bash', ruleContent: 'touch *' }])],
      })
    },
    20_000,
  )
})

describe('S008: live effort and serviceTier updates preserve background work', () => {
  it('computes exact applyFlagSettings patches for every effort and Ultracode transition', () => {
    const cases: Array<
      [
        Parameters<typeof claudeLiveEffortSettings>[0],
        Parameters<typeof claudeLiveEffortSettings>[1],
        ReturnType<typeof claudeLiveEffortSettings>,
      ]
    > = [
      [{ effort: 'low' }, { effort: 'high' }, { effortLevel: 'high' }],
      [{ effort: 'high' }, { effort: undefined }, { effortLevel: null }],
      [{ effort: 'medium' }, { effort: 'medium', serviceTier: 'ultracode' }, { ultracode: true }],
      [{ effort: 'medium', serviceTier: 'ultracode' }, { effort: 'medium' }, { ultracode: false }],
      [
        { effort: 'medium', serviceTier: 'ultracode' },
        { effort: 'max', serviceTier: 'ultracode' },
        { effortLevel: 'max', ultracode: true },
      ],
      [{ effort: 'max' }, { effort: 'ultracode' }, { effortLevel: 'xhigh', ultracode: true }],
      [{ effort: 'ultracode' }, { effort: 'high' }, { effortLevel: 'high', ultracode: false }],
      [{ effort: 'ultracode' }, { effort: 'xhigh', serviceTier: 'ultracode' }, undefined],
      [
        { effort: 'high', serviceTier: 'ultracode' },
        { effort: undefined, serviceTier: undefined },
        { effortLevel: null, ultracode: false },
      ],
    ]
    for (const [previous, next, expected] of cases) {
      expect(claudeLiveEffortSettings(previous, next)).toEqual(expected)
    }
  })

  it('updates effort, model without effort, and Ultracode live without restarting or killing background work', async () => {
    const { adapter, queries, events, lost } = liveAdapter()
    const thread = await adapter.startThread('/repo', {
      model: 'claude-opus-5-5',
      effort: 'low',
    })
    await adapter.sendTurn(thread.id, 'Start dev server')
    const query = queries[0]!
    await emitBackgroundTurn(query)
    expect(adapter.hasBackgroundWork()).toBe(true)
    expect(adapter.backgroundTaskList()).toMatchObject([{ id: 'bg-dev', description: 'pnpm dev' }])

    const runLiveTurn = async (
      prompt: string,
      opts: Parameters<ClaudeCodeAdapter['prepareTurn']>[1],
      finish = true,
    ) => {
      await adapter.prepareTurn(thread.id, opts)
      await adapter.sendTurn(thread.id, prompt, [], opts)
      expect(queries).toHaveLength(1)
      expect(adapter.hasBackgroundWork()).toBe(true)
      if (finish) {
        query.emitMessage(resultMessage())
        await tick()
      }
    }

    // 1. Change effort live.
    await runLiveTurn('Check status', { effort: 'high' })
    expect(query.appliedFlags).toEqual([{ effortLevel: 'high' }])

    // 2. Turn Ultracode on live.
    await runLiveTurn('Go deep', { effort: 'high', serviceTier: 'ultracode' })
    expect(query.appliedFlags).toEqual([{ effortLevel: 'high' }, { ultracode: true }])

    // 3. Switch to a model without effort levels (model + effort + serviceTier all change together).
    await runLiveTurn(
      'Quick answer',
      { model: 'claude-haiku-4-5', effort: undefined, serviceTier: undefined },
      false,
    )
    expect(query.modelsSet).toEqual(['claude-haiku-4-5'])
    expect(query.appliedFlags).toEqual([
      { effortLevel: 'high' },
      { ultracode: true },
      { effortLevel: null, ultracode: false },
    ])
    // Model switch precedes flag update so effort validates against the target model.
    expect(query.events.slice(-2)).toEqual([
      'model:claude-haiku-4-5',
      'flags:{"effortLevel":null,"ultracode":false}',
    ])
    expect(lost).not.toHaveBeenCalled()
    expect(events.filter((e) => e.type === 'item.completed' && e.item.type === 'notice')).toEqual(
      [],
    )
  })

  it('keeps the previous effort and the running server if live configuration fails', async () => {
    const { adapter, queries, lost } = liveAdapter({
      failLiveFlags: 'unknown apply_flag_settings',
    })
    const thread = await adapter.startThread('/repo', { effort: 'low' })
    await adapter.sendTurn(thread.id, 'Start server')
    await emitBackgroundTurn(queries[0]!)

    await expect(adapter.prepareTurn(thread.id, { effort: 'high' })).rejects.toThrow(
      'Keep the current effort',
    )
    expect(queries).toHaveLength(1)
    expect(lost).not.toHaveBeenCalled()
    expect(adapter.hasBackgroundWork()).toBe(true)
    await adapter.sendTurn(thread.id, 'Continue', [], { effort: 'low' })
    expect(queries).toHaveLength(1)
  })

  it.each(['sdk', 'cli'] as const)(
    'applies effort and Ultracode live over the wire without killing background work in the %s runtime',
    async (runtime: ClaudeRuntime) => {
      const { adapter, events, lost, launches, controls } = cliAdapter(runtime)
      const thread = await adapter.startThread(process.cwd(), { effort: 'low' })
      const first = await adapter.sendTurn(thread.id, 'Run the check in the background')
      expect(adapter.isPromptTurn(first)).toBe(true)
      await waitFor(events, (e) =>
        e.type === 'turn.completed' && e.turnId === first ? e.status : undefined,
      )
      expect(adapter.hasBackgroundWork()).toBe(true)

      // Change effort and turn Ultracode on while the background command is still running.
      await adapter.prepareTurn(thread.id, { effort: 'high', serviceTier: 'ultracode' })
      expect(launches()).toHaveLength(1)
      expect(adapter.hasBackgroundWork()).toBe(true)
      expect(lost).not.toHaveBeenCalled()

      // The background task still finishes and triggers its own report turn.
      const own = await waitFor(events, (e) =>
        e.type === 'turn.started' && e.turn.id !== first ? e.turn.id : undefined,
      )
      const ownStatus = await waitFor(events, (e) =>
        e.type === 'turn.completed' && e.turnId === own ? e.status : undefined,
      )
      expect(adapter.isPromptTurn(own)).toBe(false)
      expect(ownStatus).toBe('completed')
      expect(launches()).toHaveLength(1)
      expect(controls()).toContainEqual({
        kind: 'apply_flag_settings',
        settings: { effortLevel: 'high', ultracode: true },
      })
    },
    20_000,
  )
})

describe('S027: slash commands and skills sent with images put images first and text last', () => {
  it('places multiple images in attachment order before the command text and non-image paths', async () => {
    const dir = tempDir('harness-claude-s027-')
    const first = path.join(dir, 'first.png')
    const second = path.join(dir, 'second.jpg')
    const notes = path.join(dir, 'notes.md')
    writeFileSync(first, 'png-1')
    writeFileSync(second, 'jpg-2')
    writeFileSync(notes, '# notes')

    const msg = await claudeUserMessage('/review this screen', [first, notes, second])
    expect(msg.message.content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64('png-1') } },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64('jpg-2') } },
      {
        type: 'text',
        text: `/review this screen\n\nAttached file paths:\n- ${JSON.stringify(notes)}`,
      },
    ])

    // History reading still extracts both the words and every attachment regardless of block order.
    const items = historyItems(
      { type: 'user', uuid: 'u1', message: msg.message },
      'turn-1',
      1_000,
      new Map(),
    )
    expect(items).toEqual([
      expect.objectContaining({
        role: 'user',
        text: '/review this screen',
        attachments: [
          `data:image/png;base64,${b64('png-1')}`,
          `data:image/jpeg;base64,${b64('jpg-2')}`,
          notes,
        ],
      }),
    ])
  })
})

describe('S079: missing saved Claude sessions propagate provider_session_missing', () => {
  it('throws provider_session_missing when stderr carries No conversation found with session ID and preserves startExitCode', async () => {
    const { adapter, inputs } = liveAdapter({
      failInit: (opts) =>
        Object.assign(new Error('Claude Code process exited with code 1'), {
          startExitCode: 1,
          startExitDetail: `No conversation found with session ID: ${opts.resume}`,
        }),
    })
    const sessionId = crypto.randomUUID()
    await expect(adapter.resumeThread(`claude-${sessionId}`, '/repo')).rejects.toMatchObject({
      code: 'provider_session_missing',
      startExitCode: 1,
      startExitDetail: `No conversation found with session ID: ${sessionId}`,
    })
    expect(inputs).toHaveLength(1)
  })

  it('does not set provider_session_missing on unrelated resume failures', async () => {
    const { adapter } = liveAdapter({
      failInit: () => new Error('Claude Code returned an error result: Account session expired'),
    })
    const failure = adapter.resumeThread(`claude-${crypto.randomUUID()}`, '/repo')
    await expect(failure).rejects.toThrow('Account session expired')
    await expect(failure).rejects.not.toMatchObject({ code: 'provider_session_missing' })
  })

  it('keeps forkThread rejecting without provider_session_missing and deletes the copied transcript', async () => {
    const savedId = '55555555-5555-4555-8555-555555555555'
    const from = tempDir('harness-claude-s079-from-')
    const accountHome = tempDir('harness-claude-s079-home-')
    mkdirSync(path.join(from, 'projects', '-elsewhere'), { recursive: true })
    writeFileSync(
      path.join(from, 'projects', '-elsewhere', `${savedId}.jsonl`),
      `${JSON.stringify({ type: 'user', uuid: 'u1', sessionId: savedId, message: { role: 'user', content: 'Hello' } })}\n`,
    )

    const { adapter, inputs } = liveAdapter({
      accountHome,
      failInit: (opts) =>
        new Error(
          `Claude Code returned an error result: No conversation found with session ID: ${opts.resume}`,
        ),
    })

    const failure = adapter.forkThread('/repo', {
      threadId: `claude-${savedId}`,
      accountHome: from,
    })
    await expect(failure).rejects.toThrow('No conversation found')
    await expect(failure).rejects.not.toMatchObject({ code: 'provider_session_missing' })
    expect(inputs).toHaveLength(1)
    expect(readdirSync(path.join(accountHome, 'projects', claudeProjectFolder('/repo')!))).toEqual(
      [],
    )
  })
})
