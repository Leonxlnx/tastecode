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
import { claudeProjectFolder } from './session-copy.js'
import { historyItems } from './history-items.js'
import type { ClaudeQueryFactory, ClaudeQueryRuntime, ClaudeSpawn } from './sdk-runtime.js'

const FAKE_CLI = fileURLToPath(new URL('./fixtures/fake-claude-cli.mjs', import.meta.url))

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

function resultMessage(isError: boolean): SDKMessage {
  return {
    type: 'result',
    subtype: isError ? 'error_during_execution' : 'success',
    is_error: isError,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    ...(isError ? { errors: ['failed'] } : { result: 'ok' }),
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
  } as unknown as SDKMessage
}

class LiveFakeQuery implements ClaudeQueryRuntime {
  readonly #messages: SDKMessage[] = []
  readonly #waiters: Array<(result: IteratorResult<SDKMessage>) => void> = []
  closed = false
  readonly modelsSet: Array<string | undefined> = []
  readonly appliedFlags: Array<Record<string, unknown>> = []
  readonly events: string[] = []
  applyFlagSettings?: NonNullable<ClaudeQueryRuntime['applyFlagSettings']>

  constructor(options: { supportLiveFlags?: boolean; failLiveFlags?: string } = {}) {
    if (options.supportLiveFlags !== false) {
      this.applyFlagSettings = async (settings) => {
        this.events.push(`flags:${JSON.stringify(settings)}`)
        if (options.failLiveFlags) throw new Error(options.failLiveFlags)
        this.appliedFlags.push({ ...settings })
      }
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

  async interrupt() {
    return undefined
  }

  async setModel(model?: string): Promise<void> {
    this.events.push(`model:${model ?? 'undefined'}`)
    this.modelsSet.push(model)
  }

  async setPermissionMode(): Promise<void> {}

  async supportedModels(): Promise<ModelInfo[]> {
    return []
  }

  async mcpServerStatus(): Promise<McpServerStatus[]> {
    return []
  }

  async setMcpServers() {
    return { added: [], removed: [], errors: {} }
  }

  async supportedCommands() {
    return []
  }

  async initializationResult(): Promise<SDKControlInitializeResponse> {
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

function liveHarness(options: { supportLiveFlags?: boolean; failLiveFlags?: string } = {}) {
  const inputs: Array<{ prompt: AsyncIterable<SDKUserMessage>; options: Options }> = []
  const queries: LiveFakeQuery[] = []
  const createQuery: ClaudeQueryFactory = (input) => {
    inputs.push(input)
    const query = new LiveFakeQuery(options)
    queries.push(query)
    return query
  }
  return { inputs, queries, createQuery }
}

function fakeCliHarness() {
  const dir = tempDir('harness-claude-fix115-')
  const launchLog = path.join(dir, 'launches.jsonl')
  const controlLog = path.join(dir, 'controls.jsonl')
  const spawn: ClaudeSpawn = (command, args, options = {}) => {
    expect(command).toBe('claude')
    return spawnCli(process.execPath, [FAKE_CLI, ...args], {
      ...options,
      env: {
        ...options.env,
        FAKE_CLAUDE_LOG: launchLog,
        FAKE_CLAUDE_CONTROLS: controlLog,
      },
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
    spawn,
    environment,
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

describe('S007 & S012: session approval permissions never broaden or persist', () => {
  it('filters setMode, directory grants, non-allow/non-add updates, cross-tool and wildcard rules, and rewrites destination to session', () => {
    const suggestions: PermissionUpdate[] = [
      {
        type: 'addRules',
        rules: [
          { toolName: 'Bash', ruleContent: 'touch *' },
          { toolName: 'Bash', ruleContent: '*' },
          { toolName: 'Bash' },
          { toolName: 'Write', ruleContent: '/repo/a.txt' },
        ],
        behavior: 'allow',
        destination: 'localSettings',
      },
      {
        type: 'addDirectories',
        directories: ['/repo'],
        destination: 'session',
      },
      {
        type: 'setMode',
        mode: 'acceptEdits',
        destination: 'session',
      },
      {
        type: 'replaceRules',
        rules: [{ toolName: 'Bash', ruleContent: 'touch *' }],
        behavior: 'allow',
        destination: 'projectSettings',
      },
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'npm run *' }],
        behavior: 'allow',
        destination: 'userSettings',
      },
    ]

    expect(sessionPermissionUpdates('Bash', suggestions)).toEqual([
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'touch *' }],
        behavior: 'allow',
        destination: 'session',
      },
      {
        type: 'addRules',
        rules: [{ toolName: 'Bash', ruleContent: 'npm run *' }],
        behavior: 'allow',
        destination: 'session',
      },
    ])
  })

  it('keeps scoped WebFetch and exact MCP tool rules as session-only while dropping unscoped broad rules', () => {
    expect(
      sessionPermissionUpdates('WebFetch', [
        {
          type: 'addRules',
          rules: [{ toolName: 'WebFetch', ruleContent: 'domain:example.com' }],
          behavior: 'allow',
          destination: 'localSettings',
        },
        {
          type: 'addRules',
          rules: [{ toolName: 'WebFetch' }],
          behavior: 'allow',
          destination: 'localSettings',
        },
      ]),
    ).toEqual([
      {
        type: 'addRules',
        rules: [{ toolName: 'WebFetch', ruleContent: 'domain:example.com' }],
        behavior: 'allow',
        destination: 'session',
      },
    ])

    expect(
      sessionPermissionUpdates('mcp__github__list_issues', [
        {
          type: 'addRules',
          rules: [
            { toolName: 'mcp__github__list_issues' },
            { toolName: 'mcp__github' },
            { toolName: 'mcp__github__list_issues', ruleContent: '**' },
          ],
          behavior: 'allow',
          destination: 'cliArg',
        },
      ]),
    ).toEqual([
      {
        type: 'addRules',
        rules: [{ toolName: 'mcp__github__list_issues' }],
        behavior: 'allow',
        destination: 'session',
      },
    ])
  })

  it('returns only session-scoped allow rules for Bash approve-session and degrades Write setMode to a one-time allow', async () => {
    const fake = liveHarness()
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo', { approval: 'ask' })
      await adapter.sendTurn(thread.id, 'Run touch')
      const canUseTool = fake.inputs[0]!.options.canUseTool!

      const bashPending = canUseTool(
        'Bash',
        { command: 'touch t1' },
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-bash',
          suggestions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Bash', ruleContent: 'touch *' }],
              behavior: 'allow',
              destination: 'localSettings',
            },
            { type: 'addDirectories', directories: ['/repo'], destination: 'session' },
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ],
        },
      )
      const bashReq = events.find((e) => e.type === 'approval.requested')
      if (bashReq?.type !== 'approval.requested') throw new Error('missing Bash approval')
      adapter.respondToApproval(bashReq.request.id, 'approve-session')

      await expect(bashPending).resolves.toEqual({
        behavior: 'allow',
        updatedInput: { command: 'touch t1' },
        updatedPermissions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'Bash', ruleContent: 'touch *' }],
            behavior: 'allow',
            destination: 'session',
          },
        ],
        toolUseID: 'tool-bash',
        decisionClassification: 'user_permanent',
      })

      const writePending = canUseTool(
        'Write',
        { file_path: '/repo/a.txt', content: 'hi' },
        {
          signal: new AbortController().signal,
          toolUseID: 'tool-write',
          suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
        },
      )
      const writeReq = events.filter((e) => e.type === 'approval.requested')[1]
      if (writeReq?.type !== 'approval.requested') throw new Error('missing Write approval')
      adapter.respondToApproval(writeReq.request.id, 'approve-session')

      const writeResult = await writePending
      expect(writeResult).toEqual({
        behavior: 'allow',
        updatedInput: { file_path: '/repo/a.txt', content: 'hi' },
        toolUseID: 'tool-write',
        decisionClassification: 'user_temporary',
      })
      expect(writeResult).not.toHaveProperty('updatedPermissions')
    } finally {
      await adapter.dispose()
    }
  })

  it.each(['sdk', 'cli'] as const)(
    'sends only session-scoped addRules over the wire through the %s runtime',
    async (runtime: ClaudeRuntime) => {
      const fake = fakeCliHarness()
      const adapter = new ClaudeCodeAdapter({
        runtime,
        spawn: fake.spawn,
        environment: fake.environment,
      })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      try {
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

        const answer = fake.controls().find((entry) => entry.kind === 'can_use_tool_answer')
          ?.answer as Record<string, unknown>
        expect(answer).toMatchObject({
          behavior: 'allow',
          updatedPermissions: [
            {
              type: 'addRules',
              rules: [{ toolName: 'Bash', ruleContent: 'touch *' }],
              behavior: 'allow',
              destination: 'session',
            },
          ],
        })
      } finally {
        await adapter.dispose()
      }
    },
    20_000,
  )
})

