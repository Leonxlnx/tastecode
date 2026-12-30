import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type {
  BackgroundModelPreference,
  Capabilities,
  DomainEvent,
  Model,
} from '@harness/contracts'
import type { AgentSession, ProviderRuntime, StartOptions, TurnOptions } from './adapters.js'
import {
  cleanGeneratedCommitMessage,
  cleanGeneratedTitle,
  commitMessagePrompt,
  resolveBackgroundModel,
  resolveBackgroundModelFrom,
  runBackgroundCompletion,
  type AvailableBackgroundModelSource,
  type BackgroundModelSourceLoader,
} from './background-model.js'
import { StartupCleanupError } from './provider-session.js'

const model = (id: string, reasoningEfforts: string[] = [], isDefault = false): Model => ({
  id,
  displayName: id,
  isDefault,
  reasoningEfforts,
  serviceTiers: [],
})

describe('background model resolution', () => {
  it.each([
    ['priority', 'priority'],
    ['standard', 'standard'],
    ['unsupported', undefined],
    [undefined, undefined],
  ])('resolves the supported speed %s as %s', (requested, expected) => {
    const resolved = resolveBackgroundModel(
      {
        mode: 'manual',
        target: { provider: 'codex', model: 'gpt-5.6-luna', serviceTier: requested },
      },
      [
        {
          id: 'codex',
          displayName: 'Codex',
          provider: 'codex',
          models: [
            {
              ...model('gpt-5.6-luna', ['low']),
              serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Faster responses' }],
              defaultServiceTier: 'standard',
            },
          ],
        },
      ],
    )
    expect(resolved?.serviceTier).toBe(expected)
  })

  it('prefers the newest Haiku at medium through Claude Code', () => {
    const sources: AvailableBackgroundModelSource[] = [
      {
        id: 'codex',
        displayName: 'Codex',
        provider: 'codex',
        codexSubscription: true,
        models: [model('gpt-6-luna', ['low', 'medium', 'high'])],
      },
      {
        id: 'claude-code',
        displayName: 'Claude Code',
        provider: 'claude-code',
        models: [
          model('claude-opus-5-5', ['low', 'medium', 'high'], true),
          model('claude-haiku-5-5', ['low', 'medium', 'high']),
          model('claude-haiku-4-5'),
        ],
      },
      {
        id: 'grok',
        displayName: 'Grok',
        provider: 'grok',
        models: [model('grok-4.6', ['low', 'high'])],
      },
    ]

    expect(resolveBackgroundModel({ mode: 'automatic' }, sources)).toEqual({
      provider: 'claude-code',
      model: 'claude-haiku-5-5',
      effort: 'medium',
      sourceName: 'Claude Code',
      automatic: true,
    })
  })

  it('prefers Luna medium for a ChatGPT-authenticated Codex source without Claude Code', () => {
    const sources: AvailableBackgroundModelSource[] = [
      {
        id: 'codex',
        displayName: 'Codex',
        provider: 'codex',
        codexSubscription: true,
        models: [
          model('gpt-5.6-luna', ['low', 'medium', 'high']),
          model('gpt-6-luna', ['low', 'medium', 'high']),
        ],
      },
      {
        id: 'claude-code',
        displayName: 'Claude Code',
        provider: 'claude-code',
        models: [model('claude-sonnet-5-5', ['low', 'medium', 'high'])],
      },
      {
        id: 'grok',
        displayName: 'Grok',
        provider: 'grok',
        models: [model('grok-4.6', ['low', 'high'])],
      },
    ]

    expect(resolveBackgroundModel({ mode: 'automatic' }, sources)).toEqual({
      provider: 'codex',
      model: 'gpt-6-luna',
      effort: 'medium',
      sourceName: 'Codex',
      automatic: true,
    })
  })

  it('prefers Grok 4.6 at low without Claude Code Haiku or a Codex subscription', () => {
    const sources: AvailableBackgroundModelSource[] = [
      {
        id: 'claude-code:fork',
        displayName: 'Claude fork',
        provider: 'claude-code',
        agent: 'fork',
        models: [model('claude-haiku-4-5', ['minimal', 'low'])],
      },
      {
        id: 'grok',
        displayName: 'Grok',
        provider: 'grok',
        models: [
          model('grok-4.5', ['low', 'medium', 'high'], true),
          model('grok-4.6', ['low', 'medium', 'high', 'xhigh']),
        ],
      },
    ]

    expect(resolveBackgroundModel({ mode: 'automatic' }, sources)).toEqual({
      provider: 'grok',
      model: 'grok-4.6',
      effort: 'low',
      sourceName: 'Grok',
      automatic: true,
    })
  })

  it('chooses the newest cost-oriented model and its lowest effort without Codex subscription', () => {
    const sources: AvailableBackgroundModelSource[] = [
      {
        id: 'codex',
        displayName: 'Codex API',
        provider: 'codex',
        codexSubscription: false,
        models: [model('gpt-5.6-pro', ['low', 'high'], true)],
      },
      {
        id: 'claude-code:fork',
        displayName: 'Claude fork',
        provider: 'claude-code',
        agent: 'fork',
        models: [
          model('claude-sonnet-5', ['low', 'high'], true),
          model('claude-haiku-3-5', ['low', 'high']),
          model('claude-haiku-4-5', ['minimal', 'low', 'high']),
        ],
      },
    ]

    expect(resolveBackgroundModel({ mode: 'automatic' }, sources)).toMatchObject({
      provider: 'claude-code',
      agent: 'fork',
      model: 'claude-haiku-4-5',
      effort: 'minimal',
      automatic: true,
    })
  })

  it('honors a manual source, model, and effort', () => {
    const preference: BackgroundModelPreference = {
      mode: 'manual',
      target: { provider: 'grok', model: 'grok-code-fast-1', effort: 'high' },
    }
    const sources: AvailableBackgroundModelSource[] = [
      {
        id: 'grok',
        displayName: 'Grok',
        provider: 'grok',
        models: [model('grok-code-fast-1', ['low', 'high'])],
      },
    ]

    expect(resolveBackgroundModel(preference, sources)).toMatchObject({
      provider: 'grok',
      model: 'grok-code-fast-1',
      effort: 'high',
      automatic: false,
    })
  })
})

