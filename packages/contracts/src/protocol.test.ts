import { describe, expect, it } from 'vitest'
import {
  ApprovalModeSchema,
  CapabilitiesSchema,
  DomainEventSchema,
  ItemSchema,
  ModelSchema,
} from './domain.js'
import {
  BROWSER_CONSOLE_MAX,
  BROWSER_PNG_MAX,
  channels,
  DiffFileSchema,
  ErrorCode,
  FEEDBACK_MESSAGE_MAX,
  McpCapabilitiesSchema,
  McpOfferSchema,
  McpServerConfigSchema,
  McpServerSchema,
  McpStartupStatusSchema,
  methods,
  PreviewCaptureRequestSchema,
  PreviewCaptureResultSchema,
  ProjectSessionSchema,
  PushSchema,
  RequestSchema,
  ResponseSchema,
  SessionSearchResultSchema,
  SidebarSettingsSchema,
  SkillCapabilitiesSchema,
  SkillSchema,
  ThreadLifecycleSchema,
  ThreadSettingsSchema,
  UsageHistoryProviderSchema,
  UsageHistoryResultSchema,
  type ProviderLimit,
  type ProviderLimitSource,
  SHARED_MCP_ID_PREFIX,
} from './protocol.js'

describe('agent browser tools', () => {
  const base = { threadId: 'chat-1', commandId: '00000000-0000-4000-8000-000000000001' }
  const command = (value: object) => channels['browser.command'].safeParse({ ...base, ...value })

  it('takes http and https pages only, loopback dev servers included', () => {
    for (const url of ['https://example.com/a', 'http://127.0.0.1:5173/', 'http://localhost:3000'])
      expect(command({ action: 'open', url }).success, url).toBe(true)
    for (const url of [
      'file:///C:/Users/me/secrets.txt',
      'chrome://settings',
      'devtools://devtools/bundled/inspector.html',
      'data:text/html,<script>1</script>',
      'javascript:alert(1)',
      `https://example.com/${'a'.repeat(2_100)}`,
    ])
      expect(command({ action: 'navigate', url }).success, url).toBe(false)
  })

  it('asks every action for exactly what it needs', () => {
    expect(command({ action: 'screenshot' }).success).toBe(true)
    expect(command({ action: 'click', selector: '#buy' }).success).toBe(true)
    expect(command({ action: 'click', x: 10, y: 20 }).success).toBe(true)
    expect(command({ action: 'click' }).success).toBe(false)
    expect(command({ action: 'click', x: 10 }).success).toBe(false)
    expect(command({ action: 'click', selector: '#buy', x: 1, y: 1 }).success).toBe(false)
    expect(command({ action: 'type', selector: 'input', text: 'hello' }).success).toBe(true)
    expect(command({ action: 'type', text: 'hello' }).success).toBe(false)
    expect(command({ action: 'scroll', dx: 0, dy: 600 }).success).toBe(true)
    expect(command({ action: 'read_text' }).success).toBe(true)
    expect(command({ action: 'console', since: 1 }).success).toBe(true)
    expect(command({ action: 'download', url: 'https://example.com/a.zip' }).success).toBe(false)
  })

  it('caps every answer and requires a reason for a refusal', () => {
    const result = methods['browser.result'].params
    expect(
      result.safeParse({ commandId: base.commandId, ok: true, url: 'http://127.0.0.1:5173/' })
        .success,
    ).toBe(true)
    expect(result.safeParse({ commandId: base.commandId, ok: false }).success).toBe(false)
    expect(
      result.safeParse({ commandId: base.commandId, ok: false, error: 'password field' }).success,
    ).toBe(true)
    expect(
      result.safeParse({
        commandId: base.commandId,
        ok: true,
        png: 'a'.repeat(BROWSER_PNG_MAX + 1),
      }).success,
    ).toBe(false)
    expect(
      result.safeParse({
        commandId: base.commandId,
        ok: true,
        console: Array.from({ length: BROWSER_CONSOLE_MAX + 1 }, () => ({
          level: 'log',
          text: 'x',
          at: 1,
        })),
      }).success,
    ).toBe(false)
  })

  it('lets a client say it can run them, and still reads older clients', () => {
    const capabilities = methods['client.capabilities'].params
    expect(capabilities.parse({ previewCapture: true, browserTools: true })).toEqual({
      previewCapture: true,
      browserTools: true,
    })
    expect(capabilities.parse({ previewCapture: true })).toEqual({ previewCapture: true })
    // Which chats' tabs it can drive now, so a command for a chat no window shows fails at once.
    expect(
      capabilities.parse({ previewCapture: true, browserTools: true, browserThreads: ['chat-1'] }),
    ).toMatchObject({ browserThreads: ['chat-1'] })
    expect(
      capabilities.safeParse({
        previewCapture: true,
        browserThreads: Array.from({ length: 17 }, (_, index) => `chat-${index}`),
      }).success,
    ).toBe(false)
    expect(
      channels['browser.commandCancelled'].safeParse({ commandId: base.commandId }).success,
    ).toBe(true)
  })
})

describe('audit recovery contracts', () => {
  it('preserves a named base branch and rejects empty or excessive refs', () => {
    const start = {
      provider: 'codex',
      workspacePath: '/repo',
      isolate: true,
      baseRef: 'feature/example',
    }
    expect(methods['thread.start'].params.parse(start)).toMatchObject(start)
    expect(methods['thread.start'].params.safeParse({ ...start, baseRef: '' }).success).toBe(false)
    expect(
      methods['thread.start'].params.safeParse({ ...start, baseRef: 'x'.repeat(1025) }).success,
    ).toBe(false)
  })

  it('requires valid offsets for recovered terminal results and accepts legacy output', () => {
    const terminalId = '217b92e8-4a22-4ee7-901f-76a336efb32e'
    const result = { status: 'exited', output: 'done', outputOffset: 200004, exitCode: 0 }
    expect(methods['terminal.status'].result.parse(result)).toEqual(result)
    expect(
      methods['terminal.status'].result.safeParse({ ...result, outputOffset: -1 }).success,
    ).toBe(false)
    expect(channels['terminal.output'].parse({ terminalId, data: 'legacy' })).toEqual({
      terminalId,
      data: 'legacy',
    })
    expect(
      channels['terminal.output'].safeParse({ terminalId, data: 'bad', outputOffset: 0.5 }).success,
    ).toBe(false)
  })

  it('validates capture cancellation and bounded provider-watch targets', () => {
    const requestId = '217b92e8-4a22-4ee7-901f-76a336efb32e'
    expect(channels['preview.captureCancelled'].parse({ requestId })).toEqual({ requestId })
    expect(
      methods['providers.watch'].params.parse({
        provider: 'api',
        projectPath: '/repo',
        targets: ['mcp', 'skills'],
      }),
    ).toMatchObject({ provider: 'api' })
    expect(
      methods['providers.watch'].params.safeParse({
        provider: 'codex',
        projectPath: '/repo',
        targets: ['mcp', 'skills', 'commands', 'mcp'],
      }).success,
    ).toBe(false)
  })
})

describe('domain events', () => {
  it('accepts a streaming delta', () => {
    const event = {
      type: 'item.delta',
      turnId: 't1',
      itemId: 'i1',
      textDelta: 'hello',
    }
    expect(DomainEventSchema.parse(event)).toEqual(event)
  })

  it('says when the access mode answered a waiting approval, and only that', () => {
    const byMode = { type: 'approval.resolved', id: 'a1', by: 'mode', mode: 'auto' }
    expect(DomainEventSchema.parse(byMode)).toEqual(byMode)
    // The mode it names is one of the access modes, no other value.
    const resolved = DomainEventSchema.options.find(
      (option) => option.shape.type.value === 'approval.resolved',
    )!
    expect(resolved.shape.mode.unwrap().options).toEqual(ApprovalModeSchema.options)
    // When it was answered, for a chat read again from its log.
    const timed = { type: 'approval.resolved', id: 'a1', resolvedAt: 5 }
    expect(DomainEventSchema.parse(timed)).toEqual(timed)
    // Older servers and every other ending send no `by`.
    expect(DomainEventSchema.parse({ type: 'approval.resolved', id: 'a1' })).toEqual({
      type: 'approval.resolved',
      id: 'a1',
    })
    expect(
      DomainEventSchema.safeParse({ type: 'approval.resolved', id: 'a1', by: 'agent' }).success,
    ).toBe(false)
  })

  it('says when a chat continued in a new session because the saved one was missing', () => {
    const item = {
      id: 'notice-1',
      turnId: '',
      type: 'notice',
      status: 'completed',
      notice: { kind: 'provider', provider: 'codex', reason: 'session_missing' },
      createdAt: 1,
    }
    expect(ItemSchema.parse(item)).toEqual(item)
    // A move the user made has no reason, as in history written before this field.
    const moved = { ...item, notice: { kind: 'provider', provider: 'claude-code' } }
    expect(ItemSchema.parse(moved)).toEqual(moved)
    expect(() =>
      ItemSchema.parse({ ...item, notice: { ...item.notice, reason: 'other' } }),
    ).toThrow()
  })

  it('carries a durable turn completion boundary without rejecting legacy history', () => {
    const completed = {
      type: 'turn.completed',
      turnId: 't1',
      status: 'completed',
      completedAt: 32_000,
    }

    expect(DomainEventSchema.parse(completed)).toEqual(completed)
    expect(
      DomainEventSchema.parse({ type: 'turn.completed', turnId: 'legacy', status: 'completed' }),
    ).toEqual({ type: 'turn.completed', turnId: 'legacy', status: 'completed' })
  })

  it("keeps the mark of a turn the user's Stop ended", () => {
    const stopped = {
      type: 'turn.completed',
      turnId: 't1',
      status: 'interrupted',
      stoppedByUser: true,
    }
    expect(DomainEventSchema.parse(stopped)).toEqual(stopped)
    expect(() => DomainEventSchema.parse({ ...stopped, stoppedByUser: false })).toThrow()
  })

  it('rejects an event with an unknown type instead of passing it through', () => {
    // Silently accepting unknown events is how a client and server drift apart
    // without anyone noticing. Adapters must map to `unknown` explicitly.
    expect(() => DomainEventSchema.parse({ type: 'item.exploded' })).toThrow()
  })

  it('keeps unrecognised adapter output as an unknown item rather than dropping it', () => {
    const item = ItemSchema.parse({
      id: 'i1',
      turnId: 't1',
      type: 'unknown',
      status: 'completed',
      text: 'some shape we did not expect',
      createdAt: Date.now(),
    })
    expect(item.type).toBe('unknown')
  })

  it('keeps what an agent says a command is for', () => {
    const command = {
      id: 'i1',
      turnId: 't1',
      type: 'command',
      status: 'completed',
      command: 'pnpm vitest run tasks',
      createdAt: 1,
    }
    expect(ItemSchema.parse(command)).toEqual(command)
    const told = { ...command, purpose: 'Run the tests of the task list' }
    expect(ItemSchema.parse(told)).toEqual(told)
  })

  it('preserves assistant phases without rejecting legacy items', () => {
    const legacy = {
      id: 'i1',
      turnId: 't1',
      type: 'message',
      status: 'completed',
      role: 'assistant',
      text: 'Done.',
      createdAt: 1,
    }

    expect(ItemSchema.parse(legacy)).toEqual(legacy)
    expect(ItemSchema.parse({ ...legacy, phase: 'commentary' }).phase).toBe('commentary')
    expect(ItemSchema.parse({ ...legacy, phase: 'final_answer' }).phase).toBe('final_answer')
    expect(() => ItemSchema.parse({ ...legacy, phase: 'analysis' })).toThrow()
  })

  it('preserves attachments on user messages without changing legacy messages', () => {
    const message = {
      id: 'i1',
      turnId: 't1',
      type: 'message',
      status: 'completed',
      role: 'user',
      text: 'Review this',
      createdAt: 1,
    }

    expect(ItemSchema.parse(message)).toEqual(message)
    expect(
      ItemSchema.parse({ ...message, attachments: ['/work/reference.png'] }).attachments,
    ).toEqual(['/work/reference.png'])
  })

  it('carries one item ID through a complete lifecycle', () => {
    const item = {
      id: 'assistant-1',
      turnId: 't1',
      type: 'message',
      status: 'started',
      role: 'assistant',
      createdAt: 1,
    }
    const events = [
      DomainEventSchema.parse({ type: 'item.started', item }),
      DomainEventSchema.parse({
        type: 'item.delta',
        turnId: item.turnId,
        itemId: item.id,
        textDelta: 'Done.',
      }),
      DomainEventSchema.parse({
        type: 'item.completed',
        item: { ...item, status: 'completed', text: 'Done.' },
      }),
    ]

    expect(events.map((event) => ('item' in event ? event.item.id : event.itemId))).toEqual([
      item.id,
      item.id,
      item.id,
    ])
  })

  it('accepts automatic approval review progress and results', () => {
    const review = {
      id: 'review-1',
      turnId: 'turn-1',
      status: 'approved' as const,
      description: 'Run npm test',
      rationale: 'The command only runs the local test suite.',
      riskLevel: 'low' as const,
      startedAt: 10,
      completedAt: 20,
    }

    expect(DomainEventSchema.parse({ type: 'approval.review.completed', review })).toEqual({
      type: 'approval.review.completed',
      review,
    })
  })

  it('accepts structured user-input requests', () => {
    const request = {
      id: 'brief-questions-1',
      turnId: 'turn-1',
      questions: [
        {
          id: 'palette',
          header: 'Colour',
          question: 'Do you already have a palette?',
          allowOther: true,
          secret: false,
          options: [
            { label: 'Decide for me', description: 'Choose from the inferred direction.' },
            { label: 'I have colours', description: 'Add the colours as a custom answer.' },
          ],
        },
      ],
      autoResolutionMs: null,
      createdAt: 10,
    }

    expect(DomainEventSchema.parse({ type: 'user_input.requested', request })).toEqual({
      type: 'user_input.requested',
      request,
    })
    expect(DomainEventSchema.parse({ type: 'user_input.resolved', id: request.id })).toEqual({
      type: 'user_input.resolved',
      id: request.id,
    })
  })
})

describe('thread settings', () => {
  it('keeps one setup per chat that every client reads and changes the same way', () => {
    expect(
      methods['thread.setSettings'].params.parse({
        threadId: 't',
        model: 'gpt-5.5',
        effort: 'high',
      }),
    ).toEqual({ threadId: 't', model: 'gpt-5.5', effort: 'high' })
    // A provider without a model list runs its own default under the empty id.
    expect(ThreadSettingsSchema.parse({ model: '' })).toEqual({ model: '' })
    expect(() =>
      methods['thread.setSettings'].params.parse({ threadId: 't', effort: '' }),
    ).toThrow()
    expect(
      channels['thread.settings'].parse({ threadId: 't', settings: { approval: 'auto' } }),
    ).toEqual({ threadId: 't', settings: { approval: 'auto' } })
    expect(() => ThreadSettingsSchema.parse({ approval: 'sometimes' })).toThrow()
  })

  it('shares the models the desktop hides by their choice keys', () => {
    const keys = ['claude-code:claude-sonnet-5', 'acp:kimi:kimi-k3', 'api:openrouter:x%2Fy']
    expect(methods['models.setHidden'].params.parse({ keys })).toEqual({ keys })
    expect(channels['models.hidden'].parse({ keys: [] })).toEqual({ keys: [] })
  })

  it('shares the providers the desktop added, and none until it saved them', () => {
    const keys = ['codex', 'acp:kimi']
    expect(methods['providers.setRoster'].params.parse({ keys })).toEqual({ keys })
    expect(methods['providers.roster'].result.parse({ keys: null })).toEqual({ keys: null })
    expect(channels['providers.roster'].parse({ keys })).toEqual({ keys })
    expect(() => methods['providers.setRoster'].params.parse({ keys: [''] })).toThrow()
  })
})