describe('S008: live effort and serviceTier updates preserve background work', () => {
  it('computes exact applyFlagSettings patches for every effort and Ultracode transition', () => {
    expect(claudeLiveEffortSettings({ effort: 'low' }, { effort: 'high' })).toEqual({
      effortLevel: 'high',
    })
    expect(claudeLiveEffortSettings({ effort: 'high' }, { effort: undefined })).toEqual({
      effortLevel: null,
    })
    expect(
      claudeLiveEffortSettings(
        { effort: 'medium' },
        { effort: 'medium', serviceTier: 'ultracode' },
      ),
    ).toEqual({ ultracode: true })
    expect(
      claudeLiveEffortSettings(
        { effort: 'medium', serviceTier: 'ultracode' },
        { effort: 'medium' },
      ),
    ).toEqual({ ultracode: false })
    expect(
      claudeLiveEffortSettings(
        { effort: 'medium', serviceTier: 'ultracode' },
        { effort: 'max', serviceTier: 'ultracode' },
      ),
    ).toEqual({ effortLevel: 'max', ultracode: true })
    expect(claudeLiveEffortSettings({ effort: 'max' }, { effort: 'ultracode' })).toEqual({
      effortLevel: 'xhigh',
      ultracode: true,
    })
    expect(claudeLiveEffortSettings({ effort: 'ultracode' }, { effort: 'high' })).toEqual({
      effortLevel: 'high',
      ultracode: false,
    })
    expect(
      claudeLiveEffortSettings(
        { effort: 'ultracode' },
        { effort: 'xhigh', serviceTier: 'ultracode' },
      ),
    ).toBeUndefined()
    expect(
      claudeLiveEffortSettings(
        { effort: 'high', serviceTier: 'ultracode' },
        { effort: undefined, serviceTier: undefined },
      ),
    ).toEqual({ effortLevel: null, ultracode: false })
  })

  it('updates effort, model without effort, and Ultracode live without restarting or killing background work', async () => {
    const fake = liveHarness({ supportLiveFlags: true })
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const lost = vi.fn()
    const events: DomainEvent[] = []
    adapter.on('backgroundTasksLost', lost)
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo', {
        model: 'claude-opus-5-5',
        effort: 'low',
      })
      await adapter.sendTurn(thread.id, 'Start dev server')
      const query = fake.queries[0]!
      query.emitMessage({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'bg-dev', task_type: 'local_bash', description: 'pnpm dev' }],
        session_id: 'session-1',
        uuid: crypto.randomUUID(),
      } as unknown as SDKMessage)
      query.emitMessage(resultMessage(false))
      await tick()
      expect(adapter.hasBackgroundWork()).toBe(true)
      expect(adapter.backgroundTaskList()).toEqual([{ id: 'bg-dev', description: 'pnpm dev' }])

      // 1. Change effort live.
      await adapter.prepareTurn(thread.id, { effort: 'high' })
      await adapter.sendTurn(thread.id, 'Check status', [], { effort: 'high' })
      expect(fake.queries).toHaveLength(1)
      expect(adapter.hasBackgroundWork()).toBe(true)
      expect(query.appliedFlags).toEqual([{ effortLevel: 'high' }])
      query.emitMessage(resultMessage(false))
      await tick()

      // 2. Turn Ultracode on live.
      await adapter.prepareTurn(thread.id, { effort: 'high', serviceTier: 'ultracode' })
      await adapter.sendTurn(thread.id, 'Go deep', [], {
        effort: 'high',
        serviceTier: 'ultracode',
      })
      expect(fake.queries).toHaveLength(1)
      expect(adapter.hasBackgroundWork()).toBe(true)
      expect(query.appliedFlags).toEqual([{ effortLevel: 'high' }, { ultracode: true }])
      query.emitMessage(resultMessage(false))
      await tick()

      // 3. Switch to a model without effort levels (model + effort + serviceTier all change together).
      await adapter.prepareTurn(thread.id, {
        model: 'claude-haiku-4-5',
        effort: undefined,
        serviceTier: undefined,
      })
      await adapter.sendTurn(thread.id, 'Quick answer', [], {
        model: 'claude-haiku-4-5',
        effort: undefined,
        serviceTier: undefined,
      })
      expect(fake.queries).toHaveLength(1)
      expect(adapter.hasBackgroundWork()).toBe(true)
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
    } finally {
      await adapter.dispose()
    }
  })

  it('keeps the previous effort and the running server if live configuration fails', async () => {
    const fake = liveHarness({ failLiveFlags: 'unknown apply_flag_settings' })
    const adapter = new ClaudeCodeAdapter({ createQuery: fake.createQuery })
    const lost = vi.fn()
    const events: DomainEvent[] = []
    adapter.on('backgroundTasksLost', lost)
    adapter.on('event', (event) => events.push(event))
    try {
      const thread = await adapter.startThread('/repo', { effort: 'low' })
      await adapter.sendTurn(thread.id, 'Start server')
      fake.queries[0]!.emitMessage({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'bg-dev', task_type: 'local_bash', description: 'pnpm dev' }],
        session_id: 'session-1',
        uuid: crypto.randomUUID(),
      } as unknown as SDKMessage)
      fake.queries[0]!.emitMessage(resultMessage(false))
      await tick()

      await expect(adapter.prepareTurn(thread.id, { effort: 'high' })).rejects.toThrow(
        'Keep the current effort',
      )
      expect(fake.queries).toHaveLength(1)
      expect(lost).not.toHaveBeenCalled()
      expect(adapter.hasBackgroundWork()).toBe(true)
      await adapter.sendTurn(thread.id, 'Continue', [], { effort: 'low' })
      expect(fake.queries).toHaveLength(1)
    } finally {
      await adapter.dispose()
    }
  })

  it.each(['sdk', 'cli'] as const)(
    'applies effort and Ultracode live over the wire without killing background work in the %s runtime',
    async (runtime: ClaudeRuntime) => {
      const fake = fakeCliHarness()
      const adapter = new ClaudeCodeAdapter({
        runtime,
        spawn: fake.spawn,
        environment: fake.environment,
      })
      const events: DomainEvent[] = []
      const lost = vi.fn()
      adapter.on('event', (event) => events.push(event))
      adapter.on('backgroundTasksLost', lost)
      try {
        const thread = await adapter.startThread(process.cwd(), { effort: 'low' })
        const first = await adapter.sendTurn(thread.id, 'Run the check in the background')
        expect(adapter.isPromptTurn(first)).toBe(true)
        await waitFor(events, (e) =>
          e.type === 'turn.completed' && e.turnId === first ? e.status : undefined,
        )
        expect(adapter.hasBackgroundWork()).toBe(true)

        // Change effort and turn Ultracode on while the background command is still running.
        await adapter.prepareTurn(thread.id, { effort: 'high', serviceTier: 'ultracode' })
        expect(fake.launches()).toHaveLength(1)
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
        expect(fake.launches()).toHaveLength(1)
        expect(fake.controls()).toContainEqual({
          kind: 'apply_flag_settings',
          settings: { effortLevel: 'high', ultracode: true },
        })
      } finally {
        await adapter.dispose()
      }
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
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/png',
          data: Buffer.from('png-1').toString('base64'),
        },
      },
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/jpeg',
          data: Buffer.from('jpg-2').toString('base64'),
        },
      },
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
          `data:image/png;base64,${Buffer.from('png-1').toString('base64')}`,
          `data:image/jpeg;base64,${Buffer.from('jpg-2').toString('base64')}`,
          notes,
        ],
      }),
    ])
  })
})