describe('staged background model resolution', () => {
  type Entry = {
    provider: AvailableBackgroundModelSource['provider']
    agent?: string
    /** Absent when the source is signed out or has no models. */
    models?: Model[]
    codexSubscription?: boolean
    /** Answers after the later sources, to show completion order does not matter. */
    slow?: boolean
  }

  const sourceOf = (entry: Entry): AvailableBackgroundModelSource | undefined =>
    entry.models && {
      id: entry.agent ? `${entry.provider}:${entry.agent}` : entry.provider,
      displayName: entry.agent ?? entry.provider,
      provider: entry.provider,
      ...(entry.agent ? { agent: entry.agent } : {}),
      models: entry.models,
      ...(entry.codexSubscription !== undefined
        ? { codexSubscription: entry.codexSubscription }
        : {}),
    }

  const claude: Entry = {
    provider: 'claude-code',
    models: [model('claude-haiku-5-5', ['low', 'medium', 'high'])],
  }
  const claudeOut: Entry = { provider: 'claude-code' }
  const sonnet: Entry = { provider: 'claude-code', models: [model('claude-sonnet-5-5', ['low'])] }
  const lunaPlan: Entry = {
    provider: 'codex',
    codexSubscription: true,
    models: [model('gpt-5.6-luna', ['low', 'medium', 'high'])],
  }
  const lunaKey: Entry = { ...lunaPlan, codexSubscription: false }
  const grok46: Entry = { provider: 'grok', models: [model('grok-4.6', ['low', 'high'])] }
  const grok45: Entry = { provider: 'grok', models: [model('grok-4.5', ['low', 'high'])] }
  const automatic: BackgroundModelPreference = { mode: 'automatic' }

  it.each<[string, BackgroundModelPreference, Entry[], string | undefined, string[]]>([
    [
      'a Claude Code Haiku reads Claude Code alone',
      automatic,
      [claude, lunaPlan, grok46],
      'claude-haiku-5-5',
      ['claude-code'],
    ],
    [
      'a signed-out Claude Code adds a subscription Luna',
      automatic,
      [claudeOut, lunaPlan, grok46],
      'gpt-5.6-luna',
      ['claude-code', 'codex'],
    ],
    [
      'a Claude Code without Haiku adds a subscription Luna',
      automatic,
      [sonnet, lunaPlan, grok46],
      'gpt-5.6-luna',
      ['claude-code', 'codex'],
    ],
    [
      'an API-key Codex adds Grok',
      automatic,
      [claudeOut, lunaKey, grok46],
      'grok-4.6',
      ['claude-code', 'codex', 'grok'],
    ],
    [
      'a signed-out Codex adds Grok',
      automatic,
      [claudeOut, { provider: 'codex', codexSubscription: true }, grok46],
      'grok-4.6',
      ['claude-code', 'codex', 'grok'],
    ],
    [
      'a subscription without Luna adds Grok',
      automatic,
      [claudeOut, { ...lunaPlan, models: [model('gpt-5.6', ['low'])] }, grok46],
      'grok-4.6',
      ['claude-code', 'codex', 'grok'],
    ],
    [
      'the cheapest fallback reads every source',
      automatic,
      [
        sonnet,
        { ...lunaKey, models: [model('gpt-5.6-pro', ['low'])] },
        grok45,
        { provider: 'codex', agent: 'fork', models: [model('gpt-4.1-mini', ['low'])] },
      ],
      'gpt-4.1-mini',
      ['claude-code', 'codex', 'grok', 'codex:fork'],
    ],
    [
      'a price and version tie goes to the earlier source',
      automatic,
      [
        { provider: 'codex', agent: 'first', models: [model('gpt-4.1-mini', ['low'])], slow: true },
        grok45,
        { provider: 'codex', agent: 'second', models: [model('gpt-4.1-mini', ['low'])] },
      ],
      'gpt-4.1-mini',
      ['codex:first', 'grok', 'codex:second'],
    ],
    [
      'a custom harness Haiku is no Claude Code pick',
      automatic,
      [{ ...claude, agent: 'fork' }, grok46],
      'grok-4.6',
      ['grok'],
    ],
    [
      'a custom harness Luna is no subscription pick',
      automatic,
      [{ ...lunaPlan, agent: 'fork' }, grok45],
      'gpt-5.6-luna',
      ['grok', 'codex:fork'],
    ],
    [
      'nothing available reads every source',
      automatic,
      [{ provider: 'claude-code' }, { provider: 'codex' }, { provider: 'grok' }],
      undefined,
      ['claude-code', 'codex', 'grok'],
    ],
    [
      'a manual target reads that source alone',
      { mode: 'manual', target: { provider: 'codex', model: 'gpt-5.6-luna' } },
      [claude, lunaPlan, grok46],
      'gpt-5.6-luna',
      ['codex'],
    ],
    [
      'a manual harness target reads that harness alone',
      { mode: 'manual', target: { provider: 'codex', agent: 'fork', model: 'gpt-5.6-luna' } },
      [claude, lunaPlan, { ...lunaPlan, agent: 'fork' }],
      'gpt-5.6-luna',
      ['codex:fork'],
    ],
    [
      'a missing manual model reads its source alone',
      { mode: 'manual', target: { provider: 'grok', model: 'grok-9' } },
      [claude, lunaPlan, grok46],
      undefined,
      ['grok'],
    ],
  ])('%s', async (_name, preference, entries, expectedModel, expectedReads) => {
    const reads: string[] = []
    const loaders: BackgroundModelSourceLoader[] = entries.map((entry) => ({
      provider: entry.provider,
      ...(entry.agent ? { agent: entry.agent } : {}),
      load: async () => {
        reads.push(entry.agent ? `${entry.provider}:${entry.agent}` : entry.provider)
        if (entry.slow) await new Promise((resolve) => setTimeout(resolve, 5))
        return sourceOf(entry)
      },
    }))
    const everySource = entries
      .map(sourceOf)
      .filter((source): source is AvailableBackgroundModelSource => source !== undefined)

    const staged = await resolveBackgroundModelFrom(preference, loaders)

    expect(staged).toEqual(resolveBackgroundModel(preference, everySource))
    expect(staged?.model).toBe(expectedModel)
    expect([...reads].sort()).toEqual([...expectedReads].sort())
  })
})