describe('protocol envelopes', () => {
  it('validates a request envelope', () => {
    expect(RequestSchema.parse({ id: '1', method: 'system.info', params: {} })).toBeTruthy()
  })

  it('keeps usage estimates paired with their pricing coverage', () => {
    const totals = {
      uncachedInputTokens: 100,
      cachedInputTokens: 200,
      cacheWriteInputTokens: 10,
      outputTokens: 20,
      reasoningTokens: 5,
      processedTokens: 330,
      estimatedCostUsd: 0.01,
      cacheSavingsUsd: 0.02,
      providerReportedCostUsd: 0,
      providerReportedTokens: 0,
      pricedTokens: 300,
      unpricedTokens: 30,
    }
    const result = {
      range: '30d' as const,
      startDate: '2026-07-10',
      endDate: '2026-08-08',
      generatedAt: 1,
      sessionCount: 1,
      activeDays: 1,
      totals,
      providers: [{ provider: 'codex' as const, sessionCount: 1, totals }],
      models: [
        {
          provider: 'codex' as const,
          model: 'gpt-5.6-sol',
          sessionCount: 1,
          pricing: 'exact' as const,
          totals,
        },
      ],
      daily: [
        {
          date: '2026-08-08',
          sessionCount: 1,
          totals,
          providers: [{ provider: 'codex' as const, tokens: 330, estimatedCostUsd: 0.01 }],
        },
      ],
      sources: [{ provider: 'codex' as const, available: true, sessionCount: 1 }],
      scan: { status: 'idle' as const, filesProcessed: 1, filesTotal: 1 },
      warnings: [],
    }

    expect(UsageHistoryResultSchema.parse(result)).toEqual(result)
  })

  it('keeps local usage history separate from earned provider reset credits', () => {
    const history = { range: '30d', refresh: true }
    expect(methods['usage.history'].params.parse(history)).toEqual(history)
    expect(methods['usage.history'].params.safeParse({ range: 'forever' }).success).toBe(false)
    expect(methods['usage.resetHistory'].result.parse({ started: true })).toEqual({ started: true })
    expect(methods['usage.resetHistory'].result.safeParse({ outcome: 'reset' }).success).toBe(false)
    expect(methods['usage.consumeReset'].result.safeParse({ started: true }).success).toBe(false)
  })

  it('reads profile totals with an optional time zone', () => {
    expect(methods['profile.stats'].params.parse({})).toEqual({})
    expect(methods['profile.stats'].params.parse({ timeZone: 'Europe/Berlin' })).toEqual({
      timeZone: 'Europe/Berlin',
    })
    expect(methods['profile.stats'].params.safeParse({ timeZone: '' }).success).toBe(false)
    const stats = {
      chats: 2,
      firstChatAt: 1_700_000_000_000,
      turns: 3,
      messages: 3,
      tokens: { input: 120, output: 40 },
      days: [{ date: '2026-12-16', turns: 3 }],
      sources: [
        { provider: 'codex' as const, chats: 1, turns: 2, tokens: 100 },
        {
          provider: 'acp' as const,
          agent: 'gemini',
          accountId: 'work',
          chats: 1,
          turns: 1,
          tokens: 60,
        },
      ],
      models: [{ provider: 'codex' as const, model: 'gpt-5.5', chats: 1, tokens: 100 }],
    }
    expect(methods['profile.stats'].result.parse(stats)).toEqual(stats)
    expect(methods['profile.stats'].result.safeParse({ ...stats, turns: -1 }).success).toBe(false)
    expect(
      methods['profile.stats'].result.safeParse({ ...stats, days: [{ date: 'today', turns: 1 }] })
        .success,
    ).toBe(false)
  })

  it('requires a sequence on every push so clients can detect gaps', () => {
    expect(() => PushSchema.parse({ channel: 'server.welcome', data: {} })).toThrow()
  })

  it('bounds desktop preview capture at the protocol boundary', () => {
    const request = {
      requestId: '0dca4330-66f5-4f68-9287-c6b2bf4c6bf0',
      url: 'http://127.0.0.1:5183/',
      viewports: [{ width: 1_440, height: 900 }],
    }

    expect(PreviewCaptureRequestSchema.parse(request)).toEqual(request)
    expect(() =>
      PreviewCaptureRequestSchema.parse({ ...request, url: 'https://example.com' }),
    ).toThrow()
    expect(() =>
      PreviewCaptureRequestSchema.parse({
        ...request,
        viewports: [{ width: 10_000, height: 900 }],
      }),
    ).toThrow()
    const legacyResult = {
      status: 'completed' as const,
      requestId: request.requestId,
      screenshots: [{ path: 'C:\\tmp\\desktop.png', width: 1_440, height: 900 }],
    }
    expect(PreviewCaptureResultSchema.parse(legacyResult)).toEqual(legacyResult)

    const auditedResult = {
      ...legacyResult,
      screenshots: [
        {
          path: 'C:\\tmp\\mobile.png',
          width: 390,
          height: 844,
          domAudit: {
            h1Count: 0,
            interactiveTargetViolations: [
              { selector: '#theme', label: 'Theme', width: 32.5, height: 32 },
              { selector: 'a:nth-of-type(2)', label: '', width: 80, height: 20 },
            ],
          },
        },
      ],
    }
    expect(PreviewCaptureResultSchema.parse(auditedResult)).toEqual(auditedResult)
    expect(() =>
      PreviewCaptureResultSchema.parse({
        ...auditedResult,
        screenshots: [
          {
            ...auditedResult.screenshots[0],
            domAudit: {
              h1Count: 1,
              interactiveTargetViolations: [
                { selector: '#large', label: 'Large control', width: 44, height: 44 },
              ],
            },
          },
        ],
      }),
    ).toThrow()
  })

  it('validates params for every declared method', () => {
    expect(
      methods['thread.start'].params.parse({
        provider: 'codex',
        workspacePath: 'D:\\x',
        serviceTier: 'priority',
        approval: 'auto-review',
      }),
    ).toBeTruthy()
    expect(
      methods['thread.sendTurn'].params.parse({
        threadId: 'th1',
        text: 'hello',
        clientSubmissionId: 'submission-1',
        model: 'gpt-5.6-sol',
        effort: 'xhigh',
        serviceTier: 'priority',
      }),
    ).toMatchObject({ clientSubmissionId: 'submission-1' })
    expect(
      methods['thread.sendTurn'].params.parse({
        threadId: 'legacy-thread',
        text: 'legacy client',
      }),
    ).toEqual({ threadId: 'legacy-thread', text: 'legacy client' })
    expect(() =>
      methods['thread.sendTurn'].params.parse({
        threadId: 'th1',
        text: 'hello',
        clientSubmissionId: '',
      }),
    ).toThrow()
    expect(() =>
      methods['thread.sendTurn'].params.parse({
        threadId: 'th1',
        text: 'hello',
        clientSubmissionId: 'x'.repeat(257),
      }),
    ).toThrow()
    expect(
      methods['thread.sendTurn'].result.parse({
        queued: true,
        queuedTurn: {
          id: 'queued-1',
          text: 'Do this next',
          attachments: ['D:\\x\\reference.png'],
          createdAt: 10,
        },
      }),
    ).toBeTruthy()
    expect(
      methods['thread.setApproval'].params.parse({ threadId: 'th1', approval: 'full' }),
    ).toEqual({ threadId: 'th1', approval: 'full' })
    expect(methods['thread.queue'].result.parse({ items: [], canSteer: true })).toEqual({
      items: [],
      canSteer: true,
    })
    // Whether a Stop holds the queue: told by a newer server, absent from an older one.
    expect(methods['thread.queue'].result.parse({ items: [], canSteer: true, held: true })).toEqual(
      { items: [], canSteer: true, held: true },
    )
    expect(
      methods['thread.queue'].result.safeParse({ items: [], canSteer: true, held: 'yes' }).success,
    ).toBe(false)
    expect(
      methods['thread.respondToUserInput'].params.parse({
        threadId: 'th1',
        requestId: 'brief-questions-1',
        answers: { palette: ['Decide for me'] },
      }),
    ).toEqual({
      threadId: 'th1',
      requestId: 'brief-questions-1',
      answers: { palette: ['Decide for me'] },
    })
    expect(() =>
      methods['thread.respondToUserInput'].params.parse({
        threadId: 'th1',
        requestId: 'brief-questions-1',
        answers: { palette: [] },
      }),
    ).toThrow()
    expect(() => methods['thread.start'].params.parse({ provider: 'nope' })).toThrow()
    expect(methods['models.list'].params.parse({ provider: 'acp', agent: 'kimi' })).toEqual({
      provider: 'acp',
      agent: 'kimi',
    })
    expect(
      methods['harnesses.upsert'].params.parse({
        id: 'deepseek-pi',
        displayName: 'DeepSeek Pi',
        provider: 'pi',
        command: '/Applications/Pi forks/deepseek-pi',
        args: ['--openrouter', 'value with spaces'],
        workingDirectory: '~/Developer/pi-deepseek',
        environment: { PI_CODING_AGENT_DIR: '/Users/me/.pi-deepseek' },
      }),
    ).toMatchObject({
      provider: 'pi',
      args: ['--openrouter', 'value with spaces'],
      workingDirectory: '~/Developer/pi-deepseek',
      environment: { PI_CODING_AGENT_DIR: '/Users/me/.pi-deepseek' },
    })
    expect(
      methods['harnesses.verify'].result.parse({
        verification: {
          status: 'ready',
          summary: 'DeepSeek Pi is compatible',
          checkedAt: 1,
          resolvedCommand: '/Users/me/.local/bin/deepseek-pi',
          checks: [
            { label: 'Pi RPC', status: 'passed', detail: 'Initialize handshake completed.' },
          ],
        },
      }),
    ).toMatchObject({ verification: { status: 'ready' } })
    expect(() =>
      methods['harnesses.upsert'].params.parse({
        id: 'bad',
        displayName: 'Bad',
        provider: 'api',
        command: 'bad',
        args: [],
      }),
    ).toThrow()
    expect(() => methods['models.list'].params.parse({ provider: 'acp', agent: '' })).toThrow()
    expect(methods['auth.status'].params.parse({ provider: 'acp', agent: 'kimi' })).toEqual({
      provider: 'acp',
      agent: 'kimi',
    })
    expect(methods['auth.startLogin'].result.parse({ loginId: 'cli-login' })).toEqual({
      loginId: 'cli-login',
    })
    expect(() => methods['auth.status'].params.parse({ provider: 'acp', agent: '' })).toThrow()
    expect(() => methods['auth.startLogin'].result.parse({ loginId: '' })).toThrow()
    const { undo } = methods['thread.restore'].result.parse({ undo: 'restore-token' })
    expect(methods['thread.undoRestore'].params.parse({ threadId: 'th1', undo })).toEqual({
      threadId: 'th1',
      undo,
    })
    expect(() => methods['thread.restore'].result.parse({ undo: '' })).toThrow()
    const projects = methods['projects.list'].result.parse({
      projects: [
        {
          path: 'D:\\x',
          name: 'x',
          pinned: false,
          createdAt: 0,
          sessions: [
            {
              id: 'th1',
              title: 'Isolated',
              provider: 'codex',
              createdAt: 0,
              running: true,
              pinned: true,
              worktreeBranch: 'harness/th1',
            },
          ],
        },
      ],
    })
    expect(projects.projects[0]?.sessions[0]?.worktreeBranch).toBe('harness/th1')
    expect(projects.projects[0]?.sessions[0]?.pinned).toBe(true)
    expect(methods['thread.pin'].params.parse({ threadId: 'th1', pinned: true })).toEqual({
      threadId: 'th1',
      pinned: true,
    })
    expect(
      methods['workspace.switchBranch'].params.parse({ path: 'D:\\x', branch: 'feature/shelf' }),
    ).toEqual({ path: 'D:\\x', branch: 'feature/shelf' })
  })

  it('carries an isolated session folder and a missing project folder, both optional', () => {
    const list = methods['projects.list'].result
    const parsed = list.parse({
      projects: [
        {
          path: 'D:\\gone',
          name: 'gone',
          pinned: false,
          createdAt: 0,
          missing: true,
          sessions: [
            {
              id: 'th1',
              title: 'Isolated',
              provider: 'codex',
              createdAt: 0,
              running: false,
              worktreeBranch: 'harness/th1',
              worktreePath: 'D:\\worktrees\\th1',
            },
          ],
        },
        { path: 'D:\\here', name: 'here', pinned: false, createdAt: 0, sessions: [] },
      ],
    })
    expect(parsed.projects[0]?.missing).toBe(true)
    expect(parsed.projects[0]?.sessions[0]?.worktreePath).toBe('D:\\worktrees\\th1')
    expect(parsed.projects[1]).not.toHaveProperty('missing')
    expect(() =>
      list.parse({
        projects: [
          {
            path: 'D:\\x',
            name: 'x',
            pinned: false,
            createdAt: 0,
            sessions: [
              {
                id: 'th1',
                title: 't',
                provider: 'codex',
                createdAt: 0,
                running: false,
                worktreePath: '',
              },
            ],
          },
        ],
      }),
    ).toThrow()
  })

  it('marks a chat folder in the project list and when one is created', () => {
    const folder = {
      path: '/home/me/.tastecode/threads/2026-11-01-amber-heron',
      name: '2026-11-01-amber-heron',
      pinned: false,
      createdAt: 0,
      chat: true,
    }
    expect(methods['projects.createChatFolder'].params.parse({})).toEqual({})
    expect(methods['projects.createChatFolder'].result.parse(folder)).toEqual(folder)
    expect(
      methods['projects.createChatFolder'].result.safeParse({ ...folder, chat: false }).success,
    ).toBe(false)
    const listed = methods['projects.list'].result.parse({
      projects: [
        { ...folder, sessions: [] },
        { path: '/repo', name: 'repo', pinned: false, createdAt: 0, sessions: [] },
      ],
    })
    expect(listed.projects.map((project) => project.chat)).toEqual([true, undefined])
  })

  it('reports every panic-stop target as interrupted or failed', () => {
    const result = methods['system.panicStop'].result.parse({
      sessions: [
        { threadId: 'thread-1', status: 'interrupted' },
        { threadId: 'thread-2', status: 'failed', error: 'Adapter did not respond' },
      ],
    })

    expect(result.sessions).toHaveLength(2)
    expect(() =>
      methods['system.panicStop'].result.parse({
        sessions: [{ threadId: 'thread-2', status: 'failed' }],
      }),
    ).toThrow()
  })

  it('defines a platform-neutral terminal stream', () => {
    const opened = methods['terminal.open'].params.parse({
      threadId: 'thread-1',
      columns: 120,
      rows: 40,
    })
    expect(opened).toEqual({ threadId: 'thread-1', columns: 120, rows: 40 })
    expect(
      methods['terminal.open'].params.parse({
        projectPath: '/workspace',
        columns: 100,
        rows: 30,
      }),
    ).toEqual({ projectPath: '/workspace', columns: 100, rows: 30 })
    expect(() =>
      methods['terminal.open'].params.parse({
        threadId: 'thread-1',
        projectPath: '/workspace',
        columns: 100,
        rows: 30,
      }),
    ).toThrow()

    const { terminalId } = methods['terminal.open'].result.parse({ terminalId: 'terminal-1' })
    expect(methods['terminal.input'].params.parse({ terminalId, data: '\u0003' })).toEqual({
      terminalId,
      data: '\u0003',
    })
    expect(methods['terminal.resize'].params.parse({ terminalId, columns: 80, rows: 24 })).toEqual({
      terminalId,
      columns: 80,
      rows: 24,
    })
    expect(methods['terminal.close'].params.parse({ terminalId })).toEqual({ terminalId })

    expect(channels['terminal.output'].parse({ terminalId, data: 'ready\r\n' })).toEqual({
      terminalId,
      data: 'ready\r\n',
    })
    expect(channels['terminal.exit'].parse({ terminalId, exitCode: 0 })).toEqual({
      terminalId,
      exitCode: 0,
    })
    expect(channels['terminal.exit'].parse({ terminalId, exitCode: null }).exitCode).toBeNull()
    expect(() =>
      methods['terminal.resize'].params.parse({ terminalId, columns: 0, rows: 24 }),
    ).toThrow()
  })

  it('keeps unreported usage cost absent', () => {
    expect(methods['usage.summary'].params.parse({ provider: 'codex' })).toEqual({
      provider: 'codex',
    })
    expect(() => methods['usage.summary'].params.parse({})).toThrow()

    const result = methods['usage.summary'].result.parse({
      session: {
        inputTokens: 10,
        cachedInputTokens: 2,
        outputTokens: 3,
        reasoningTokens: 1,
        totalTokens: 16,
      },
      today: {
        inputTokens: 10,
        cachedInputTokens: 2,
        outputTokens: 3,
        reasoningTokens: 1,
        totalTokens: 16,
        costUsd: 0.04,
      },
      limits: [{ label: '5 hours', usedPercent: 25, resetsAt: 1_800_000 }],
      limitSource: {
        provider: 'codex',
        status: 'ready',
        limits: [{ label: '5 hours', usedPercent: 25, resetsAt: 1_800_000 }],
      },
    })

    expect(result.session.costUsd).toBeUndefined()
    expect(result.today.costUsd).toBe(0.04)
    expect(result.limits[0]?.usedPercent).toBe(25)
    expect(result.limitSource).toEqual({
      provider: 'codex',
      status: 'ready',
      limits: [{ label: '5 hours', usedPercent: 25, resetsAt: 1_800_000 }],
    })
    expect(channels['usage.changed'].parse({ provider: 'codex' })).toEqual({
      provider: 'codex',
    })
  })

  it('accepts a consume-reset limit action and a UUID redemption attempt', () => {
    const usage = {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    }
    const limit = {
      label: 'Rate limit resets',
      usedPercent: 0,
      valueLabel: '1 available',
      action: 'consume-reset' as const,
      resetCredits: [{ id: 'reset-fixture', expiresAt: 1_791_173_958_000 }, { expiresAt: null }],
    }
    expect(
      methods['usage.summary'].result.parse({
        session: usage,
        today: usage,
        limits: [limit],
        limitSource: { provider: 'codex', status: 'ready', limits: [limit] },
      }).limits[0],
    ).toEqual(limit)
    expect(() =>
      methods['usage.summary'].result.parse({
        session: usage,
        today: usage,
        limits: [{ label: 'Rate limit resets', usedPercent: 0, valueLabel: '1', action: 'refund' }],
        limitSource: {
          provider: 'codex',
          status: 'ready',
          limits: [
            { label: 'Rate limit resets', usedPercent: 0, valueLabel: '1', action: 'refund' },
          ],
        },
      }),
    ).toThrow()

    const key = '8ae96ff3-3425-4f4c-8772-b6fd61502868'
    const selected = { provider: 'codex', idempotencyKey: key, creditId: 'reset-fixture' }
    expect(methods['usage.consumeReset'].params.parse(selected)).toEqual(selected)
    expect(() =>
      methods['usage.consumeReset'].params.parse({ ...selected, creditId: '' }),
    ).toThrow()
    expect(
      methods['usage.consumeReset'].params.parse({ provider: 'codex', idempotencyKey: key }),
    ).toEqual({
      provider: 'codex',
      idempotencyKey: key,
    })
    expect(() =>
      methods['usage.consumeReset'].params.parse({ provider: 'codex', idempotencyKey: 'retry-1' }),
    ).toThrow()
    expect(methods['usage.consumeReset'].result.parse({ outcome: 'reset' })).toEqual({
      outcome: 'reset',
    })
    expect(() => methods['usage.consumeReset'].result.parse({ outcome: 'ok' })).toThrow()
  })

  it('keeps one authoritative provider limit source with a legacy fallback', () => {
    const usage = {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    }
    const parse = (limits: ProviderLimit[], limitSource?: ProviderLimitSource) =>
      methods['usage.summary'].result.parse({
        session: usage,
        today: usage,
        limits,
        ...(!(limitSource === undefined) ? { limitSource } : {}),
      })

    expect(parse([]).limitSource).toBeUndefined()
    expect(parse([], { provider: 'grok', status: 'ready', limits: [] }).limitSource).toEqual({
      provider: 'grok',
      status: 'ready',
      limits: [],
    })
    expect(parse([], { provider: 'api', status: 'unavailable' }).limitSource).toEqual({
      provider: 'api',
      status: 'unavailable',
    })

    expect(() =>
      parse([{ label: 'Weekly', usedPercent: 10 }], {
        provider: 'grok',
        status: 'unavailable',
      }),
    ).toThrow()
    expect(() =>
      parse([], {
        provider: 'grok',
        status: 'ready',
        limits: [{ label: 'Weekly', usedPercent: 10 }],
      }),
    ).toThrow()
    expect(() => parse([], { provider: 'unknown', status: 'unavailable' })).toThrow()
    expect(() => parse([], { provider: 'grok', status: 'stale' })).toThrow()
  })

  it('proves each provider limit field boundary independently', () => {
    const usage = {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    }
    const baseline = { label: 'L', usedPercent: 50, resetsAt: 1, valueLabel: 'V' }
    const parse = (overrides: Partial<typeof baseline>) => {
      const limit = { ...baseline, ...overrides }
      return methods['usage.summary'].result.parse({
        session: usage,
        today: usage,
        limits: [limit],
        limitSource: { provider: 'grok', status: 'ready', limits: [limit] },
      })
    }

    const valid: Array<[string, Partial<typeof baseline>]> = [
      ['label minimum', { label: 'x' }],
      ['label maximum', { label: 'x'.repeat(120) }],
      ['value label minimum', { valueLabel: 'x' }],
      ['value label maximum', { valueLabel: 'x'.repeat(160) }],
      ['percent minimum', { usedPercent: 0 }],
      ['percent maximum', { usedPercent: 100 }],
      ['reset minimum', { resetsAt: 0 }],
      ['reset maximum safe integer', { resetsAt: Number.MAX_SAFE_INTEGER }],
    ]
    for (const [boundary, override] of valid) {
      expect(parse(override), boundary).toBeDefined()
    }

    const invalid: Array<[string, Partial<typeof baseline>]> = [
      ['label below minimum', { label: '' }],
      ['label above maximum', { label: 'x'.repeat(121) }],
      ['value label below minimum', { valueLabel: '' }],
      ['value label above maximum', { valueLabel: 'x'.repeat(161) }],
      ['percent below minimum', { usedPercent: -0.01 }],
      ['percent above maximum', { usedPercent: 100.01 }],
      ['reset below minimum', { resetsAt: -1 }],
      ['reset non-integer', { resetsAt: 0.5 }],
      ['reset above maximum safe integer', { resetsAt: Number.MAX_SAFE_INTEGER + 1 }],
    ]
    for (const [boundary, override] of invalid) {
      expect(() => parse(override), boundary).toThrow()
    }
  })

  it('validates versioned diff review and stale snapshot errors', () => {
    const diff = {
      threadId: 'thread-1',
      version: 'snapshot-1',
      files: [
        {
          path: 'src/index.ts',
          status: 'modified' as const,
          binary: false,
          hunks: [
            {
              id: 'hunk-1',
              header: '@@ -1 +1 @@',
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: [
                { kind: 'deletion' as const, oldLine: 1, text: 'old', noNewlineAtEnd: true },
                { kind: 'addition' as const, newLine: 1, text: 'new' },
              ],
            },
          ],
        },
        {
          path: 'assets/new-logo.png',
          previousPath: 'assets/logo.png',
          status: 'renamed' as const,
          binary: true,
          hunks: [],
        },
      ],
    }

    expect(methods['thread.diff'].result.parse(diff)).toEqual(diff)
    expect(
      methods['workspace.diff'].params.parse({
        projectPath: '/repo',
        threadId: 'thread-1',
      }),
    ).toEqual({ projectPath: '/repo', threadId: 'thread-1' })
    expect(methods['workspace.diff'].result.parse(diff)).toEqual(diff)
    expect(
      methods['thread.reviewHunk'].params.parse({
        threadId: 'thread-1',
        version: 'snapshot-1',
        path: 'src/index.ts',
        hunkId: 'hunk-1',
        decision: 'reject',
      }).decision,
    ).toBe('reject')
    expect(
      methods['thread.reviewFile'].params.parse({
        threadId: 'thread-1',
        version: 'snapshot-1',
        path: 'assets/new-logo.png',
        decision: 'accept',
      }).decision,
    ).toBe('accept')
    // A reject answers what puts it back; an older server answers without it.
    expect(methods['thread.reviewHunk'].result.parse({ diff, undo: 'u-1' }).undo).toBe('u-1')
    expect(methods['thread.reviewFile'].result.parse({ diff }).undo).toBeUndefined()
    expect(
      methods['thread.undoReview'].params.parse({ threadId: 'thread-1', undo: 'u-1' }),
    ).toEqual({ threadId: 'thread-1', undo: 'u-1' })
    expect(() => methods['thread.undoReview'].params.parse({ threadId: 't', undo: '' })).toThrow()
    expect(methods['thread.undoReview'].result.parse({ diff })).toEqual({ diff })
    // The Undo of a turn's changes: an older server answers nothing to put it back with.
    expect(methods['thread.undoTurnChanges'].result.parse({})).toEqual({})
    expect(methods['thread.undoTurnChanges'].result.parse({ undo: 'u-2' })).toEqual({ undo: 'u-2' })
    expect(
      methods['thread.putBackTurnChanges'].params.parse({ threadId: 't', undo: 'u-2' }),
    ).toEqual({ threadId: 't', undo: 'u-2' })
    expect(() =>
      methods['thread.putBackTurnChanges'].params.parse({ threadId: 't', undo: '' }),
    ).toThrow()
    expect(() =>
      DiffFileSchema.parse({
        path: 'asset.bin',
        status: 'added',
        binary: true,
        hunks: diff.files[0]?.hunks,
      }),
    ).toThrow()
    expect(() =>
      DiffFileSchema.parse({ path: 'new.ts', status: 'renamed', binary: false, hunks: [] }),
    ).toThrow()
    expect(() =>
      DiffFileSchema.parse({
        path: 'new.ts',
        previousPath: 'old.ts',
        status: 'modified',
        binary: false,
        hunks: [],
      }),
    ).toThrow()
    expect(
      ResponseSchema.parse({
        id: 'request-1',
        error: { code: ErrorCode.STALE_SNAPSHOT, message: 'Refresh the diff and try again.' },
      }),
    ).toMatchObject({ error: { code: 'stale_snapshot' } })
    expect(() =>
      ResponseSchema.parse({ id: 'request-2', error: { code: 'typo', message: 'Nope' } }),
    ).toThrow()
  })

  it('validates paginated cross-session search', () => {
    expect(
      methods['search.sessions'].params.parse({
        query: ' regression ',
        projectPath: 'D:\\project',
        provider: 'codex',
        cursor: 'current-page',
        limit: 25,
      }),
    ).toEqual({
      query: 'regression',
      projectPath: 'D:\\project',
      provider: 'codex',
      cursor: 'current-page',
      limit: 25,
    })
    expect(
      methods['search.sessions'].result.parse({
        results: [
          {
            projectPath: 'D:\\project',
            projectName: 'project',
            threadId: 'thread-1',
            threadTitle: 'Find the regression',
            turnId: 'turn-2',
            provider: 'codex',
            createdAt: 42,
            snippet: [
              { text: 'The ', highlighted: false },
              { text: 'regression', highlighted: true },
              { text: ' started here.', highlighted: false },
            ],
          },
        ],
        nextCursor: 'next-page',
      }).nextCursor,
    ).toBe('next-page')
    expect(() => methods['search.sessions'].result.parse({ results: [], nextCursor: '' })).toThrow()
    expect(() => methods['search.sessions'].params.parse({ query: '   ' })).toThrow()
    expect(() =>
      methods['search.sessions'].params.parse({ query: 'regression', limit: 101 }),
    ).toThrow()
  })

  it('preserves distinct identities for same-millisecond search results', () => {
    const shared = {
      projectPath: 'D:\\project',
      projectName: 'project',
      threadId: 'thread-1',
      threadTitle: 'Find the collision',
      turnId: 'turn-2',
      provider: 'codex',
      createdAt: 42,
      snippet: [{ text: 'same timestamp', highlighted: true }],
    }
    const parsed = methods['search.sessions'].result.parse({
      results: [
        { ...shared, resultId: 'event:41' },
        { ...shared, resultId: 'event:42' },
      ],
      nextCursor: null,
    })

    const legacyKeys = parsed.results.map(
      (result) => `${result.threadId}:${result.turnId}:${result.createdAt}`,
    )
    expect(new Set(legacyKeys).size).toBe(1)
    expect(parsed.results.map((result) => result.resultId)).toEqual(['event:41', 'event:42'])
  })

  it('keeps search result identity compatible across staged clients', () => {
    const result = {
      projectPath: 'D:\\project',
      projectName: 'project',
      threadId: 'thread-1',
      threadTitle: 'Find the regression',
      turnId: 'turn-2',
      provider: 'codex' as const,
      createdAt: 42,
      snippet: [{ text: 'regression', highlighted: true }],
    }

    expect(SessionSearchResultSchema.parse(result)).toEqual(result)
    expect(
      SessionSearchResultSchema.omit({ resultId: true }).parse({
        ...result,
        resultId: 'event:41',
      }),
    ).toEqual(result)
  })

  it('bounds opaque search result identities', () => {
    const result = {
      projectPath: 'D:\\project',
      projectName: 'project',
      threadId: 'thread-1',
      threadTitle: 'Find the regression',
      turnId: 'turn-2',
      provider: 'codex' as const,
      createdAt: 42,
      snippet: [{ text: 'regression', highlighted: true }],
    }

    expect(SessionSearchResultSchema.parse({ ...result, resultId: 'x'.repeat(256) }).resultId).toBe(
      'x'.repeat(256),
    )
    expect(() => SessionSearchResultSchema.parse({ ...result, resultId: '' })).toThrow()
    expect(() =>
      SessionSearchResultSchema.parse({ ...result, resultId: 'x'.repeat(257) }),
    ).toThrow()
  })

  it('validates the persisted inbox lifecycle without conflating archive state', () => {
    const settled = methods['thread.settle'].result.parse({
      lifecycle: { state: 'settled', settledAt: 20, reason: 'manual' },
    })
    expect(settled.lifecycle.state).toBe('settled')
    expect(methods['thread.snooze'].params.parse({ threadId: 'thread-1', wakeAt: 60_000 })).toEqual(
      { threadId: 'thread-1', wakeAt: 60_000 },
    )
    expect(ThreadLifecycleSchema.parse({ state: 'active', keepActive: true, wokeAt: 30 })).toEqual({
      state: 'active',
      keepActive: true,
      wokeAt: 30,
    })
    expect(SidebarSettingsSchema.parse({ mode: 'inbox', autoSettleDays: null })).toEqual({
      mode: 'inbox',
      autoSettleDays: null,
    })
    expect(() =>
      ThreadLifecycleSchema.parse({ state: 'snoozed', snoozedAt: 20, wakeAt: -1 }),
    ).toThrow()
    expect(() => SidebarSettingsSchema.parse({ mode: 'inbox', autoSettleDays: 91 })).toThrow()
  })

  it('takes a chat back from its shelf with or without the newer fields', () => {
    for (const method of ['thread.unsettle', 'thread.unsnooze'] as const) {
      expect(methods[method].params.parse({ threadId: 'thread-1' })).toEqual({
        threadId: 'thread-1',
      })
      expect(methods[method].params.parse({ threadId: 'thread-1', undo: true })).toEqual({
        threadId: 'thread-1',
        undo: true,
      })
    }
    const older = { threadId: 'thread-1', lifecycle: { state: 'active', keepActive: false } }
    expect(channels['thread.lifecycle'].parse(older)).toEqual(older)
    const newer = { ...older, unread: true, lastActiveAt: 30 }
    expect(channels['thread.lifecycle'].parse(newer)).toEqual(newer)
  })

  it('validates provider-neutral MCP inventory', () => {
    const servers = McpServerSchema.array().parse([
      {
        id: 'local-files',
        displayName: 'Local files',
        scope: 'project',
        enabled: true,
        transport: {
          type: 'stdio',
          command: 'node',
          args: ['server.js'],
          environment: {
            API_TOKEN: { source: 'credential', credentialRef: 'mcp/local-files/token' },
          },
        },
        auth: { status: 'not_required' },
        startup: { state: 'ready' },
        tools: [
          {
            name: 'read_file',
            inputSchema: {
              type: 'object',
              properties: { path: { type: 'string' } },
              required: ['path'],
            },
          },
        ],
        resources: [{ uri: 'project://readme', name: 'README', mimeType: 'text/markdown' }],
        resourceTemplates: [
          {
            uriTemplate: 'project://files/{path}',
            name: 'Project file',
            mimeType: 'text/plain',
          },
        ],
      },
      {
        id: 'github',
        scope: 'global',
        enabled: true,
        auth: { status: 'sign_in_required', method: 'oauth' },
        startup: { state: 'stopped' },
        tools: [],
        resources: [],
        resourceTemplates: [],
      },
    ])

    expect(servers[0]?.scope).toBe('project')
    expect(servers[1]?.transport).toBeUndefined()
    expect(
      McpCapabilitiesSchema.parse({
        inventory: true,
        add: true,
        update: true,
        remove: true,
        reload: true,
        startOAuth: true,
        cancelOAuth: false,
      }).cancelOAuth,
    ).toBe(false)
    expect(
      McpServerConfigSchema.parse({
        id: 'remote-docs',
        enabled: true,
        transport: {
          type: 'http',
          url: 'https://mcp.example.test',
          headers: {
            Authorization: {
              source: 'credential',
              credentialRef: 'mcp/remote-docs/authorization',
            },
          },
        },
      }).id,
    ).toBe('remote-docs')
    expect(McpServerConfigSchema.parse({ id: 'github', enabled: false })).toEqual({
      id: 'github',
      enabled: false,
    })
    expect(() => McpServerConfigSchema.parse({ id: 'missing-transport', enabled: true })).toThrow()
    expect(() =>
      McpServerConfigSchema.parse({
        id: 'bad-url',
        enabled: true,
        transport: { type: 'http', url: 'ftp://example.test' },
      }),
    ).toThrow()
    expect(() => McpStartupStatusSchema.parse({ state: 'failed', message: '' })).toThrow()
  })

  it('validates project-scoped MCP management methods', () => {
    expect(
      methods['mcp.list'].params.parse({ provider: 'codex', projectPath: 'D:\\project' }),
    ).toEqual({ provider: 'codex', projectPath: 'D:\\project' })
    expect(
      methods['mcp.add'].params.parse({
        provider: 'codex',
        projectPath: 'D:\\project',
        server: { id: 'github', enabled: false },
      }).server,
    ).toEqual({ id: 'github', enabled: false })
    expect(
      methods['mcp.update'].params.parse({
        provider: 'codex',
        projectPath: 'D:\\project',
        server: {
          id: 'remote-docs',
          enabled: true,
          transport: { type: 'http', url: 'https://mcp.example.test' },
        },
      }).server.id,
    ).toBe('remote-docs')
    expect(
      methods['mcp.remove'].params.parse({
        provider: 'codex',
        projectPath: 'D:\\project',
        serverId: 'remote-docs',
      }).serverId,
    ).toBe('remote-docs')
    expect(
      methods['mcp.reload'].params.parse({ provider: 'codex', projectPath: 'D:\\project' }),
    ).toBeTruthy()

    const login = methods['mcp.startOAuth'].result.parse({
      loginId: 'mcp-login-1',
      authUrl: 'https://auth.example.test/authorize',
    })
    expect(
      methods['mcp.cancelOAuth'].params.parse({
        provider: 'codex',
        projectPath: 'D:\\project',
        serverId: 'github',
        loginId: login.loginId,
      }).loginId,
    ).toBe('mcp-login-1')
    expect(
      channels['mcp.oauth'].parse({
        provider: 'codex',
        projectPath: 'D:\\project',
        serverId: 'github',
        loginId: login.loginId,
        success: true,
        error: null,
      }).success,
    ).toBe(true)
    expect(
      channels['mcp.changed'].parse({ provider: 'codex', projectPath: 'D:\\project' }),
    ).toEqual({ provider: 'codex', projectPath: 'D:\\project' })
    expect(() =>
      methods['mcp.startOAuth'].result.parse({
        loginId: 'mcp-login-2',
        authUrl: 'file:///tmp/token',
      }),
    ).toThrow()
  })

  it('validates per-server MCP actions on inherited servers', () => {
    for (const method of ['mcp.signOut', 'mcp.reconnect', 'mcp.removeInherited'] as const) {
      expect(
        methods[method].params.parse({
          provider: 'claude-code',
          projectPath: 'D:\\project',
          serverId: 'linear',
        }),
      ).toEqual({ provider: 'claude-code', projectPath: 'D:\\project', serverId: 'linear' })
      expect(() =>
        methods[method].params.parse({
          provider: 'claude-code',
          projectPath: 'D:\\project',
          serverId: '',
        }),
      ).toThrow()
      expect(methods[method].result.parse({})).toEqual({})
    }
  })

  it('keeps MCP capabilities and server hints readable without the newer fields', () => {
    const legacy = {
      inventory: true,
      add: true,
      update: true,
      remove: true,
      reload: false,
      startOAuth: false,
      cancelOAuth: false,
    }
    expect(McpCapabilitiesSchema.parse(legacy)).toEqual(legacy)
    expect(
      McpCapabilitiesSchema.parse({
        ...legacy,
        signOut: true,
        reconnect: true,
        removeInherited: true,
      }),
    ).toMatchObject({ signOut: true, reconnect: true, removeInherited: true })

    const server = {
      id: 'linear',
      scope: 'global',
      enabled: true,
      tools: [],
      resources: [],
      resourceTemplates: [],
    }
    expect(McpServerSchema.parse(server)).toEqual(server)
    expect(McpServerSchema.parse({ ...server, oauth: true, removable: false })).toMatchObject({
      oauth: true,
      removable: false,
    })
  })

  it('says where an inherited server is loaded from, and reads servers that do not say', () => {
    const server = {
      id: 'shared-docs',
      scope: 'global',
      enabled: true,
      tools: [],
      resources: [],
      resourceTemplates: [],
    }
    expect(McpServerSchema.parse(server)).not.toHaveProperty('origin')
    for (const origin of ['user', 'project', 'local', 'plugin', 'connector', 'managed'] as const)
      expect(McpServerSchema.parse({ ...server, origin }).origin).toBe(origin)
    expect(McpServerSchema.safeParse({ ...server, origin: 'workspace' }).success).toBe(false)
    expect(McpServerSchema.safeParse({ ...server, origin: '' }).success).toBe(false)
  })

  it("names the account whose MCP servers are listed and changed, and keeps older calls the default's", () => {
    const project = { provider: 'codex', projectPath: 'D:\\project' } as const
    expect(methods['mcp.list'].params.parse(project)).toEqual(project)
    expect(methods['mcp.list'].params.parse({ ...project, accountId: 'work-2' })).toEqual({
      ...project,
      accountId: 'work-2',
    })
    for (const method of [
      'mcp.startOAuth',
      'mcp.signOut',
      'mcp.reconnect',
      'mcp.removeInherited',
    ] as const) {
      const call = { ...project, serverId: 'docs' }
      expect(methods[method].params.parse(call)).not.toHaveProperty('accountId')
      expect(methods[method].params.parse({ ...call, accountId: 'work-2' }).accountId).toBe(
        'work-2',
      )
      expect(methods[method].params.safeParse({ ...call, accountId: 'Work 2' }).success).toBe(false)
    }
    // The account selects the inventory for an opaque phone ID. The edited server stays project-wide.
    for (const method of ['mcp.add', 'mcp.update', 'mcp.remove'] as const) {
      const call =
        method === 'mcp.remove'
          ? { ...project, serverId: 'docs' }
          : { ...project, server: { id: 'docs', enabled: false } }
      expect(methods[method].params.parse(call)).not.toHaveProperty('accountId')
      expect(methods[method].params.parse({ ...call, accountId: 'work-2' }).accountId).toBe(
        'work-2',
      )
      expect(methods[method].params.safeParse({ ...call, accountId: 'Work 2' }).success).toBe(false)
    }
    expect(methods['mcp.list'].params.safeParse({ ...project, accountId: '' }).success).toBe(false)

    const oauth = { ...project, serverId: 'docs', loginId: 'l1', success: true, error: null }
    expect(channels['mcp.oauth'].parse(oauth)).not.toHaveProperty('accountId')
    expect(channels['mcp.oauth'].parse({ ...oauth, accountId: 'work-2' }).accountId).toBe('work-2')
    expect(channels['mcp.changed'].parse({ ...project, accountId: 'work-2' })).toEqual({
      ...project,
      accountId: 'work-2',
    })
    expect(channels['mcp.changed'].parse(project)).toEqual(project)
  })

  it('validates provider-neutral Agent Skills inventory and mutations', () => {
    const skill = SkillSchema.parse({
      id: 'project-design',
      name: 'design-taste',
      displayName: 'Design taste',
      description: 'Review interface decisions.',
      source: { type: 'folder', path: 'D:\\project\\.agents\\skills\\design-taste' },
      scope: 'project',
      enabled: true,
      dependencyErrors: [{ dependency: 'figma', message: 'The Figma connector is not installed.' }],
      vendorExtension: 'must not cross the contract',
    })

    expect(skill.source.type).toBe('folder')
    expect('vendorExtension' in skill).toBe(false)
    expect(
      SkillCapabilitiesSchema.parse({ inventory: true, configure: true, install: false }),
    ).toEqual({ inventory: true, configure: true, install: false })

    expect(
      methods['skills.list'].params.parse({
        provider: 'codex',
        projectPath: 'D:\\project',
      }),
    ).toEqual({ provider: 'codex', projectPath: 'D:\\project' })
    // No project named: the skills that come with the app only (a chat with no folder).
    expect(methods['skills.list'].params.parse({ provider: 'codex' })).toEqual({
      provider: 'codex',
    })
    expect(
      methods['skills.list'].params.safeParse({ provider: 'codex', projectPath: '' }).success,
    ).toBe(false)
    // The calls that change a project's skills still name one.
    expect(
      methods['skills.setEnabled'].params.safeParse({
        provider: 'codex',
        skillId: 'design',
        enabled: true,
      }).success,
    ).toBe(false)
    expect(
      methods['skills.list'].result.parse({
        capabilities: { inventory: true, configure: true, install: true },
        skills: [skill],
        errors: [{ path: 'D:\\broken\\SKILL.md', message: 'Missing frontmatter.' }],
      }).skills[0]?.name,
    ).toBe('design-taste')
    expect(
      methods['skills.setEnabled'].params.parse({
        provider: 'codex',
        projectPath: 'D:\\project',
        skillId: skill.id,
        enabled: false,
      }).enabled,
    ).toBe(false)
    expect(
      methods['skills.installFromFolder'].params.parse({
        provider: 'codex',
        projectPath: 'D:\\project',
        folderPath: 'D:\\downloads\\my-skill',
      }).folderPath,
    ).toBe('D:\\downloads\\my-skill')
    expect(
      channels['skills.changed'].parse({ provider: 'codex', projectPath: 'D:\\project' }),
    ).toEqual({ provider: 'codex', projectPath: 'D:\\project' })

    expect(() => SkillSchema.parse({ ...skill, source: { type: 'folder', path: '' } })).toThrow()
    expect(() =>
      methods['skills.setEnabled'].params.parse({
        provider: 'codex',
        projectPath: 'D:\\project',
        skillId: '',
        enabled: true,
      }),
    ).toThrow()
  })

  it("names the account whose skills are listed and switched, and keeps older calls the default's", () => {
    const project = { provider: 'codex', projectPath: 'D:\\project' } as const
    const calls = [
      ['skills.list', project],
      ['skills.setEnabled', { ...project, skillId: 'design', enabled: false }],
      ['skills.installFromFolder', { ...project, folderPath: 'D:\\downloads\\design' }],
    ] as const
    for (const [method, call] of calls) {
      expect(methods[method].params.parse(call)).toEqual(call)
      expect(methods[method].params.parse({ ...call, accountId: 'work-2' })).toEqual({
        ...call,
        accountId: 'work-2',
      })
      expect(methods[method].params.safeParse({ ...call, accountId: 'Work 2' }).success).toBe(false)
    }
    expect(channels['skills.changed'].parse(project)).toEqual(project)
    expect(channels['skills.changed'].parse({ ...project, accountId: 'work-2' })).toEqual({
      ...project,
      accountId: 'work-2',
    })
  })

  it('bounds normalized voice clips at the protocol boundary', () => {
    const valid = {
      requestId: '0dca4330-66f5-4f68-9287-c6b2bf4c6bf0',
      provider: 'codex' as const,
      audioBase64: 'UklGRg==',
      mimeType: 'audio/wav' as const,
      sampleRateHz: 24_000 as const,
      durationMs: 1_000,
    }

    expect(methods['voice.transcribe'].params.parse(valid)).toEqual(valid)
    expect(() =>
      methods['voice.transcribe'].params.parse({ ...valid, durationMs: 120_001 }),
    ).toThrow()
    expect(() =>
      methods['voice.transcribe'].params.parse({ ...valid, mimeType: 'audio/webm' }),
    ).toThrow()
    expect(() =>
      methods['voice.transcribe'].params.parse({ ...valid, audioBase64: 'not base64!' }),
    ).toThrow()
  })

  it('carries actionable provider setup metadata', () => {
    const setup = {
      installUrl: 'https://example.test/install',
      installCommand: 'npm install -g example-cli',
      login: 'provider' as const,
    }

    expect(
      methods['providers.list'].result.parse({
        providers: [
          {
            id: 'opencode',
            displayName: 'OpenCode',
            installed: false,
            auth: 'unknown',
            setup,
          },
        ],
      }).providers[0]?.setup,
    ).toEqual(setup)
    expect(
      methods['acp.agents'].result.parse({
        agents: [
          {
            id: 'gemini',
            name: 'Gemini CLI',
            installed: false,
            verified: true,
            setup,
          },
        ],
      }).agents[0]?.setup,
    ).toEqual(setup)
    // A vendor breaking a login path is the agent's story to tell; the field
    // is optional so healthy agents carry nothing.
    expect(
      methods['acp.agents'].result.parse({
        agents: [
          {
            id: 'gemini',
            name: 'Gemini CLI',
            installed: true,
            verified: true,
            setup,
            problem: 'Google ended individual sign-in.',
          },
        ],
      }).agents[0]?.problem,
    ).toBe('Google ended individual sign-in.')
  })

  it('names an install target without carrying any command text', () => {
    const valid = { provider: 'acp', agent: 'gemini', columns: 80, rows: 24 }
    expect(methods['providers.install'].params.parse(valid)).toEqual(valid)
    expect(
      methods['providers.install'].params.parse({ provider: 'opencode', columns: 80, rows: 24 }),
    ).toEqual({ provider: 'opencode', columns: 80, rows: 24 })
    expect(methods['providers.install'].params.parse({ ...valid, command: 'rm -rf /' })).toEqual(
      valid,
    )
    expect(() =>
      methods['providers.install'].params.parse({ provider: 'acp', agent: '' }),
    ).toThrow()
    expect(methods['providers.install'].result.parse({ terminalId: 'term-1' })).toEqual({
      terminalId: 'term-1',
    })
  })

  it('keeps update requests limited to a provider and terminal size', () => {
    const request = { provider: 'codex', columns: 100, rows: 30 }
    expect(
      methods['providers.update'].params.parse({
        ...request,
        command: 'untrusted command',
        version: 'untrusted version',
      }),
    ).toEqual(request)
    expect(() =>
      methods['providers.update'].params.parse({ ...request, provider: 'unlisted-cli' }),
    ).toThrow()
    expect(methods['providers.updates'].params.parse({ refresh: true })).toEqual({ refresh: true })
  })

  it('names a launch target without carrying any command text', () => {
    const valid = { provider: 'acp', agent: 'gemini', columns: 80, rows: 24 }
    expect(methods['providers.launch'].params.parse(valid)).toEqual(valid)
    expect(
      methods['providers.launch'].params.parse({ provider: 'opencode', columns: 80, rows: 24 }),
    ).toEqual({ provider: 'opencode', columns: 80, rows: 24 })
    expect(methods['providers.launch'].params.parse({ ...valid, command: 'rm -rf /' })).toEqual(
      valid,
    )
    expect(() => methods['providers.launch'].params.parse({ provider: 'acp', agent: '' })).toThrow()
    expect(methods['providers.launch'].result.parse({ terminalId: 'term-1' })).toEqual({
      terminalId: 'term-1',
    })
  })

  it('names a fixed GitHub CLI setup action without carrying command text', () => {
    const valid = { action: 'login', columns: 320, rows: 30 }
    expect(methods['pullRequests.setup'].params.parse(valid)).toEqual(valid)
    expect(methods['pullRequests.setup'].params.parse({ ...valid, command: 'rm -rf /' })).toEqual(
      valid,
    )
    expect(() =>
      methods['pullRequests.setup'].params.parse({ action: 'remove', columns: 100, rows: 30 }),
    ).toThrow()
    expect(methods['pullRequests.setup'].result.parse({ terminalId: 'term-github' })).toEqual({
      terminalId: 'term-github',
    })
  })

  it('loads bounded image bytes only from GitHub file and upload URLs', () => {
    const blob = {
      url: 'https://github.com/Blueemi/harness/blob/abc123/docs/before.png?raw=true',
    }
    const raw = { url: 'https://raw.githubusercontent.com/Blueemi/harness/main/docs/after.png' }
    expect(methods['pullRequests.image'].params.parse(blob)).toEqual(blob)
    expect(methods['pullRequests.image'].params.parse(raw)).toEqual(raw)
    for (const url of [
      'https://github.com/user-attachments/assets/12345678-1234-1234-1234-123456789abc',
      'https://private-user-images.githubusercontent.com/123/456-12345678-1234-1234-1234-123456789abc.png',
    ])
      expect(methods['pullRequests.image'].params.parse({ url })).toEqual({ url })
    expect(() =>
      methods['pullRequests.image'].params.parse({ url: 'https://example.com/image.png' }),
    ).toThrow()
    expect(() =>
      methods['pullRequests.image'].params.parse({ url: 'http://github.com/o/r/blob/x/a.png' }),
    ).toThrow()
    expect(() =>
      methods['pullRequests.image'].params.parse({ url: 'https://github.com.evil.test/a.png' }),
    ).toThrow()

    const image = { mediaType: 'image/png', data: 'iVBORw0KGgo=' }
    expect(methods['pullRequests.image'].result.parse(image)).toEqual(image)
    expect(() =>
      methods['pullRequests.image'].result.parse({ mediaType: 'text/html', data: 'PGh0bWw+' }),
    ).toThrow()
    expect(() =>
      methods['pullRequests.image'].result.parse({ mediaType: 'image/png', data: '' }),
    ).toThrow()
    for (const data of ['not base64!', 'AAA', 'A'.repeat(14 * 1024 * 1024)]) {
      expect(
        methods['pullRequests.image'].result.safeParse({ mediaType: 'image/png', data }).success,
      ).toBe(false)
    }
    expect(
      methods['pullRequests.image'].result.safeParse({
        mediaType: 'image/svg+xml',
        data: 'PHN2Zy8+',
      }).success,
    ).toBe(true)
  })

  it('lists, stops and pushes a chat’s background tasks', () => {
    const task = { threadId: 'th1', id: 'b1', description: 'python -m http.server', startedAt: 5 }
    expect(methods['backgroundTasks.list'].result.parse({ tasks: [task] })).toEqual({
      tasks: [task],
    })
    expect(channels['backgroundTasks.changed'].parse({ tasks: [] })).toEqual({ tasks: [] })
    expect(methods['backgroundTasks.stop'].params.parse({ threadId: 'th1', taskId: 'b1' })).toEqual(
      { threadId: 'th1', taskId: 'b1' },
    )
    expect(
      methods['backgroundTasks.stop'].params.safeParse({ threadId: 'th1', taskId: '' }).success,
    ).toBe(false)
    expect(
      channels['backgroundTasks.changed'].safeParse({ tasks: [{ ...task, threadId: '' }] }).success,
    ).toBe(false)
  })

  it('says how a background task ended, as far as that is known', () => {
    const task = { threadId: 'th1', id: 'b1', description: 'pnpm test', startedAt: 5 }
    const failed = { ...task, endedAt: 9, how: 'failed', exitCode: 1, output: '2 failed' }
    const unknown = { ...task, id: 'b2', endedAt: 9 }
    const list = { tasks: [task], ended: [failed, unknown] }
    expect(methods['backgroundTasks.list'].result.parse(list)).toEqual(list)
    expect(channels['backgroundTasks.changed'].parse(list)).toEqual(list)
    const accepts = (ended: unknown) =>
      channels['backgroundTasks.changed'].safeParse({ tasks: [], ended: [ended] }).success
    expect(accepts({ ...failed, how: 'maybe' })).toBe(false)
    expect(accepts({ ...failed, output: 'x'.repeat(2_001) })).toBe(false)
    expect(accepts(task)).toBe(false)
  })

  it('validates data for every declared channel', () => {
    expect(
      channels['thread.event'].parse({
        threadId: 'th1',
        event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      }),
    ).toBeTruthy()
    expect(
      channels['sideChat.event'].parse({
        threadId: 'side-1',
        seq: 12,
        event: { type: 'turn.completed', turnId: 't1', status: 'completed' },
      }),
    ).toBeTruthy()
    expect(
      channels['thread.queue'].parse({
        threadId: 'th1',
        items: [
          {
            id: 'queued-1',
            text: 'Do this next',
            attachments: [],
            createdAt: 10,
          },
        ],
        canSteer: false,
      }),
    ).toBeTruthy()
    expect(
      channels['thread.queue'].parse({ threadId: 'th1', items: [], canSteer: true, held: false }),
    ).toEqual({ threadId: 'th1', items: [], canSteer: true, held: false })
    expect(
      channels['thread.queue'].safeParse({ threadId: 'th1', items: [], canSteer: true, held: 1 })
        .success,
    ).toBe(false)
  })

  it('validates the ephemeral Side chat lifecycle', () => {
    expect(
      methods['sideChat.start'].params.parse({
        parentThreadId: 'main-1',
        model: 'gpt-5.6',
        effort: 'high',
        approval: 'ask',
      }),
    ).toEqual({
      parentThreadId: 'main-1',
      model: 'gpt-5.6',
      effort: 'high',
      approval: 'ask',
    })
    expect(methods['sideChat.close'].params.parse({ threadId: 'side-1' })).toEqual({
      threadId: 'side-1',
    })
    expect(() => methods['sideChat.start'].params.parse({ parentThreadId: '' })).toThrow()
  })

  it('keeps background model settings source-aware and non-secret', () => {
    const target = {
      mode: 'manual' as const,
      target: {
        provider: 'api' as const,
        connectionId: 'openrouter',
        model: 'anthropic/claude-haiku-4.5',
        effort: 'low',
      },
    }
    expect(methods['backgroundModel.updateSettings'].params.parse(target)).toEqual(target)
    const fast = {
      mode: 'manual' as const,
      target: { provider: 'codex' as const, model: 'gpt-5.6-luna', serviceTier: 'priority' },
    }
    expect(methods['backgroundModel.updateSettings'].params.parse(fast)).toEqual(fast)
    expect(() =>
      methods['backgroundModel.updateSettings'].params.parse({
        ...fast,
        target: { ...fast.target, serviceTier: '' },
      }),
    ).toThrow()
    expect(() =>
      methods['backgroundModel.updateSettings'].params.parse({
        mode: 'manual',
        target: { provider: 'api', model: 'missing-connection' },
      }),
    ).toThrow()
    expect(
      methods['backgroundModel.settings'].result.parse({
        preference: { mode: 'automatic' },
        sources: [
          {
            id: 'codex',
            displayName: 'Codex',
            provider: 'codex',
            models: [
              {
                id: 'gpt-5.6-luna',
                displayName: 'GPT-5.6 Luna',
                isDefault: false,
                reasoningEfforts: ['low', 'medium'],
                serviceTiers: [],
              },
            ],
          },
        ],
        resolved: {
          provider: 'codex',
          model: 'gpt-5.6-luna',
          effort: 'medium',
          sourceName: 'Codex',
          automatic: true,
        },
      }).resolved,
    ).toMatchObject({ model: 'gpt-5.6-luna', effort: 'medium' })
    expect(() =>
      methods['backgroundModel.settings'].result.parse({
        preference: { mode: 'automatic' },
        sources: [],
        resolved: {
          provider: 'api',
          model: 'missing-connection',
          sourceName: 'API',
          automatic: true,
        },
      }),
    ).toThrow()
  })
})