describe('S079: missing saved Claude sessions propagate provider_session_missing', () => {
  it('throws provider_session_missing when stderr carries No conversation found with session ID and preserves startExitCode', async () => {
    const fake = liveHarness()
    const adapter = new ClaudeCodeAdapter({
      createQuery: (input) => {
        const query = fake.createQuery(input) as LiveFakeQuery
        vi.spyOn(query, 'initializationResult').mockRejectedValue(
          Object.assign(new Error('Claude Code process exited with code 1'), {
            startExitCode: 1,
            startExitDetail: `No conversation found with session ID: ${input.options.resume}`,
          }),
        )
        return query
      },
    })
    const sessionId = crypto.randomUUID()
    try {
      await expect(adapter.resumeThread(`claude-${sessionId}`, '/repo')).rejects.toMatchObject({
        code: 'provider_session_missing',
        startExitCode: 1,
        startExitDetail: `No conversation found with session ID: ${sessionId}`,
      })
      expect(fake.inputs).toHaveLength(1)
    } finally {
      await adapter.dispose()
    }
  })

  it('does not set provider_session_missing on unrelated resume failures', async () => {
    const fake = liveHarness()
    const adapter = new ClaudeCodeAdapter({
      createQuery: (input) => {
        const query = fake.createQuery(input) as LiveFakeQuery
        vi.spyOn(query, 'initializationResult').mockRejectedValue(
          new Error('Claude Code returned an error result: Account session expired'),
        )
        return query
      },
    })
    try {
      const failure = adapter.resumeThread(`claude-${crypto.randomUUID()}`, '/repo')
      await expect(failure).rejects.toThrow('Account session expired')
      await expect(failure).rejects.not.toMatchObject({ code: 'provider_session_missing' })
    } finally {
      await adapter.dispose()
    }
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

    const fake = liveHarness()
    const adapter = new ClaudeCodeAdapter({
      accountHome,
      createQuery: (input) => {
        const query = fake.createQuery(input) as LiveFakeQuery
        vi.spyOn(query, 'initializationResult').mockRejectedValue(
          new Error(
            `Claude Code returned an error result: No conversation found with session ID: ${input.options.resume}`,
          ),
        )
        return query
      },
    })

    const failure = adapter.forkThread('/repo', {
      threadId: `claude-${savedId}`,
      accountHome: from,
    })
    await expect(failure).rejects.toThrow('No conversation found')
    await expect(failure).rejects.not.toMatchObject({ code: 'provider_session_missing' })
    expect(fake.inputs).toHaveLength(1)
    expect(readdirSync(path.join(accountHome, 'projects', claudeProjectFolder('/repo')!))).toEqual(
      [],
    )
  })
})