describe('background completion', () => {
  it.each([undefined, 'priority', 'standard'])(
    'passes speed %s to the session and turn, and disposes the temporary session',
    async (serviceTier) => {
      const session = new CompletingSession()
      let startOptions: StartOptions | undefined
      const runtime: ProviderRuntime = {
        async start(workspacePath, options) {
          startOptions = options
          return {
            thread: {
              id: 'background-thread',
              provider: 'codex',
              workspacePath,
              createdAt: 0,
            },
            session,
          }
        },
        async listModels() {
          return []
        },
      }

      await expect(
        runBackgroundCompletion({
          runtime,
          selection: {
            provider: 'codex',
            model: 'gpt-5.6-luna',
            effort: 'low',
            serviceTier,
            sourceName: 'Codex',
            automatic: true,
          },
          prompt: 'Write a title.',
        }),
      ).resolves.toBe('Generated title')
      expect(startOptions).toMatchObject({
        model: 'gpt-5.6-luna',
        effort: 'low',
        approval: 'ask',
        ephemeral: true,
        // A writing job never uses tools; their definitions stay out of its requests.
        toolless: true,
      })
      expect(session.disposed).toBe(true)
      expect(startOptions?.serviceTier).toBe(serviceTier)
      expect(session.turnOptions?.serviceTier).toBe(serviceTier)
    },
  )
})