describe('backward history page contract', () => {
  const params = methods['thread.history'].params
  it('keeps legacy replay compatible and supports bounded whole-turn page requests', () => {
    expect(params.parse({ threadId: 'fixture' })).toEqual({ threadId: 'fixture' })
    expect(params.parse({ threadId: 'fixture', afterSeq: 12 })).toMatchObject({ afterSeq: 12 })
    expect(
      params.parse({ threadId: 'fixture', page: { before: 'opaque-cursor', turnLimit: 50 } }),
    ).toMatchObject({ page: { before: 'opaque-cursor', turnLimit: 50 } })
  })
  it('asks to read without marking the chat read only when the client says so', () => {
    expect(params.parse({ threadId: 'fixture' })).not.toHaveProperty('peek')
    expect(params.parse({ threadId: 'fixture', peek: true })).toEqual({
      threadId: 'fixture',
      peek: true,
    })
    expect(
      params.parse({ threadId: 'fixture', peek: true, page: { turnLimit: 20 } }),
    ).toMatchObject({ peek: true, page: { turnLimit: 20 } })
    expect(params.safeParse({ threadId: 'fixture', peek: 'yes' }).success).toBe(false)
  })
  it.each([
    { page: { turnLimit: 0 } },
    { page: { turnLimit: 101 } },
    { page: { turnLimit: 1.5 } },
    { page: { before: '' } },
    { page: { before: 'x'.repeat(513) } },
    { page: {}, afterSeq: 0 },
  ])('rejects ambiguous or unbounded page parameters: %j', (request) => {
    expect(() => params.parse({ threadId: 'fixture', ...request })).toThrow()
  })
  it('distinguishes an exhausted page from a legacy response', () => {
    const schema = methods['thread.history'].result
    expect(schema.parse({ events: [], running: false }).page).toBeUndefined()
    expect(
      schema.parse({ events: [], running: false, page: { olderCursor: null, snapshotSeq: 42 } })
        .page,
    ).toEqual({ olderCursor: null, snapshotSeq: 42 })
    expect(() =>
      schema.parse({ events: [], running: false, page: { olderCursor: null, snapshotSeq: -1 } }),
    ).toThrow()
  })
})

describe('feedback contracts', () => {
  const draft = {
    kind: 'bug',
    message: 'The export button does nothing.',
    includeError: true,
    includeDiagnostics: true,
    context: {
      source: 'error_report',
      threadId: 'th1',
      provider: 'codex',
      model: 'gpt-5-codex',
      surface: 'chat',
      error: { kind: 'turn', message: 'Codex exited unexpectedly' },
    },
  } as const

  it('accepts a bounded draft and rejects unknown kinds, sources and oversize text', () => {
    expect(methods['feedback.preview'].params.parse(draft)).toEqual(draft)
    expect(
      methods['feedback.preview'].params.parse({
        kind: 'idea',
        message: '',
        includeError: false,
        includeDiagnostics: false,
        context: { source: 'account_menu' },
      }),
    ).toMatchObject({ kind: 'idea' })
    expect(() =>
      methods['feedback.preview'].params.parse({ ...draft, kind: 'complaint' }),
    ).toThrow()
    expect(() =>
      methods['feedback.preview'].params.parse({
        ...draft,
        context: { ...draft.context, source: 'background' },
      }),
    ).toThrow()
    expect(() =>
      methods['feedback.preview'].params.parse({
        ...draft,
        message: 'x'.repeat(FEEDBACK_MESSAGE_MAX + 1),
      }),
    ).toThrow()
    expect(() =>
      methods['feedback.preview'].params.parse({ ...draft, email: `${'a'.repeat(250)}@x.io` }),
    ).toThrow()
    expect(() =>
      methods['feedback.preview'].params.parse({
        ...draft,
        context: {
          ...draft.context,
          error: { kind: 'turn', message: 'x'.repeat(FEEDBACK_MESSAGE_MAX + 1) },
        },
      }),
    ).toThrow()
  })

  it('requires a UUID submission id so a repeated click can be recognised', () => {
    const submissionId = '7f8c3c1e-3a4b-4c5d-8e9f-0a1b2c3d4e5f'
    expect(methods['feedback.submit'].params.parse({ ...draft, submissionId })).toMatchObject({
      submissionId,
    })
    expect(() => methods['feedback.submit'].params.parse(draft)).toThrow()
    expect(() =>
      methods['feedback.submit'].params.parse({ ...draft, submissionId: 'click-1' }),
    ).toThrow()
  })

  it('reports failures as typed results with an optional wait', () => {
    const result = methods['feedback.submit'].result
    expect(result.parse({ ok: true })).toEqual({ ok: true })
    expect(
      result.parse({
        ok: false,
        code: 'rate_limited',
        message: 'Too many reports. Try again in a minute.',
        retryAfterMs: 60_000,
      }),
    ).toMatchObject({ code: 'rate_limited', retryAfterMs: 60_000 })
    expect(() => result.parse({ ok: false, code: 'teapot', message: 'no' })).toThrow()
    expect(() => result.parse({ ok: false, code: 'network', message: 'x'.repeat(301) })).toThrow()
  })

  it('describes a disabled build without exposing configuration', () => {
    const status = methods['feedback.status'].result
    expect(status.parse({ enabled: false, reason: 'not_configured' })).toEqual({
      enabled: false,
      reason: 'not_configured',
    })
    expect(status.parse({ enabled: true, retryAfterMs: 12_000 })).toEqual({
      enabled: true,
      retryAfterMs: 12_000,
    })
    expect(() => status.parse({ enabled: true, retryAfterMs: -1 })).toThrow()
    expect(methods['feedback.preview'].result.parse({ payload: '{}', redactions: 2 })).toEqual({
      payload: '{}',
      redactions: 2,
    })
  })
})