describe('background completion deadline and cleanup', () => {
  const selection = {
    provider: 'codex' as const,
    model: 'gpt-5.6-luna',
    sourceName: 'Codex',
    automatic: true,
  }
  const runtimeWith = (start: ProviderRuntime['start']): ProviderRuntime => ({
    start,
    async listModels() {
      return []
    },
  })
  const startedWith = (session: AgentSession, workspacePath: string) => ({
    thread: { id: 'background-thread', provider: 'codex' as const, workspacePath, createdAt: 0 },
    session,
  })

  it('times out a stalled start and stops the session if it starts later', async () => {
    let finishStart!: () => void
    const session = new CompletingSession()
    let folder = ''
    const runtime = runtimeWith(
      (workspacePath) =>
        new Promise((resolve) => {
          folder = workspacePath
          finishStart = () => resolve(startedWith(session, workspacePath))
        }),
    )
    await expect(
      runBackgroundCompletion({ runtime, selection, prompt: 'Title.', timeoutMs: 20 }),
    ).rejects.toThrow('Background model timed out.')
    expect(existsSync(folder)).toBe(true)
    finishStart()
    await vi.waitFor(() => expect(session.disposed).toBe(true))
    await vi.waitFor(() => expect(existsSync(folder)).toBe(false))
  })

  it('times out a dispatch that never answers and bounds the interrupt', async () => {
    const session = new CompletingSession()
    session.sendTurn = () => new Promise(() => {})
    session.interrupt = vi.fn(() => new Promise<void>(() => {}))
    const runtime = runtimeWith(async (workspacePath) => startedWith(session, workspacePath))
    // The temporary folder is real I/O; only the deadline timers are faked.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const result = runBackgroundCompletion({
        runtime,
        selection,
        prompt: 'Title.',
        timeoutMs: 20,
      })
      const settled = expect(result).rejects.toThrow('Background model timed out.')
      await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0))
      await vi.advanceTimersByTimeAsync(20)
      await vi.waitFor(() => expect(session.interrupt).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(5_000)
      await settled
      expect(session.disposed).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports a failed cleanup and keeps the folder the process may still use', async () => {
    const session = new CompletingSession()
    session.dispose = () => Promise.reject(new Error('child survived'))
    let folder = ''
    const runtime = runtimeWith(async (workspacePath) => {
      folder = workspacePath
      return startedWith(session, workspacePath)
    })
    const failures: unknown[] = []
    await expect(
      runBackgroundCompletion({
        runtime,
        selection,
        prompt: 'Title.',
        onCleanupError: (error) => failures.push(error),
      }),
    ).resolves.toBe('Generated title')
    expect(failures).toEqual([new Error('child survived')])
    expect(existsSync(folder)).toBe(true)
  })

  it('stops a session whose startup cleanup failed and keeps the folder it may still use', async () => {
    const dispose = vi.fn(() => Promise.reject(new Error('child survived')))
    let folder = ''
    const runtime = runtimeWith(async (workspacePath) => {
      folder = workspacePath
      throw new StartupCleanupError(new Error('session/new failed'), new Error('kill failed'), {
        dispose,
      })
    })
    const failures: unknown[] = []
    await expect(
      runBackgroundCompletion({
        runtime,
        selection,
        prompt: 'Title.',
        onCleanupError: (error) => failures.push(error),
      }),
    ).rejects.toThrow('session/new failed')
    await vi.waitFor(() => expect(failures).toEqual([new Error('child survived')]))
    expect(dispose).toHaveBeenCalledOnce()
    expect(existsSync(folder)).toBe(true)
  })
})