describe('model metadata contracts', () => {
  const base = {
    id: 'gpt-6.1-sol',
    displayName: 'GPT-6.1-Sol',
    isDefault: true,
    reasoningEfforts: ['low', 'medium', 'high'],
  }
  const result = methods['models.list'].result

  it('keeps lists without metadata valid for older adapters', () => {
    expect(result.parse({ models: [base] })).toEqual({
      models: [{ ...base, serviceTiers: [] }],
    })
  })

  it('accepts lab, family, generation, release date and curation flags', () => {
    const model = {
      ...base,
      lab: 'OpenAI',
      family: 'gpt-sol',
      generation: '6.1',
      released: '2026-10-02',
      recommended: true,
      deprecated: false,
    }
    expect(result.parse({ models: [model] }).models[0]).toMatchObject(model)
    expect(result.parse({ models: [{ ...base, generation: '6' }] }).models[0]?.generation).toBe('6')
  })

  it.each([
    { generation: 6 },
    { generation: '' },
    { generation: '6.x' },
    { generation: 'v6.1' },
    { generation: '6.' },
    { released: '2026-10' },
    { released: '02.10.2026' },
    { released: '2026-10-02T12:00:00Z' },
    { lab: '' },
    { family: '' },
    { recommended: 'yes' },
    { deprecated: 1 },
  ])('rejects malformed metadata: %j', (metadata) => {
    expect(result.safeParse({ models: [{ ...base, ...metadata }] }).success).toBe(false)
  })

  it('announces a changed model list per provider and optional agent', () => {
    expect(channels['models.changed'].parse({ provider: 'codex' })).toEqual({ provider: 'codex' })
    expect(channels['models.changed'].parse({ provider: 'acp', agent: 'kimi' })).toEqual({
      provider: 'acp',
      agent: 'kimi',
    })
    expect(channels['models.changed'].safeParse({ provider: 'acp', agent: '' }).success).toBe(false)
    expect(channels['models.changed'].safeParse({ provider: 'nope' }).success).toBe(false)
  })
})

describe('provider command contracts', () => {
  const list = methods['commands.list']

  it('lists commands for a project, optionally from one chat', () => {
    const params = { provider: 'claude-code', projectPath: 'D:\\project' }
    expect(list.params.parse(params)).toEqual(params)
    expect(list.params.parse({ ...params, threadId: 'th1' })).toEqual({
      ...params,
      threadId: 'th1',
    })
    expect(list.params.safeParse({ ...params, threadId: '' }).success).toBe(false)
    expect(list.params.safeParse({ ...params, projectPath: '' }).success).toBe(false)
  })

  it('round-trips commands and skills with hints and aliases', () => {
    const result = {
      commands: [
        { name: 'context', description: 'Show context usage' },
        {
          name: 'design-taste:design-taste',
          description: 'Build pages from references',
          argumentHint: '<page>',
          aliases: ['taste'],
          kind: 'skill',
          source: 'plugin',
        },
        { name: 'review', description: '', kind: 'command', source: 'builtin' },
        { name: 'mcp__docs__search', description: '', source: 'mcp' },
      ],
      loading: false,
    }
    expect(list.result.parse(result)).toEqual(result)
    expect(list.result.parse({ commands: [], loading: true })).toEqual({
      commands: [],
      loading: true,
    })
    expect(list.result.safeParse({ commands: [] }).success).toBe(false)
  })

  it.each([
    { name: '/context' },
    { name: '' },
    { name: 'two words' },
    { name: 'context', aliases: ['/ctx'] },
    { name: 'context', argumentHint: '' },
    { name: 'context', kind: 'prompt' },
    { name: 'context', source: 'user' },
  ])('rejects malformed commands: %j', (command) => {
    expect(
      list.result.safeParse({ commands: [{ description: '', ...command }], loading: false })
        .success,
    ).toBe(false)
  })

  it('announces changed commands and accepts a commands watch', () => {
    expect(
      channels['commands.changed'].parse({ provider: 'grok', projectPath: 'D:\\project' }),
    ).toEqual({ provider: 'grok', projectPath: 'D:\\project' })
    expect(channels['commands.changed'].safeParse({ provider: 'grok' }).success).toBe(false)
    expect(
      methods['providers.watch'].params.parse({
        provider: 'claude-code',
        projectPath: '/repo',
        targets: ['skills', 'mcp', 'commands'],
      }).targets,
    ).toEqual(['skills', 'mcp', 'commands'])
  })

  it("watches an account's own skills and servers, and the default account's without one", () => {
    const watch = { provider: 'codex', projectPath: '/repo', targets: ['skills', 'mcp'] }
    expect(methods['providers.watch'].params.parse(watch)).toEqual(watch)
    expect(methods['providers.watch'].params.parse({ ...watch, accountId: 'work-2' })).toEqual({
      ...watch,
      accountId: 'work-2',
    })
    expect(
      methods['providers.watch'].params.safeParse({ ...watch, accountId: 'Work 2' }).success,
    ).toBe(false)
  })
})

describe('MCP inventory state contracts', () => {
  const capabilities = {
    inventory: true,
    add: true,
    update: true,
    remove: true,
    reload: false,
    startOAuth: false,
    cancelOAuth: false,
  }

  it('keeps hiding inherited servers optional so legacy capabilities still parse', () => {
    expect(McpCapabilitiesSchema.parse(capabilities).hideInherited).toBeUndefined()
    expect(McpCapabilitiesSchema.parse({ ...capabilities, hideInherited: false })).toEqual({
      ...capabilities,
      hideInherited: false,
    })
    expect(McpCapabilitiesSchema.safeParse({ ...capabilities, hideInherited: 'no' }).success).toBe(
      false,
    )
  })

  it('marks an unsettled server list as loading', () => {
    const result = methods['mcp.list'].result
    expect(result.parse({ capabilities, servers: [] }).loading).toBeUndefined()
    expect(result.parse({ capabilities, servers: [], loading: true })).toEqual({
      capabilities,
      servers: [],
      loading: true,
    })
    expect(result.safeParse({ capabilities, servers: [], loading: 1 }).success).toBe(false)
  })
})

describe('MCP servers for every project', () => {
  const row = { id: 'x', scope: 'global', enabled: true, tools: [], resources: [] }
  const capabilities = {
    inventory: true,
    add: true,
    update: true,
    remove: true,
    reload: false,
    startOAuth: true,
    cancelOAuth: true,
  }
  const save = methods['mcp.saveShared'].params
  const github = {
    id: 'syntax-github',
    displayName: 'GitHub',
    enabled: true,
    for: [{ provider: 'claude-code' }, { provider: 'codex', accountId: 'work-2' }],
    transport: { type: 'http', url: 'https://api.example.test/mcp/' },
  }
  const withServer = (change: object) => save.safeParse({ server: { ...github, ...change } })

  it('leaves an answer from before as it was', () => {
    const old = { capabilities, servers: [{ ...row, resourceTemplates: [] }] }
    expect(methods['mcp.list'].result.parse(old)).toEqual(old)
    const ask = { provider: 'codex', projectPath: '/repo' }
    expect(methods['mcp.list'].params.parse(ask)).toEqual(ask)
    expect(methods['mcp.list'].params.parse({ ...ask, fresh: true }).fresh).toBe(true)
  })

  it('tells an address without what could carry a key', () => {
    const address = (value: string) =>
      McpServerSchema.safeParse({ ...row, resourceTemplates: [], address: value }).success
    expect(address('https://mcp.example.test')).toBe(true)
    expect(address('http://127.0.0.1:4000')).toBe(true)
    for (const more of [
      'https://mcp.example.test/',
      'https://mcp.example.test/s/secret',
      'https://mcp.example.test?key=secret',
      'https://name:secret@mcp.example.test',
      'file:///tmp',
    ])
      expect(address(more), more).toBe(false)
  })

  it('offers what an account can bring, with the page to connect it on', () => {
    const offer = { name: 'Mail', connectUrl: 'https://example.test/connectors', unsure: true }
    const answer = { capabilities: { ...capabilities, keepsKeys: true }, servers: [] }
    expect(methods['mcp.list'].result.parse({ ...answer, offers: [offer] })).toEqual({
      ...answer,
      offers: [offer],
    })
    const needs = { name: 'Mail', connectUrl: 'https://example.test', needs: 'plan' }
    expect(McpOfferSchema.safeParse(needs).success).toBe(true)
    expect(McpOfferSchema.safeParse({ name: 'Mail' }).success).toBe(false)
  })

  it('saves a server for named agents and accounts, by an id of its own kind', () => {
    expect(save.parse({ server: github })).toEqual({ server: github })
    expect(withServer({ for: [] }).success).toBe(true)
    expect(
      withServer({ transport: { type: 'stdio', command: 'npx', args: ['-y', 'x'] } }).success,
    ).toBe(true)
    expect(github.id.startsWith(SHARED_MCP_ID_PREFIX)).toBe(true)
    for (const id of [
      'github',
      'syntax-',
      'syntax-GitHub',
      'syntax-a b',
      `syntax-${'a'.repeat(41)}`,
    ])
      expect(withServer({ id }).success, id).toBe(false)
  })

  it('takes a key beside the server only, and never one in its headers or environment', () => {
    const literal = { source: 'literal', value: 'secret' }
    const url = 'https://api.example.test/mcp/'
    expect(
      withServer({ transport: { type: 'http', url, headers: { Authorization: literal } } }).success,
    ).toBe(false)
    expect(
      withServer({ transport: { type: 'stdio', command: 'npx', environment: { KEY: literal } } })
        .success,
    ).toBe(false)
    const key = (header: string, value: string) =>
      save.safeParse({ server: github, key: { header, value } }).success
    expect(key('Authorization', 'Bearer a')).toBe(true)
    expect(key('Authorization', 'a'.repeat(1024))).toBe(true)
    expect(key('Authorization', 'a'.repeat(1025))).toBe(false)
    expect(key('Authorization', '')).toBe(false)
    expect(key('Two Words', 'a')).toBe(false)
    expect(methods['mcp.saveShared'].result.parse({ key: 'secret' })).toEqual({})
  })
})

describe('limit freshness contracts', () => {
  const usage = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
  }
  const summary = (source: unknown) =>
    methods['usage.summary'].result.safeParse({
      session: usage,
      today: usage,
      limits:
        typeof source === 'object' && source !== null && 'limits' in source
          ? (source as { limits: unknown }).limits
          : [],
      limitSource: source,
    })
  const row = {
    id: 'five_hour',
    label: 'Session',
    usedPercent: 40,
    resetsAt: 1_800_000,
    windowMinutes: 300,
  }

  it('keeps the old shapes valid', () => {
    expect(summary({ provider: 'codex', status: 'ready', limits: [] }).success).toBe(true)
    expect(summary({ provider: 'api', status: 'unavailable' }).success).toBe(true)
    expect(
      summary({
        provider: 'codex',
        status: 'ready',
        limits: [{ label: '5 hours', usedPercent: 25 }],
      }).success,
    ).toBe(true)
  })

  it('carries ids, windows and last-known state through the mirrored limits', () => {
    const source = {
      provider: 'claude-code',
      status: 'ready',
      limits: [row, { id: 'seven_day', label: 'Weekly', usedPercent: 10, windowMinutes: 10_080 }],
      checkedAt: 1_760_000_000_000,
      origin: 'live',
      stale: true,
      refreshError: 'Claude did not report its limits in time.',
      retryAt: 1_760_000_300_000,
    }
    const parsed = summary(source)
    expect(parsed.success).toBe(true)
    expect(parsed.data?.limitSource).toEqual(source)
    expect(parsed.data?.limits).toEqual(source.limits)
  })

  it('reports why limits are unavailable and when the server retries', () => {
    const failed = {
      provider: 'grok',
      status: 'unavailable',
      reason: 'failed',
      error: 'Grok Build did not report its credits.',
      retryAt: 1_760_000_120_000,
    }
    expect(summary(failed).data?.limitSource).toEqual(failed)
    for (const reason of ['unsupported', 'noPlan'])
      expect(summary({ provider: 'api', status: 'unavailable', reason }).success).toBe(true)
  })

  it.each([
    ['empty id', { limits: [{ ...row, id: '' }] }],
    ['long id', { limits: [{ ...row, id: 'x'.repeat(81) }] }],
    ['zero window', { limits: [{ ...row, windowMinutes: 0 }] }],
    ['fractional window', { limits: [{ ...row, windowMinutes: 1.5 }] }],
    ['negative check time', { checkedAt: -1 }],
    ['unknown origin', { origin: 'cache' }],
    ['stale false', { stale: false }],
    ['error without stale', { refreshError: 'Failed.' }],
    ['retry without stale', { retryAt: 1 }],
    ['empty error', { stale: true, refreshError: '' }],
    ['long error', { stale: true, refreshError: 'x'.repeat(301) }],
  ])('rejects a ready source with %s', (_name, change) => {
    const source = { provider: 'claude-code', status: 'ready', limits: [row], ...change }
    expect(summary(source).success).toBe(false)
  })

  it.each([
    ['unknown reason', { reason: 'offline' }],
    ['error without failed', { reason: 'noPlan', error: 'No plan.' }],
    ['retry without reason', { retryAt: 1 }],
    ['negative retry', { reason: 'failed', retryAt: -1 }],
  ])('rejects an unavailable source with %s', (_name, change) => {
    expect(summary({ provider: 'grok', status: 'unavailable', ...change }).success).toBe(false)
  })

  it('pushes a provider source and accepts a read intent', () => {
    const source = { provider: 'codex', status: 'ready', limits: [row], origin: 'live' }
    expect(channels['usage.limits'].parse({ source })).toEqual({ source })
    expect(channels['usage.limits'].safeParse({ source: { provider: 'codex' } }).success).toBe(
      false,
    )
    const params = methods['usage.summary'].params
    for (const intent of ['background', 'visible', 'retry'])
      expect(params.parse({ provider: 'codex', intent })).toEqual({ provider: 'codex', intent })
    expect(params.parse({ threadId: 'th1', intent: 'visible' })).toEqual({
      threadId: 'th1',
      intent: 'visible',
    })
    expect(params.safeParse({ provider: 'codex', intent: 'always' }).success).toBe(false)
  })
})