describe('background output shaping', () => {
  it('removes fences and title decoration', () => {
    expect(cleanGeneratedTitle('```text\nTitle: Fix queue ordering.\n```', 'Fallback')).toBe(
      'Fix queue ordering',
    )
    expect(cleanGeneratedCommitMessage('```\nfix(queue): preserve order\n```')).toBe(
      'fix(queue): preserve order',
    )
  })

  it('strips the markdown a model wraps a title in', () => {
    expect(cleanGeneratedTitle('**Create notes.md with phone testing tips**', 'Fallback')).toBe(
      'Create notes.md with phone testing tips',
    )
    expect(cleanGeneratedTitle('## Title: _Fix queue ordering_', 'Fallback')).toBe(
      'Fix queue ordering',
    )
    expect(cleanGeneratedTitle('Keep snake_case_names', 'Fallback')).toBe('Keep snake_case_names')
  })

  it('drops the high surrogate when a generated title is cut inside an emoji', () => {
    expect(cleanGeneratedTitle('z'.repeat(59) + '🌊 tail', 'Fallback')).toBe('z'.repeat(59))
  })

  it('cuts a long ascii generated title at 60 code units', () => {
    expect(cleanGeneratedTitle('m'.repeat(80), 'Fallback')).toBe('m'.repeat(60))
  })

  it('takes the bold title from a title followed by an explanation', () => {
    expect(
      cleanGeneratedTitle(
        '**Quadratic formula and sum of integers**: Quadratic formula, Euler’s identity and more',
        'Fallback',
      ),
    ).toBe('Quadratic formula and sum of integers')
    expect(cleanGeneratedTitle('Fix the **upload** retry in `client.ts`', 'Fallback')).toBe(
      'Fix the upload retry in client.ts',
    )
  })

  it('cuts a long title after a whole word, without trailing punctuation', () => {
    expect(
      cleanGeneratedTitle(
        'Explain the quadratic formula, Euler identity, and integer sums with examples',
        'Fallback',
      ),
    ).toBe('Explain the quadratic formula, Euler identity, and integer')
  })

  // What a small model really answered, and what is close to it.
  it.each([
    'Task request is embedded in the message and is not a title. The request is to run a command',
    'Title task: a title for a session that starts two background agents',
    "I'm ready to name the chat once you share the message",
    'The message asks for a list of numbers',
    'User request asks to run a command',
    'I can help you name this chat',
    "I'll name the chat after the message",
    '<message>',
    'The message asks what this function returns',
    'The user message asks why the build fails',
    'The message contains only a greeting',
    "I'm sorry, but I can't help with that",
    "I can't help with that",
    'I need more context to name this chat',
  ])('takes no answer about the task for a name: %s', (answer) => {
    expect(cleanGeneratedTitle(answer, 'Run exactly this command')).toBe('Run exactly this command')
  })

  it.each([
    ['Title for the landing page', 'Title for the landing page'],
    ['Session list loads twice', 'Session list loads twice'],
    ['Request retries in the upload client', 'Request retries in the upload client'],
    ['User message bubbles too wide', 'User message bubbles too wide'],
    ['Chat is slow after long answers', 'Chat is slow after long answers'],
    ...[
      'User message is sent twice after reconnect',
      'The message is lost when the socket reconnects',
      'User request has no timeout in upload client',
      "I can't log in after the update",
      "I'm getting a blank window on Windows",
      'I need a landing page for my bakery',
      'Title task list overflow in sidebar',
      'Parse <message> stanzas in the XMPP client',
      'Nachricht wird nach dem Verbinden doppelt gesendet',
      'Ich kann mich nach dem Update nicht anmelden',
      'Le message est envoyé deux fois après la reconnexion',
      "J'ai besoin d'une page pour ma boulangerie",
    ].map((name) => [name, name] as const),
    [
      'Running a shell command requested by the user as part of a longer test',
      'Running a shell command requested by the user as part',
    ],
  ])('keeps a name about such things, and leaves none hanging: %s', (answer, title) => {
    expect(cleanGeneratedTitle(answer, 'Fallback')).toBe(title)
  })

  it('renders a bounded structured diff for commit-message drafting', () => {
    const prompt = commitMessagePrompt({
      threadId: 'workspace',
      version: 'tree',
      files: [
        {
          path: 'src/queue.ts',
          status: 'modified',
          binary: false,
          hunks: [
            {
              id: 'h1',
              header: '@@ -1 +1 @@',
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: [
                { kind: 'deletion', oldLine: 1, text: 'old' },
                { kind: 'addition', newLine: 1, text: 'new' },
              ],
            },
          ],
        },
      ],
    })

    expect(prompt).toContain('FILE modified src/queue.ts')
    expect(prompt).toContain('-old\n+new')
  })
})

const CAPABILITIES: Capabilities = {
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: false,
  approvals: false,
  images: false,
}

class CompletingSession implements AgentSession {
  readonly capabilities = CAPABILITIES
  disposed = false
  turnOptions: TurnOptions | undefined
  #events = new EventEmitter()

  async sendTurn(
    _threadId: string,
    _text: string,
    _attachments: string[],
    options?: TurnOptions,
  ): Promise<string> {
    this.turnOptions = options
    queueMicrotask(() => {
      this.#emit({
        type: 'item.completed',
        item: {
          id: 'answer',
          turnId: 'background-turn',
          type: 'message',
          role: 'assistant',
          phase: 'final_answer',
          status: 'completed',
          text: 'Generated title',
          createdAt: 0,
        },
      })
      this.#emit({ type: 'turn.completed', turnId: 'background-turn', status: 'completed' })
    })
    return 'background-turn'
  }

  async interrupt(): Promise<void> {}
  respondToApproval(): void {}
  dispose(): void | Promise<void> {
    this.disposed = true
  }
  on(event: 'event' | 'log', listener: (value: never) => void): void {
    this.#events.on(event, listener)
  }
  #emit(event: DomainEvent): void {
    this.#events.emit('event', event)
  }
}