describe('subagent contracts', () => {
  const call = {
    id: 'toolu_1-call',
    turnId: 't1',
    type: 'tool_call',
    status: 'started',
    text: 'Agent',
    createdAt: 1,
  }
  const subagent = {
    id: 'toolu_1',
    name: 'Explore',
    description: 'Find the config loader',
    state: 'running',
    background: true,
    toolUses: 4,
    tokens: 12_345,
    durationMs: 8_200.5,
    lastTool: 'Grep',
    summary: 'Reading apps/server/src/config.ts',
  }
  const capabilities = {
    steer: true,
    fork: false,
    interrupt: true,
    reasoningItems: true,
    approvals: true,
    images: true,
  }

  it('keeps tool calls without a subagent valid', () => {
    expect(ItemSchema.parse(call)).toEqual(call)
    expect(ItemSchema.parse(call).subagent).toBeUndefined()
  })

  it('reads a native sub-agent transcript without changing existing snapshots', () => {
    const method = methods['thread.subagentTranscript']
    expect(method.params.parse({ threadId: 'parent', itemId: call.id })).toEqual({
      threadId: 'parent',
      itemId: call.id,
    })
    for (const params of [
      { threadId: '', itemId: call.id },
      { threadId: 'parent', itemId: '' },
    ])
      expect(method.params.safeParse(params).success).toBe(false)
    expect(method.result.parse({ items: [] })).toEqual({ items: [] })
    expect(method.result.parse({ items: [call] })).toEqual({ items: [call] })
    expect(method.result.safeParse({ items: [{ ...call, type: 'made-up' }] }).success).toBe(false)
    expect(method.result.parse({ items: [call], omitted: 120 })).toEqual({
      items: [call],
      omitted: 120,
    })
    for (const omitted of [0, -1, 1.5, '3'])
      expect(method.result.safeParse({ items: [call], omitted }).success).toBe(false)
    expect(ItemSchema.parse({ ...call, subagent }).subagent).not.toHaveProperty('transcriptId')
    const native = { ...subagent, transcriptId: 'provider-owned-reference' }
    expect(ItemSchema.parse({ ...call, subagent: native }).subagent).toEqual(native)
    expect(
      ItemSchema.safeParse({ ...call, subagent: { ...subagent, transcriptId: '' } }).success,
    ).toBe(false)
    expect(CapabilitiesSchema.parse(capabilities)).not.toHaveProperty('subagentTranscript')
    for (const subagentTranscript of [true, false])
      expect(
        CapabilitiesSchema.parse({ ...capabilities, subagentTranscript }).subagentTranscript,
      ).toBe(subagentTranscript)
    expect(
      CapabilitiesSchema.safeParse({ ...capabilities, subagentTranscript: 'yes' }).success,
    ).toBe(false)
  })

  it('round-trips a subagent snapshot on its spawning tool call', () => {
    const item = { ...call, subagent }
    expect(ItemSchema.parse(item)).toEqual(item)
    expect(
      DomainEventSchema.parse({
        type: 'item.completed',
        item: { ...item, status: 'completed', subagent: { id: 'toolu_1', state: 'completed' } },
      }),
    ).toMatchObject({ item: { subagent: { id: 'toolu_1', state: 'completed' } } })
    for (const state of ['running', 'completed', 'failed', 'interrupted'])
      expect(ItemSchema.parse({ ...call, subagent: { id: 'a', state } }).subagent?.state).toBe(
        state,
      )
  })

  it.each([
    ['empty id', { id: '' }],
    ['missing state', { state: undefined }],
    ['unknown state', { state: 'queued' }],
    ['negative tool uses', { toolUses: -1 }],
    ['fractional tool uses', { toolUses: 1.5 }],
    ['negative tokens', { tokens: -3 }],
    ['negative duration', { durationMs: -1 }],
    ['empty last tool', { lastTool: '' }],
    ['empty name', { name: '' }],
    ['string background', { background: 'yes' }],
  ])('rejects a subagent with %s', (_name, change) => {
    expect(ItemSchema.safeParse({ ...call, subagent: { ...subagent, ...change } }).success).toBe(
      false,
    )
  })

  it('carries where a TasteCode sub-agent runs, and still reads snapshots without it', () => {
    const crossProvider = {
      ...subagent,
      threadId: 'codex-child-1',
      provider: 'codex',
      model: 'gpt-5.5',
      attention: 'approval',
    }
    expect(ItemSchema.parse({ ...call, subagent: crossProvider }).subagent).toEqual(crossProvider)
    expect(ItemSchema.parse({ ...call, subagent }).subagent).toEqual(subagent)
    for (const attention of ['approval', 'input'])
      expect(
        ItemSchema.parse({ ...call, subagent: { ...subagent, attention } }).subagent?.attention,
      ).toBe(attention)
  })

  it('carries the account a TasteCode sub-agent runs as, and still reads snapshots without it', () => {
    const onAccount = { ...subagent, threadId: 'claude-child-1', provider: 'claude-code' }
    expect(
      ItemSchema.parse({ ...call, subagent: { ...onAccount, accountId: 'work-2' } }).subagent,
    ).toEqual({ ...onAccount, accountId: 'work-2' })
    expect(ItemSchema.parse({ ...call, subagent: onAccount }).subagent).not.toHaveProperty(
      'accountId',
    )
    expect(
      methods['thread.subagents'].result.parse({
        subagents: [
          { itemId: 'subagent-1', createdAt: 1, subagent: { id: 'a1', state: 'running' } },
        ],
      }).subagents[0]!.subagent,
    ).not.toHaveProperty('accountId')
  })

  it.each([
    ['empty thread id', { threadId: '' }],
    ['unknown provider', { provider: 'gemini-web' }],
    ['empty model', { model: '' }],
    ['empty agent', { agent: '' }],
    ['unknown attention', { attention: 'review' }],
    ['empty account', { accountId: '' }],
    ['account id that is not one', { accountId: 'Work Account' }],
  ])('rejects a TasteCode sub-agent with %s', (_name, change) => {
    expect(ItemSchema.safeParse({ ...call, subagent: { ...subagent, ...change } }).success).toBe(
      false,
    )
  })

  it('lists a chat’s TasteCode sub-agents with the row that shows each', () => {
    expect(methods['thread.subagents'].params.parse({ threadId: 'th1' })).toEqual({
      threadId: 'th1',
    })
    expect(methods['thread.subagents'].params.safeParse({ threadId: '' }).success).toBe(false)
    const listed = {
      subagents: [
        {
          itemId: 'subagent-codex-child-1',
          createdAt: 10,
          subagent: { id: 'a1', state: 'running', threadId: 'codex-child-1', provider: 'codex' },
        },
      ],
    }
    expect(methods['thread.subagents'].result.parse(listed)).toEqual(listed)
    expect(methods['thread.subagents'].result.parse({ subagents: [] })).toEqual({ subagents: [] })
    expect(
      methods['thread.subagents'].result.safeParse({
        subagents: [{ itemId: '', createdAt: 1, subagent: { id: 'a1', state: 'running' } }],
      }).success,
    ).toBe(false)
  })

  it('routes a sub-agent’s own events on their own channel', () => {
    const data = {
      threadId: 'codex-child-1',
      parentThreadId: 'claude-code-parent',
      seq: 4,
      event: { type: 'item.delta', turnId: 't1', itemId: 'm1', textDelta: 'hi' },
    }
    expect(channels['subagent.event'].parse(data)).toEqual(data)
    const { seq: _seq, ...withoutSeq } = data
    expect(channels['subagent.event'].parse(withoutSeq)).toEqual(withoutSeq)
    const { parentThreadId: _parent, ...withoutParent } = data
    expect(channels['subagent.event'].safeParse(withoutParent).success).toBe(false)
  })

  it('declares how an engine reports subagents, absent for plain tool calls', () => {
    expect(CapabilitiesSchema.parse(capabilities).subagents).toBeUndefined()
    for (const subagents of ['summary', 'progress'])
      expect(CapabilitiesSchema.parse({ ...capabilities, subagents }).subagents).toBe(subagents)
    expect(CapabilitiesSchema.safeParse({ ...capabilities, subagents: 'live' }).success).toBe(false)
    expect(CapabilitiesSchema.safeParse({ ...capabilities, subagents: true }).success).toBe(false)
  })
})

describe('provider source shape contracts', () => {
  const status = {
    id: 'codex',
    displayName: 'Codex',
    installed: true,
    auth: 'authenticated',
  }
  const list = methods['providers.list'].result

  it('keeps provider statuses without a declared shape valid', () => {
    expect(list.parse({ providers: [status] }).providers[0]?.source).toBeUndefined()
  })

  it('declares what each kind of source must name', () => {
    const shapes = [
      { ...status, source: { agent: 'optional', connection: false, direct: true } },
      { ...status, id: 'pi', source: { agent: 'required', connection: false, direct: true } },
      { ...status, id: 'acp', source: { agent: 'required', connection: false, direct: false } },
      { ...status, id: 'api', source: { agent: 'none', connection: true, direct: false } },
    ]
    expect(list.parse({ providers: shapes })).toEqual({ providers: shapes })
  })

  it.each([
    { agent: 'sometimes', connection: false, direct: true },
    { agent: 'optional', connection: 'no', direct: true },
    { agent: 'optional', connection: false },
    { connection: false, direct: true },
    'direct',
  ])('rejects a malformed shape: %j', (source) => {
    expect(list.safeParse({ providers: [{ ...status, source }] }).success).toBe(false)
  })
})

describe('provider account contracts', () => {
  const work = {
    id: 'work',
    provider: 'codex',
    label: 'Work',
    home: 'C:\\Users\\me\\AppData\\Roaming\\TasteCode\\accounts\\codex\\work',
    managed: true,
    email: 'me@example.com',
    plan: 'pro',
    createdAt: 1_760_000_000_000,
  }
  const defaultAccount = { id: 'default', provider: 'codex', label: 'Personal', managed: false }

  it('lists accounts with the default first and the active one per provider', () => {
    const list = methods['accounts.list']
    expect(list.params.parse({})).toEqual({})
    expect(list.params.parse({ provider: 'claude-code' })).toEqual({ provider: 'claude-code' })
    const result = { accounts: [defaultAccount, work], active: { codex: 'work' } }
    expect(list.result.parse(result)).toEqual(result)
    expect(list.result.parse({ accounts: [], active: {} })).toEqual({ accounts: [], active: {} })
    expect(list.result.safeParse({ accounts: [], active: { nope: 'work' } }).success).toBe(false)
    expect(list.result.safeParse({ accounts: [], active: { codex: 'Work' } }).success).toBe(false)
  })

  it('keeps the default account on the CLI folder and every other one on its own', () => {
    const list = methods['accounts.list'].result
    const parse = (account: unknown) => list.safeParse({ accounts: [account], active: {} }).success
    expect(parse({ ...work, home: '/Users/me/.codex-second', managed: false })).toBe(true)
    expect(parse({ ...work, home: '\\\\server\\share\\codex' })).toBe(true)
    for (const bad of [
      { ...defaultAccount, home: work.home },
      { ...defaultAccount, managed: true },
      { ...work, home: undefined },
      { ...work, home: 'relative\\folder' },
      { ...work, home: '~/.codex' },
      { ...work, home: 'C:\\bad\0path' },
      { ...work, id: 'Work' },
      { ...work, id: '-work' },
      { ...work, id: 'x'.repeat(65) },
      { ...work, label: '' },
      { ...work, label: '   ' },
      { ...work, label: 'x'.repeat(81) },
      { ...work, email: '' },
      { ...work, managed: undefined },
    ])
      expect(parse(bad), JSON.stringify(bad)).toBe(false)
  })

  it('creates a managed home or uses an existing folder, never a path-free one', () => {
    const create = methods['accounts.create']
    const managed = { provider: 'claude-code', label: 'Work', home: { kind: 'managed' } }
    expect(create.params.parse(managed)).toEqual(managed)
    const existing = {
      provider: 'codex',
      label: ' Second ',
      home: { kind: 'existing', path: 'E:\\Codex\\.codex-second' },
    }
    expect(create.params.parse(existing).label).toBe('Second')
    for (const home of [
      undefined,
      { kind: 'existing' },
      { kind: 'existing', path: 'codex' },
      { kind: 'existing', path: '' },
      { kind: 'copy' },
    ])
      expect(create.params.safeParse({ ...managed, home }).success).toBe(false)
    expect(create.result.parse({ account: work })).toEqual({ account: work })
  })

  it('renames, removes and activates by provider and account id', () => {
    expect(
      methods['accounts.rename'].params.parse({
        provider: 'codex',
        accountId: 'work',
        label: 'Client',
      }),
    ).toEqual({ provider: 'codex', accountId: 'work', label: 'Client' })
    const remove = methods['accounts.remove'].params
    expect(remove.parse({ provider: 'codex', accountId: 'work' }).deleteHome).toBeUndefined()
    expect(
      remove.parse({ provider: 'codex', accountId: 'work', deleteHome: true }).deleteHome,
    ).toBe(true)
    expect(remove.safeParse({ provider: 'codex', accountId: '' }).success).toBe(false)
    expect(
      methods['accounts.setActive'].params.parse({ provider: 'codex', accountId: 'default' }),
    ).toEqual({ provider: 'codex', accountId: 'default' })
    expect(channels['accounts.changed'].parse({ provider: 'claude-code' })).toEqual({
      provider: 'claude-code',
    })
    expect(channels['accounts.changed'].safeParse({}).success).toBe(false)
  })

  it('keeps context settings of their own for further accounts', () => {
    const own = {
      provider: 'claude-code',
      accountId: 'personal-1a2b3c',
      settings: { compactAt: 80 },
    }
    expect(methods['providers.accountContextSettings'].params.parse({})).toEqual({})
    const update = methods['providers.updateAccountContextSettings']
    expect(update.params.parse(own)).toEqual(own)
    expect(update.params.parse({ ...own, settings: {} })).toEqual({ ...own, settings: {} })
    expect(update.result.parse({ accounts: [own] })).toEqual({ accounts: [own] })
    for (const bad of [{ accountId: '' }, { accountId: 'Not An Id' }, { provider: 'nobody' }]) {
      expect(update.params.safeParse({ ...own, ...bad }).success).toBe(false)
    }
    expect(update.params.safeParse({ ...own, settings: { compactAt: 5 } }).success).toBe(false)
  })

  it('keeps a runtime of their own for further accounts', () => {
    const own = { provider: 'claude-code', accountId: 'personal-1a2b3c', runtime: 'cli' }
    expect(methods['providers.accountRuntimeSettings'].params.parse({})).toEqual({})
    const update = methods['providers.updateAccountRuntimeSetting']
    expect(update.params.parse(own)).toEqual(own)
    expect(update.params.parse({ ...own, runtime: null })).toEqual({ ...own, runtime: null })
    expect(update.result.parse({ accounts: [own] })).toEqual({ accounts: [own] })
    for (const bad of [{ accountId: 'Not An Id' }, { provider: 'nobody' }, { runtime: '' }]) {
      expect(update.params.safeParse({ ...own, ...bad }).success).toBe(false)
    }
    expect(update.result.safeParse({ accounts: [{ ...own, runtime: null }] }).success).toBe(false)
  })

  it('lists config folders found on the machine to offer as accounts', () => {
    const found = {
      provider: 'claude-code',
      home: '/Users/me/.claude_personal',
      label: 'Personal',
      lastUsed: 1_790_000_000_000,
    }
    const detect = methods['accounts.detect']
    expect(detect.params.parse({})).toEqual({})
    expect(detect.result.parse({ found: [found] })).toEqual({ found: [found] })
    const { lastUsed: _, ...undated } = found
    expect(detect.result.parse({ found: [undated] })).toEqual({ found: [undated] })
    for (const bad of [{ home: 'relative/dir' }, { label: '' }, { provider: 'nobody' }]) {
      expect(detect.result.safeParse({ found: [{ ...found, ...bad }] }).success).toBe(false)
    }
  })

  it('scopes sign-in, models and limits to an optional account', () => {
    for (const method of [
      'auth.status',
      'auth.startLogin',
      'auth.signOut',
      'models.list',
    ] as const) {
      expect(methods[method].params.parse({ provider: 'codex' })).toEqual({ provider: 'codex' })
      expect(methods[method].params.parse({ provider: 'codex', accountId: 'work' })).toEqual({
        provider: 'codex',
        accountId: 'work',
      })
      expect(
        methods[method].params.safeParse({ provider: 'codex', accountId: 'Work' }).success,
      ).toBe(false)
    }
    expect(
      methods['auth.cancelLogin'].params.parse({
        provider: 'codex',
        accountId: 'work',
        loginId: 'l1',
      }),
    ).toEqual({ provider: 'codex', accountId: 'work', loginId: 'l1' })
    expect(
      methods['auth.useApiKey'].params.parse({ provider: 'codex', accountId: 'work', apiKey: 'k' })
        .accountId,
    ).toBe('work')
    for (const channel of ['models.changed', 'usage.changed'] as const)
      expect(channels[channel].parse({ provider: 'codex', accountId: 'work' })).toEqual({
        provider: 'codex',
        accountId: 'work',
      })
    expect(
      channels['auth.event'].parse({
        provider: 'claude-code',
        accountId: 'work',
        loginId: 'l1',
        success: true,
        error: null,
      }).accountId,
    ).toBe('work')
    expect(methods['usage.summary'].params.parse({ provider: 'codex', accountId: 'work' })).toEqual(
      { provider: 'codex', accountId: 'work' },
    )
    for (const source of [
      { provider: 'codex', accountId: 'work', status: 'ready', limits: [] },
      { provider: 'codex', accountId: 'work', status: 'unavailable', reason: 'noPlan' },
    ])
      expect(channels['usage.limits'].parse({ source })).toEqual({ source })
    expect(
      channels['usage.limits'].safeParse({
        source: { provider: 'codex', accountId: '', status: 'ready', limits: [] },
      }).success,
    ).toBe(false)
    expect(
      methods['providers.launch'].params.parse({
        provider: 'claude-code',
        accountId: 'work',
        columns: 80,
        rows: 24,
      }).accountId,
    ).toBe('work')
    expect(
      methods['usage.consumeReset'].params.parse({
        provider: 'codex',
        accountId: 'work',
        idempotencyKey: '7f0b7f6e-55a5-4b8e-9d0e-3c1d2f4a5b6c',
      }).accountId,
    ).toBe('work')
  })

  it('pins a chat to its account and can continue an earlier chat', () => {
    const start = methods['thread.start'].params
    const params = {
      provider: 'codex',
      workspacePath: 'D:\\x',
      accountId: 'work',
      continueFrom: 'th1',
    }
    expect(start.parse(params)).toEqual(params)
    expect(start.parse({ provider: 'codex', workspacePath: 'D:\\x' }).accountId).toBeUndefined()
    expect(start.safeParse({ ...params, accountId: 'Work' }).success).toBe(false)
    expect(start.safeParse({ ...params, continueFrom: '' }).success).toBe(false)
    const thread = { id: 'th2', provider: 'codex', workspacePath: 'D:\\x', createdAt: 1 }
    expect(DomainEventSchema.parse({ type: 'thread.started', thread })).toEqual({
      type: 'thread.started',
      thread,
    })
    expect(
      DomainEventSchema.parse({ type: 'thread.started', thread: { ...thread, accountId: 'work' } }),
    ).toMatchObject({ thread: { accountId: 'work' } })
    const session = {
      id: 'th2',
      title: 'Task',
      provider: 'codex',
      accountId: 'work',
      createdAt: 1,
      running: false,
    }
    const project = { path: 'D:\\x', name: 'x', pinned: false, createdAt: 0, sessions: [session] }
    expect(
      methods['projects.list'].result.parse({ projects: [project] }).projects[0]?.sessions[0]
        ?.accountId,
    ).toBe('work')
    expect(
      methods['projects.list'].result.parse({
        projects: [{ ...project, sessions: [{ ...session, model: 'gpt-5.5' }] }],
      }).projects[0]?.sessions[0]?.model,
    ).toBe('gpt-5.5')
    expect(
      methods['projects.list'].result.safeParse({
        projects: [{ ...project, sessions: [{ ...session, model: '' }] }],
      }).success,
    ).toBe(false)
    const continued = { ...session, id: 'th3', continuedFrom: 'th2' }
    expect(
      methods['projects.list'].result.parse({ projects: [{ ...project, sessions: [continued] }] })
        .projects[0]?.sessions[0]?.continuedFrom,
    ).toBe('th2')
    expect(
      methods['projects.list'].result.safeParse({
        projects: [{ ...project, sessions: [{ ...continued, continuedFrom: '' }] }],
      }).success,
    ).toBe(false)
  })

  it('says what a chat goes on with outside its turn, what of it was lost, and who writes beside it', () => {
    const session = { id: 'th2', title: 'Task', provider: 'codex', createdAt: 1, running: false }
    // A server that predates the fields says nothing about them.
    expect(ProjectSessionSchema.parse(session)).toEqual(session)
    const at = {
      ...session,
      background: { agents: 1, commands: 1, since: 5, newestCommandAt: 9 },
      lostBackground: { count: 7, names: ['pnpm test', 'Read the parser'] },
      writingBeside: ['th3'],
    }
    expect(ProjectSessionSchema.parse(at)).toEqual(at)
    for (const wrong of [
      { background: { agents: -1, commands: 0, since: 5 } },
      { background: { agents: 1, commands: 0 } },
      { lostBackground: { count: 0, names: [] } },
      { lostBackground: { count: 6, names: ['a', 'b', 'c', 'd', 'e', 'f'] } },
      { writingBeside: [''] },
    ])
      expect(ProjectSessionSchema.safeParse({ ...session, ...wrong }).success).toBe(false)
  })

  it("says where a continued chat's earlier uncommitted changes went", () => {
    const result = methods['thread.start'].result
    expect(result.parse({ threadId: 'th2' })).toEqual({ threadId: 'th2' })
    const carried = { threadId: 'th2', earlierChanges: { carried: true } }
    expect(result.parse(carried)).toEqual(carried)
    const kept = { threadId: 'th2', earlierChanges: { carried: false, keptIn: 'D:\\trees\\a1' } }
    expect(result.parse(kept)).toEqual(kept)
    // Changes that stayed behind always say where.
    expect(result.safeParse({ threadId: 'th2', earlierChanges: { carried: false } }).success).toBe(
      false,
    )
    expect(
      result.safeParse({ threadId: 'th2', earlierChanges: { carried: false, keptIn: '' } }).success,
    ).toBe(false)
  })

  it('splits usage history by account on request', () => {
    const history = methods['usage.history'].params
    expect(history.parse({ range: '30d' }).account).toBeUndefined()
    expect(
      history.parse({ range: '30d', account: { provider: 'claude-code', accountId: 'work' } }),
    ).toEqual({ range: '30d', account: { provider: 'claude-code', accountId: 'work' } })
    expect(history.safeParse({ range: '30d', account: { accountId: 'work' } }).success).toBe(false)
    const totals = {
      uncachedInputTokens: 1,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 1,
      reasoningTokens: 0,
      processedTokens: 2,
      estimatedCostUsd: 0,
      cacheSavingsUsd: 0,
      providerReportedCostUsd: 0,
      providerReportedTokens: 0,
      pricedTokens: 0,
      unpricedTokens: 2,
    }
    const row = { provider: 'claude-code', sessionCount: 1, totals }
    expect(UsageHistoryProviderSchema.parse(row)).toEqual(row)
    expect(UsageHistoryProviderSchema.parse({ ...row, accountId: 'work' }).accountId).toBe('work')
    expect(UsageHistoryProviderSchema.safeParse({ ...row, accountId: '' }).success).toBe(false)
  })

  it('declares which engines can run several accounts', () => {
    const capabilities = {
      steer: true,
      fork: true,
      interrupt: true,
      reasoningItems: true,
      approvals: true,
      images: true,
    }
    expect(CapabilitiesSchema.parse(capabilities).multipleAccounts).toBeUndefined()
    expect(
      CapabilitiesSchema.parse({ ...capabilities, multipleAccounts: true }).multipleAccounts,
    ).toBe(true)
    expect(CapabilitiesSchema.safeParse({ ...capabilities, multipleAccounts: 'yes' }).success).toBe(
      false,
    )
  })

  it('keeps image files apart from pixels and lets a model narrow images', () => {
    const capabilities = {
      steer: false,
      fork: false,
      interrupt: true,
      reasoningItems: false,
      approvals: false,
      images: false,
    }
    expect(CapabilitiesSchema.parse(capabilities).imageFiles).toBeUndefined()
    expect(CapabilitiesSchema.parse({ ...capabilities, imageFiles: true })).toMatchObject({
      images: false,
      imageFiles: true,
    })
    expect(CapabilitiesSchema.safeParse({ ...capabilities, imageFiles: 'yes' }).success).toBe(false)
    const model = { id: 'm', displayName: 'M', isDefault: true, reasoningEfforts: [] }
    expect(ModelSchema.parse(model).images).toBeUndefined()
    expect(ModelSchema.parse({ ...model, images: false }).images).toBe(false)
  })
})

describe('attachments.read', () => {
  it('names one chat and one path', () => {
    const read = methods['attachments.read']
    expect(read.params.safeParse({ threadId: 't', path: '/tmp/a.png' }).success).toBe(true)
    expect(read.params.safeParse({ threadId: '', path: '/tmp/a.png' }).success).toBe(false)
    expect(read.params.safeParse({ threadId: 't', path: '' }).success).toBe(false)
    expect(read.result.parse({ mimeType: 'image/png', data: 'AAAA' })).toEqual({
      mimeType: 'image/png',
      data: 'AAAA',
    })
  })
})

describe('agentNotes.settings', () => {
  it('reads every note and changes only the ones named', () => {
    expect(methods['agentNotes.settings'].result.parse({ replyFirst: true })).toEqual({
      replyFirst: true,
    })
    expect(methods['agentNotes.settings'].result.safeParse({}).success).toBe(false)
    const update = methods['agentNotes.updateSettings']
    expect(update.params.parse({})).toEqual({})
    expect(update.params.parse({ replyFirst: false })).toEqual({ replyFirst: false })
    expect(update.params.safeParse({ replyFirst: 'no' }).success).toBe(false)
  })
})

describe('subagents.settings', () => {
  it('leaves other providers unanswered until the user chooses', () => {
    expect(methods['subagents.settings'].result.parse({})).toEqual({})
    expect(methods['subagents.settings'].result.parse({ otherProviders: true })).toEqual({
      otherProviders: true,
    })
    const update = methods['subagents.updateSettings']
    expect(update.params.parse({ otherProviders: false })).toEqual({ otherProviders: false })
    expect(update.params.safeParse({}).success).toBe(false)
    expect(update.params.safeParse({ otherProviders: 'yes' }).success).toBe(false)
  })

  it('leaves the account choice absent, which counts as spread, until the user sets it', () => {
    const settings = methods['subagents.settings'].result
    expect(settings.parse({ otherProviders: false })).not.toHaveProperty('accounts')
    for (const accounts of ['same', 'spread'] as const)
      expect(settings.parse({ accounts })).toEqual({ accounts })
    expect(settings.safeParse({ accounts: 'any' }).success).toBe(false)

    const update = methods['subagents.updateSettings']
    // An older client changes only other providers and leaves the account choice alone.
    expect(update.params.parse({ otherProviders: true })).not.toHaveProperty('accounts')
    expect(update.params.parse({ otherProviders: true, accounts: 'same' })).toEqual({
      otherProviders: true,
      accounts: 'same',
    })
    expect(update.params.safeParse({ accounts: 'same' }).success).toBe(false)
    expect(update.params.safeParse({ otherProviders: true, accounts: 'other' }).success).toBe(false)
  })
})

describe("the user's own browser", () => {
  it('says which ways are on and what one still needs', () => {
    const status = {
      ways: [
        { id: 'chrome', on: true, state: 'needs', needs: 'permission' },
        { id: 'browse', on: false, state: 'off' },
      ],
    }
    expect(methods['ownBrowser.status'].result.parse(status)).toEqual(status)
    expect(channels['ownBrowser.changed'].parse(status)).toEqual(status)
    expect(methods['ownBrowser.status'].result.safeParse({}).success).toBe(false)
  })

  it('connects or disconnects only one way, and only by an explicit answer', () => {
    const set = methods['ownBrowser.set'].params
    expect(set.parse({ id: 'chrome', on: true })).toEqual({ id: 'chrome', on: true })
    expect(set.safeParse({ id: 'chrome' }).success).toBe(false)
    expect(set.safeParse({ on: true }).success).toBe(false)
  })
})

describe('computer use', () => {
  const status = { available: true, enabled: false, controlling: [] }

  it('reports availability, the setting and the chats in control', () => {
    expect(methods['computerUse.status'].result.parse(status)).toEqual(status)
    const controlling = { ...status, enabled: true, controlling: [{ threadId: 't', since: 5 }] }
    expect(channels['computerUse.changed'].parse(controlling)).toEqual(controlling)
    // A status always says whether it is on: absent is not "off" by accident on the wire.
    expect(methods['computerUse.status'].result.safeParse({ available: true }).success).toBe(false)
    expect(
      methods['computerUse.status'].result.safeParse({
        ...status,
        controlling: [{ threadId: '', since: 1 }],
      }).success,
    ).toBe(false)
  })

  it('turns on or off only by an explicit answer', () => {
    const set = methods['computerUse.setEnabled'].params
    expect(set.parse({ enabled: true })).toEqual({ enabled: true })
    expect(set.safeParse({}).success).toBe(false)
    expect(set.safeParse({ enabled: 'yes' }).success).toBe(false)
  })

  it('stops one chat or every chat', () => {
    const stop = methods['computerUse.stop'].params
    expect(stop.parse({})).toEqual({})
    expect(stop.parse({ threadId: 't' })).toEqual({ threadId: 't' })
    expect(stop.safeParse({ threadId: '' }).success).toBe(false)
  })
})

describe('accounts.pool', () => {
  it('describes each account and the combined windows', () => {
    const pool = {
      provider: 'codex',
      accounts: [
        {
          accountId: 'default',
          label: 'Default',
          plan: 'Plus',
          weights: { session: 1, weekly: 1 },
          status: 'ready',
          windows: [
            {
              id: 'codex:secondary',
              label: 'Weekly',
              kind: 'weekly',
              usedPercent: 40,
              resetsAt: 1_800_000_000_000,
            },
          ],
          atLimit: false,
        },
        { accountId: 'work-1a2b3c', label: 'Work', status: 'unknown', windows: [], atLimit: false },
      ],
      windows: [
        {
          id: 'codex:secondary',
          label: 'Weekly',
          kind: 'weekly',
          accounts: 1,
          capacity: 1,
          remaining: 0.6,
          nextResetAt: 1_800_000_000_000,
        },
      ],
      recommended: 'default',
    }
    expect(methods['accounts.pool'].params.parse({ provider: 'codex' })).toEqual({
      provider: 'codex',
    })
    expect(methods['accounts.pool'].result.parse(pool)).toEqual(pool)
  })

  it('refuses a window kind other than session or weekly, and a zero weight', () => {
    const account = {
      accountId: 'default',
      label: 'Default',
      status: 'ready',
      windows: [],
      atLimit: false,
    }
    const result = methods['accounts.pool'].result
    expect(
      result.safeParse({
        provider: 'codex',
        accounts: [
          {
            ...account,
            windows: [{ id: 'm', label: 'Monthly', kind: 'monthly', usedPercent: 1 }],
          },
        ],
        windows: [],
      }).success,
    ).toBe(false)
    expect(
      result.safeParse({
        provider: 'codex',
        accounts: [{ ...account, weights: { weekly: 0 } }],
        windows: [],
      }).success,
    ).toBe(false)
  })
})

describe('chat list changes', () => {
  const session = {
    id: 'thread-1',
    title: 'Fix the build',
    provider: 'codex',
    createdAt: 1,
    running: false,
    lastActiveAt: 2,
  }
  const list = {
    projects: [{ path: 'C:/work', name: 'work', pinned: false, createdAt: 1, sessions: [session] }],
  }

  it('still parses a list and a change from a server without revisions', () => {
    expect(methods['projects.list'].result.parse(list)).toEqual(list)
    expect(channels['projects.changed'].parse({})).toEqual({})
  })

  it('round-trips a revision on the list', () => {
    const revised = { ...list, revision: 1_734_000_000_000 }
    expect(methods['projects.list'].result.parse(revised)).toEqual(revised)
  })

  it('round-trips a change that carries its chats', () => {
    const change = {
      revision: 7,
      sessions: [
        {
          path: 'C:/work',
          remove: ['thread-0'],
          update: [{ ...session, title: 'Fix the build on Windows', pinned: true }],
          insert: [{ index: 0, session: { ...session, id: 'thread-2', running: true } }],
          order: ['thread-2', 'thread-1'],
        },
      ],
    }
    expect(channels['projects.changed'].parse(change)).toEqual(change)
    expect(channels['projects.changed'].parse({ revision: 8 })).toEqual({ revision: 8 })
  })

  it('rejects a malformed change instead of applying it', () => {
    expect(channels['projects.changed'].safeParse({ revision: -1 }).success).toBe(false)
    expect(channels['projects.changed'].safeParse({ revision: 1.5 }).success).toBe(false)
    expect(
      channels['projects.changed'].safeParse({
        revision: 2,
        sessions: [{ path: 'C:/work', insert: [{ index: -1, session }] }],
      }).success,
    ).toBe(false)
    expect(
      channels['projects.changed'].safeParse({
        revision: 2,
        sessions: [{ path: 'C:/work', update: [{ id: 'thread-1' }] }],
      }).success,
    ).toBe(false)
  })

  it('keeps the list rows and the changed rows one schema', () => {
    const row = methods['projects.list'].result.shape.projects.element.shape.sessions.element
    expect(row).toBe(ProjectSessionSchema)
  })
})
