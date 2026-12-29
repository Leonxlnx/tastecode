import { ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import type { DomainEvent, Item } from '@harness/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GROK_CAPABILITIES,
  GROK_SIGN_IN_AGAIN,
  GrokAdapter,
  grokPromptJson,
  grokSignInRefusal,
  grokDiff,
  grokToolLabel,
  grokToolOutput,
  grokTurnArgs,
  parseGrokAccount,
  grokLineage,
  parseGrokModels,
} from './adapter.js'

const ownTemps: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const folder of ownTemps.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/**
 * The adapter's prompt folders, in a temp folder of this test's own. The shared one also
 * holds what other test files make at the same moment (usage-history's harness-grok-usage-*),
 * which a listing of it counted as a prompt folder left behind.
 */
function promptFolders(): () => string[] {
  const own = mkdtempSync(path.join(os.tmpdir(), 'grok-prompt-test-'))
  ownTemps.push(own)
  for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, own)
  return () => readdirSync(own)
}

class FakeChild extends ChildProcess {
  override stdin = new PassThrough()
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  override stdio: [PassThrough, PassThrough, PassThrough, null, null] = [
    this.stdin,
    this.stdout,
    this.stderr,
    null,
    null,
  ]
  wasKilled = false
  constructor(spawns = true) {
    super()
    if (spawns) queueMicrotask(() => this.emit('spawn'))
  }

  override kill(): boolean {
    this.wasKilled = true
    setImmediate(() => {
      this.stdout.end()
      this.stderr.end()
      this.emit('close', null)
    })
    return true
  }
}

/** The models output captured from grok 0.1.219 while signed out. */
const MODELS_OUTPUT = [
  'You are not authenticated.',
  '',
  'Default model: grok-4.5',
  '',
  'Available models:',
  '  * grok-4.5 (default)',
  '',
].join('\n')

describe('Grok adapter', () => {
  it('applies an access change to the next print-mode launch', async () => {
    const args: string[][] = []
    const adapter = new GrokAdapter({
      spawn: (_command, value) => {
        args.push(value)
        return new FakeChild()
      },
    })
    const thread = await adapter.startThread('C:\\repo', { approval: 'full' })
    await adapter.sendTurn(thread.id, 'one')
    adapter.setApproval('ask')
    await adapter.interrupt()
    await adapter.sendTurn(thread.id, 'two')
    expect(args[0]).toContain('bypassPermissions')
    expect(args[1]).not.toContain('--permission-mode')
    expect(() => adapter.setApproval('auto-review')).toThrow('does not support')
    await adapter.dispose()
  })

  it.each(['throw', 'error', 'attachment'] as const)(
    'retains initial session creation and instructions after %s failure',
    async (failure) => {
      const children: FakeChild[] = []
      const args: string[][] = []
      let fail = true
      const adapter = new GrokAdapter({
        spawn: (_command, value) => {
          if (fail && failure === 'throw') throw new Error('launch failed')
          args.push(value)
          const child = new FakeChild(!fail)
          children.push(child)
          return child
        },
      })
      const thread = await adapter.startThread('C:\\repo', { instructions: 'Keep the rules.' })
      if (failure === 'error') {
        await adapter.sendTurn(thread.id, 'first')
        children[0]!.emit('error', new Error('ENOENT'))
      } else {
        await expect(
          adapter.sendTurn(
            thread.id,
            'first',
            failure === 'attachment'
              ? [path.join(os.tmpdir(), `missing-${crypto.randomUUID()}.png`)]
              : [],
          ),
        ).rejects.toThrow()
      }
      fail = false
      await adapter.sendTurn(thread.id, 'retry')
      const retryArgs = args.at(-1)!
      expect(retryArgs).toContain('--session-id')
      expect(retryArgs).not.toContain('--resume')
      expect(readFileSync(retryArgs[retryArgs.indexOf('--prompt-file') + 1]!, 'utf8')).toContain(
        '<system-instructions>\nKeep the rules.\n</system-instructions>\n\nretry',
      )
      await adapter.dispose()
    },
  )

  it('encodes images and files as ACP prompt content blocks', () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-grok-attachment-'))
    try {
      const image = path.join(directory, 'sample.webp')
      const document = path.join(directory, 'notes.txt')
      writeFileSync(image, 'image bytes')
      writeFileSync(document, 'notes')

      expect(JSON.parse(grokPromptJson('Describe these.', [image, document]))).toEqual([
        { type: 'text', text: 'Describe these.' },
        {
          type: 'image',
          data: Buffer.from('image bytes').toString('base64'),
          mimeType: 'image/webp',
          uri: pathToFileURL(image).href,
        },
        {
          type: 'resource_link',
          name: 'notes.txt',
          uri: pathToFileURL(document).href,
        },
      ])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('maps the captured streaming-json wire format onto domain items', async () => {
    const children: FakeChild[] = []
    let args: string[] = []
    const adapter = new GrokAdapter({
      spawn: (_command, value) => {
        args = value
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    const events: DomainEvent[] = []
    const providerSessionIds: string[] = []
    adapter.on('event', (event) => events.push(event))
    adapter.on('providerSessionId', (sessionId) => providerSessionIds.push(sessionId))
    const thread = await adapter.startThread('C:\\repo', {
      model: 'grok-4.5',
      effort: 'high',
      instructions: 'Answer plainly.',
    })
    const completed = new Promise<void>((resolve) => {
      adapter.on('event', (event) => {
        if (event.type === 'turn.completed') resolve()
      })
    })

    await adapter.sendTurn(thread.id, 'Create hello.txt')
    const child = children[0]!
    const promptFile = args[args.indexOf('--prompt-file') + 1]!
    const createdSessionId = args[args.indexOf('--session-id') + 1]!
    expect(readFileSync(promptFile, 'utf8')).toBe(
      '<system-instructions>\nAnswer plainly.\n</system-instructions>\n\nCreate hello.txt',
    )
    expect(createdSessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    )
    expect(providerSessionIds).toEqual([createdSessionId])
    const fixture = readFileSync(new URL('./fixtures/stream.jsonl', import.meta.url), 'utf8')
    child.stdout.end(fixture)
    await completed

    expect(args).toEqual([
      '--prompt-file',
      promptFile,
      '--output-format',
      'streaming-json',
      '--model',
      'grok-4.5',
      '--reasoning-effort',
      'high',
      '--session-id',
      createdSessionId,
    ])

    // Reasoning streams as its own item; the write becomes a file change.
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'item.delta', textDelta: 'The user wants' }),
        expect.objectContaining({
          type: 'item.started',
          item: expect.objectContaining({ type: 'file_change', path: 'C:\\repo\\hello.txt' }),
        }),
        expect.objectContaining({
          type: 'item.completed',
          item: expect.objectContaining({
            type: 'file_change',
            status: 'completed',
            path: 'C:\\repo\\hello.txt',
            text: expect.stringMatching(/hello\.txt[\s\S]*hi/),
          }),
        }),
        expect.objectContaining({
          type: 'item.completed',
          item: expect.objectContaining({ type: 'message', text: 'done' }),
        }),
        expect.objectContaining({
          type: 'usage.updated',
          usage: expect.objectContaining({
            model: 'grok-4.5',
            inputTokens: 22116,
            cachedInputTokens: 5376,
            reasoningTokens: 83,
            inputIncludesCached: false,
            costUsd: 0.0463908,
          }),
        }),
        expect.objectContaining({ type: 'turn.completed', status: 'completed' }),
      ]),
    )
    expect(providerSessionIds).toEqual([createdSessionId, '019fd9b0-1c9b-7dd3-85a2-2b7b628382d3'])

    // The end frame's session id resumes the CLI's own session next turn.
    await adapter.sendTurn(thread.id, 'And now?', [], {
      model: 'grok-4.5',
      effort: 'low',
    })
    expect(args).toContain('--resume')
    expect(args).toContain('019fd9b0-1c9b-7dd3-85a2-2b7b628382d3')
    expect(args).not.toContain('--session-id')
    expect(
      args.slice(args.indexOf('--reasoning-effort'), args.indexOf('--reasoning-effort') + 2),
    ).toEqual(['--reasoning-effort', 'low'])
    adapter.dispose()
  })

  it('resumes a stable TasteCode thread through its separate Grok session id', async () => {
    const child = new FakeChild()
    let args: string[] = []
    const adapter = new GrokAdapter({
      spawn: (_command, value) => {
        args = value
        return child
      },
    })
    const providerSessionIds: string[] = []
    adapter.on('providerSessionId', (sessionId) => providerSessionIds.push(sessionId))

    const thread = await adapter.resumeThread(
      'grok-tastecode-thread',
      'grok-native-session',
      'C:\\repo',
      { instructions: 'Already present in the native session.' },
    )
    const turnId = await adapter.sendTurn(thread.id, 'Continue')

    expect(thread.id).toBe('grok-tastecode-thread')
    expect(turnId).toMatch(/^grok-tastecode-thread-turn-/)
    expect(args.slice(args.indexOf('--resume'))).toEqual(['--resume', 'grok-native-session'])
    expect(args).not.toContain('--session-id')
    expect(args).not.toContain('grok-tastecode-thread')
    expect(providerSessionIds).toEqual(['grok-native-session'])
    const promptFile = args[args.indexOf('--prompt-file') + 1]!
    expect(readFileSync(promptFile, 'utf8')).toBe('Continue')

    const learned = new Promise<void>((resolve) =>
      adapter.once('providerSessionId', () => resolve()),
    )
    child.stdout.end(
      JSON.stringify({
        type: 'end',
        stopReason: 'end_turn',
        sessionId: 'grok-native-session-rotated',
      }),
    )
    await learned
    expect(providerSessionIds).toEqual(['grok-native-session', 'grok-native-session-rotated'])
    adapter.dispose()
  })

  it('resumes the named Grok session after an interrupted first turn', async () => {
    const children: FakeChild[] = []
    const spawned: string[][] = []
    const adapter = new GrokAdapter({
      spawn: (_command, value) => {
        spawned.push(value)
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    const thread = await adapter.startThread('C:\\repo')
    await adapter.sendTurn(thread.id, 'first')
    const createdSessionId = spawned[0]![spawned[0]!.indexOf('--session-id') + 1]!
    await adapter.interrupt()
    await adapter.sendTurn(thread.id, 'follow-up')

    expect(spawned[1]).toContain('--resume')
    expect(spawned[1]).toContain(createdSessionId)
    expect(spawned[1]).not.toContain('--session-id')
    adapter.dispose()
  })

  it('does not reuse synthetic turn ids after an adapter restart', async () => {
    const first = new GrokAdapter({ spawn: () => new FakeChild() })
    const second = new GrokAdapter({ spawn: () => new FakeChild() })
    await first.resumeThread('grok-thread', 'native-session', 'C:\\repo')
    await second.resumeThread('grok-thread', 'native-session', 'C:\\repo')

    const firstTurn = await first.sendTurn('grok-thread', 'one')
    const secondTurn = await second.sendTurn('grok-thread', 'two')

    expect(firstTurn).not.toBe(secondTurn)
    first.dispose()
    second.dispose()
  })

  it('ignores a native session id flushed by a replaced child', async () => {
    const children: FakeChild[] = []
    const adapter = new GrokAdapter({
      spawn: () => {
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    const providerSessionIds: string[] = []
    adapter.on('providerSessionId', (sessionId) => providerSessionIds.push(sessionId))
    const thread = await adapter.resumeThread('grok-thread', 'native-session', 'C:\\repo')

    await adapter.sendTurn(thread.id, 'first')
    await adapter.sendTurn(thread.id, 'replacement')
    children[0]!.stdout.end(
      JSON.stringify({ type: 'end', stopReason: 'end_turn', sessionId: 'stale-session' }),
    )
    const learned = new Promise<void>((resolve) =>
      adapter.once('providerSessionId', () => resolve()),
    )
    children[1]!.stdout.end(
      JSON.stringify({ type: 'end', stopReason: 'end_turn', sessionId: 'current-session' }),
    )

    await learned
    expect(providerSessionIds).toEqual(['native-session', 'current-session'])
    adapter.dispose()
  })

  // The names of these lines are in the installed grok; none was captured in a run.
  it('has one line for each time it compacts the conversation', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({ spawn: () => child })
    const items: Item[] = []
    const thread = await adapter.startThread('C:\\repo')
    const completed = new Promise<void>((resolve) => {
      adapter.on('event', (event) => {
        if (event.type === 'item.started' || event.type === 'item.completed') items.push(event.item)
        if (event.type === 'turn.completed') resolve()
      })
    })
    await adapter.sendTurn(thread.id, 'Go on')
    const frames = [
      { type: 'text', data: 'On it.' },
      { type: 'auto_compact_started', percentage: 86 },
      { type: 'auto_compact_started', percentage: 86 },
      { type: 'auto_compact_completed', tokens_before: 220_000, tokens_after: 20_000 },
      { type: 'text', data: 'More.' },
      { type: 'auto_compact_started' },
      { type: 'auto_compact_failed', error: 'Too long\nmore' },
      { type: 'auto_compact_started' },
      { type: 'auto_compact_cancelled', reason: 'user_cancelled' },
      // One Grok says nothing of before it is over, and one the turn ends in.
      { type: 'auto_compact_completed' },
      { type: 'auto_compact_started' },
      { type: 'text', data: 'Done.' },
      { type: 'end', stopReason: 'end_turn', sessionId: 'session-1' },
    ]
    child.stdout.end(frames.map((frame) => JSON.stringify(frame)).join('\n'))
    await completed
    // What a client that keeps the newest state of each item shows.
    const shown = [...new Map(items.map((item) => [item.id, item])).values()]
    expect(shown.filter((item) => item.status !== 'failed').map((item) => item.text)).toEqual([
      'On it.',
      'Compacted the conversation',
      'More.',
      'The conversation could not be compacted: Too long',
      'Compacted the conversation',
      'Done.',
    ])
    expect(shown.filter((item) => item.status === 'started')).toEqual([])
    await adapter.dispose()
  })

  it('no longer waits for a compaction once it goes on, and does not say that it worked', async () => {
    for (const on of [
      { type: 'text', data: 'On with it.' },
      { type: 'thought', data: 'On with it.' },
      { type: 'tool_call', toolCallId: 'call-1', toolName: 'read_file', title: 'read_file' },
    ]) {
      const child = new FakeChild()
      const adapter = new GrokAdapter({ spawn: () => child })
      const items: Item[] = []
      adapter.on('event', (event) => {
        if (event.type === 'item.started' || event.type === 'item.completed') items.push(event.item)
      })
      const thread = await adapter.startThread('C:\\repo')
      await adapter.sendTurn(thread.id, 'Go on')
      const say = async (frame: object) => {
        child.stdout.write(`${JSON.stringify(frame)}\n`)
        await new Promise((resolve) => setImmediate(resolve))
      }
      await say({ type: 'auto_compact_started' })
      await say({ type: 'text', data: '' })
      expect(items.map((item) => item.status)).toEqual(['started'])
      await say(on)
      expect(items[1]).toMatchObject({ id: items[0]!.id, type: 'notice', status: 'failed' })
      // Grok says it later after all: of the same line.
      await say({ type: 'auto_compact_completed' })
      expect(items.at(-1)).toMatchObject({
        id: items[0]!.id,
        status: 'completed',
        text: 'Compacted the conversation',
      })
      await adapter.dispose()
    }
  })

  it('keeps sequential tool and authored-text lifecycles distinct', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({
      spawn: () => child,
    })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo')
    await adapter.sendTurn(thread.id, 'Create two files')
    const completed = new Promise<void>((resolve) => {
      adapter.on('event', (event) => {
        if (event.type === 'turn.completed') resolve()
      })
    })

    // Composed ordering probe using the captured 0.1.219 text, write, diff-update,
    // and end frame shapes. Grok is also known to reuse toolCallId sequentially.
    const frames = [
      { type: 'text', data: 'First, I will create one. ' },
      {
        type: 'tool_call',
        toolCallId: 'tool-1',
        toolName: 'write',
        title: 'write',
        rawInput: { file_path: 'C:\\repo\\one.txt' },
      },
      {
        type: 'tool_call_update',
        toolCallId: 'tool-1',
        status: 'completed',
        content: [{ type: 'diff', path: 'C:\\repo\\one.txt', oldText: '', newText: 'one' }],
        rawOutput: { type: 'SearchReplace' },
      },
      { type: 'text', data: 'Next, I will create two. ' },
      {
        type: 'tool_call',
        toolCallId: 'tool-1',
        toolName: 'write',
        title: 'write',
        rawInput: { file_path: 'C:\\repo\\two.txt' },
      },
      {
        type: 'tool_call_update',
        toolCallId: 'tool-1',
        status: 'completed',
        content: [{ type: 'diff', path: 'C:\\repo\\two.txt', oldText: '', newText: 'two' }],
        rawOutput: { type: 'SearchReplace' },
      },
      { type: 'text', data: 'Both files are ready.' },
      { type: 'end', stopReason: 'end_turn', sessionId: 'session-1' },
    ]
    child.stdout.end(frames.map((frame) => JSON.stringify(frame)).join('\n'))
    await completed

    const items = events
      .filter(
        (event): event is Extract<DomainEvent, { type: 'item.completed' }> =>
          event.type === 'item.completed',
      )
      .map((event) => event.item)
      .filter((item) => item.type === 'message' || item.type === 'file_change')
    expect(items.map(({ id }) => id)).toHaveLength(new Set(items.map(({ id }) => id)).size)
    expect(items).toMatchObject([
      { type: 'message', phase: 'commentary', text: 'First, I will create one.' },
      { type: 'file_change', text: expect.stringContaining('one') },
      { type: 'message', phase: 'commentary', text: 'Next, I will create two.' },
      { type: 'file_change', text: expect.stringContaining('two') },
      { type: 'message', phase: 'final_answer', text: 'Both files are ready.' },
    ])
  })

  it('keeps long unicode and multiline prompts off Windows argv', async () => {
    const child = new FakeChild()
    let args: string[] = []
    const adapter = new GrokAdapter({
      spawn: (_command, value) => {
        args = value
        return child
      },
    })
    const text = `Grüße 🧪\n${'x'.repeat(40_000)}`
    const thread = await adapter.startThread('C:\\repo')

    await adapter.sendTurn(thread.id, text)

    const promptFile = args[args.indexOf('--prompt-file') + 1]!
    expect(args).not.toContain(text)
    expect(args.every((arg) => !/[\r\n]/.test(arg))).toBe(true)
    expect(readFileSync(promptFile, 'utf8')).toBe(text)

    child.emit('close', 0)
    expect(existsSync(promptFile)).toBe(false)
  })

  it.each(['close', 'error'] as const)('fails once on process %s', async (signal) => {
    const child = new FakeChild()
    let promptFile = ''
    const adapter = new GrokAdapter({
      spawn: (_command, args) => {
        promptFile = args[args.indexOf('--prompt-file') + 1]!
        return child
      },
    })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo')
    const turnId = await adapter.sendTurn(thread.id, 'go')
    expect(existsSync(promptFile)).toBe(true)

    child.stdout.end(
      [
        { type: 'thought', data: 'partial thought' },
        { type: 'tool_call', toolCallId: 'open-tool', toolName: 'read', title: 'read' },
      ]
        .map((frame) => JSON.stringify(frame))
        .join('\n') + '\n',
    )
    if (signal === 'close') child.emit('close', 1)
    else child.emit('error', new Error('spawn failed'))
    child.emit('error', new Error('late failure'))
    child.emit('close', 1)
    await new Promise((resolve) => setImmediate(resolve))

    const completed = events.filter((event) => event.type === 'item.completed')
    expect(completed).toHaveLength(2)
    expect(completed.find((event) => event.item.type === 'reasoning')?.item.status).toBe(
      'completed',
    )
    expect(completed.find((event) => event.item.type === 'tool_call')?.item.status).toBe('failed')
    expect(events.slice(-3)).toEqual([
      {
        type: 'thread.error',
        threadId: thread.id,
        message:
          signal === 'close'
            ? 'grok exited with code 1 before reporting a result'
            : 'Error: spawn failed',
      },
      completed[1],
      { type: 'turn.completed', turnId, status: 'failed' },
    ])
    expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(1)
    expect(existsSync(promptFile)).toBe(false)
    await adapter.interrupt()
    expect(child.wasKilled).toBe(false)
  })

  it('reports the reason from an error frame when grok exits without a result', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo', { model: 'no-such-model' })
    const turnId = await adapter.sendTurn(thread.id, 'go')

    // Captured from grok 1.0.40 with a model it no longer lists: one error
    // frame on stdout, no end frame, exit code 1.
    child.stdout.end(
      `${JSON.stringify({
        type: 'error',
        message:
          "Couldn't set model 'no-such-model': Invalid params: \"unknown model id\". Run 'grok models' to see available models.",
      })}\n`,
    )
    await new Promise((resolve) => setImmediate(resolve))
    child.emit('close', 1)
    await new Promise((resolve) => setImmediate(resolve))

    expect(events.filter((event) => event.type === 'thread.error')).toEqual([
      {
        type: 'thread.error',
        threadId: thread.id,
        message:
          "Couldn't set model 'no-such-model': Invalid params: \"unknown model id\". Run 'grok models' to see available models.",
      },
    ])
    expect(events.at(-1)).toEqual({ type: 'turn.completed', turnId, status: 'failed' })
  })

  /** Grok's ACP error for a refused sign-in, printed as message then data (grok 1.0.98, #2682). */
  const refusalFrame = (service: string, grok: string) =>
    `Internal error: ${JSON.stringify(
      {
        message: [
          service,
          '  Model:     kilo-auto/free\n  Auth:      Oidc\n  Version:   1.0.98\n  Available: grok-4.7, grok-4.6, kilo-auto/free',
          grok,
        ].join('\n\n'),
        http_status: 401,
      },
      null,
      2,
    )}`
  const KILO_REFUSAL =
    'Unauthorized (401) from https://api.kilo.ai/api/gateway/chat/completions: Your authentication token is invalid. Please sign in again.'
  const GROK_RECOVERS =
    'Authentication is temporarily unavailable (often a network blip right after wake). Your session is still signed in and will recover automatically — retry in a few seconds; no need to run /login.'

  it('reports a refused sign-in by the service that refused it, not as an internal error', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    const logs: string[] = []
    adapter.on('event', (event) => events.push(event))
    adapter.on('log', (line) => logs.push(line))
    const thread = await adapter.startThread('C:\\repo', { model: 'kilo-auto/free' })
    const turnId = await adapter.sendTurn(thread.id, 'go')

    // #2682: a gateway the user added to Grok refused its own token; Grok expects to recover.
    const refusal = refusalFrame(KILO_REFUSAL, GROK_RECOVERS)
    child.stdout.end(`${JSON.stringify({ type: 'error', message: refusal })}\n`)
    await new Promise((resolve) => setImmediate(resolve))
    child.emit('close', 1)
    await new Promise((resolve) => setImmediate(resolve))

    expect(events.filter((event) => event.type === 'thread.error')).toEqual([
      { type: 'thread.error', threadId: thread.id, message: `${KILO_REFUSAL} ${GROK_RECOVERS}` },
    ])
    const shown = events.find((event) => event.type === 'thread.error')
    expect(shown).toMatchObject({ message: expect.stringContaining('api.kilo.ai') })
    expect(shown).not.toMatchObject({ message: expect.stringContaining('grok login') })
    expect(events.at(-1)).toEqual({ type: 'turn.completed', turnId, status: 'failed' })
    // Grok's whole text, model list included, stays in the log for a report.
    expect(logs).toContain(`Grok error: ${refusal}`)
  })

  it('sends the user to sign in to Grok again only when that is what fixes it', () => {
    const XAI_REFUSAL =
      'Unauthorized (401) from https://api.x.ai/v1/chat/completions: The sign-in has expired.'
    const expired = 'Your session has expired. Run `grok login` to sign in again.'
    expect(grokSignInRefusal(refusalFrame(XAI_REFUSAL, expired))).toBe(
      `${XAI_REFUSAL} ${expired} ${GROK_SIGN_IN_AGAIN}`,
    )
    // xAI itself refused, but Grok says the session recovers by itself.
    expect(grokSignInRefusal(refusalFrame(XAI_REFUSAL, GROK_RECOVERS))).toBe(
      `${XAI_REFUSAL} ${GROK_RECOVERS}`,
    )
    // Any other error frame stays Grok's own text.
    expect(grokSignInRefusal('Internal error: { "message": "boom", "http_status": 500 }')).toBe(
      undefined,
    )
    expect(grokSignInRefusal('Unauthorized: "http_status": 401 without data')).toBe(undefined)
  })

  it.each(['close', 'error'] as const)('handles stopped turns on %s', async (signal) => {
    const children: FakeChild[] = []
    const adapter = new GrokAdapter({
      spawn: () => {
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo')
    const interruptedTurnId = await adapter.sendTurn(thread.id, 'stop me')

    children[0]!.stdout.write(`${JSON.stringify({ type: 'thought', data: 'working' })}\n`)
    await new Promise((resolve) => setImmediate(resolve))
    await adapter.interrupt()
    await adapter.sendTurn(thread.id, 'replace me')
    if (signal === 'error') children[0]!.emit('error', new Error('killed'))
    await new Promise((resolve) => setImmediate(resolve))

    expect(children[0]?.wasKilled).toBe(true)
    expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
      { type: 'turn.completed', turnId: interruptedTurnId, status: 'interrupted' },
    ])
    expect(
      events.find(
        (event) => event.type === 'item.completed' && event.item.turnId === interruptedTurnId,
      ),
    ).toMatchObject({ item: { status: 'failed' } })

    children[1]!.stdout.write(`${JSON.stringify({ type: 'thought', data: 'replacing' })}\n`)
    await new Promise((resolve) => setImmediate(resolve))
    await adapter.sendTurn(thread.id, 'replacement')
    if (signal === 'error') children[1]!.emit('error', new Error('killed'))
    await new Promise((resolve) => setImmediate(resolve))

    expect(children[1]?.wasKilled).toBe(true)
    expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(1)
    expect(
      events.find(
        (event) => event.type === 'item.completed' && event.item.turnId !== interruptedTurnId,
      ),
    ).toMatchObject({ item: { status: 'failed' } })

    children[2]!.stdout.write(`${JSON.stringify({ type: 'thought', data: 'disposing' })}\n`)
    await new Promise((resolve) => setImmediate(resolve))
    adapter.dispose()
    if (signal === 'error') children[2]!.emit('error', new Error('killed'))
    await new Promise((resolve) => setImmediate(resolve))

    expect(children[2]?.wasKilled).toBe(true)
    expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(1)
    expect(events.some((event) => event.type === 'thread.error')).toBe(false)
  })

  it('reports a Stop as stopped when Grok answers it with a cancelled end frame', async () => {
    // On macOS and Linux the stop sends SIGTERM first; Grok can still write its
    // end frame then, with the stop reason seen in stream-subagent-cancelled.jsonl.
    class EndsOnStop extends FakeChild {
      override kill(): boolean {
        this.stdout.write(
          `${JSON.stringify({ type: 'end', stopReason: 'cancelled', sessionId: 'session-1' })}\n`,
        )
        return super.kill()
      }
    }
    const child = new EndsOnStop()
    const adapter = new GrokAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo')
    const turnId = await adapter.sendTurn(thread.id, 'stop me')
    child.stdout.write(`${JSON.stringify({ type: 'thought', data: 'working' })}\n`)
    await new Promise((resolve) => setImmediate(resolve))

    await adapter.interrupt()
    await new Promise((resolve) => setImmediate(resolve))

    expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
      { type: 'turn.completed', turnId, status: 'interrupted' },
    ])
    expect(events.some((event) => event.type === 'thread.error')).toBe(false)

    // Disposed instead: the turn settles without a word, as it does without an end frame.
    const disposedChild = new EndsOnStop()
    const disposed = new GrokAdapter({ spawn: () => disposedChild })
    const disposedEvents: DomainEvent[] = []
    disposed.on('event', (event) => disposedEvents.push(event))
    const disposedThread = await disposed.startThread('C:\\repo')
    await disposed.sendTurn(disposedThread.id, 'close me')
    await new Promise((resolve) => setImmediate(resolve))
    // dispose() removes the listeners, so watch the stop on the child itself.
    const endsSeen = new Promise<void>((resolve) => disposedChild.once('close', () => resolve()))
    await disposed.dispose()
    await endsSeen
    expect(disposedEvents.some((event) => event.type === 'turn.completed')).toBe(false)
    expect(disposedEvents.some((event) => event.type === 'thread.error')).toBe(false)
    await adapter.dispose()
  })

  it('does not launch a turn when the session is disposed while the previous child stops', async () => {
    const listPromptFolders = promptFolders()
    const children: FakeChild[] = []
    const promptFiles: string[] = []
    const adapter = new GrokAdapter({
      spawn: (_command, args) => {
        promptFiles.push(args[args.indexOf('--prompt-file') + 1]!)
        const child = new FakeChild()
        children.push(child)
        return child
      },
    })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo')
    const firstTurnId = await adapter.sendTurn(thread.id, 'first')
    children[0]!.stdout.write(`${JSON.stringify({ type: 'end', stopReason: 'end_turn' })}\n`)
    await new Promise((resolve) => setImmediate(resolve))

    // The first child is still alive after its end frame, so the follow-up
    // waits for it to stop. Closing the chat lands inside that wait.
    const promptDirectories = () =>
      new Set(listPromptFolders().filter((name) => name.startsWith('harness-grok-')))
    const before = promptDirectories()
    const followUp = adapter.sendTurn(thread.id, 'queued follow-up')
    const followUpDirectories = [...promptDirectories()].filter((name) => !before.has(name))
    const disposed = adapter.dispose()
    await expect(followUp).rejects.toThrow('Grok session is closed')
    await disposed
    await new Promise((resolve) => setImmediate(resolve))

    expect(children).toHaveLength(1)
    expect(children[0]!.wasKilled).toBe(true)
    expect(
      events.filter((event) => event.type === 'turn.started').map((event) => event.turn.id),
    ).toEqual([firstTurnId])
    expect(promptFiles.every((file) => !existsSync(file))).toBe(true)
    expect(followUpDirectories).not.toHaveLength(0)
    expect(followUpDirectories.filter((name) => existsSync(path.join(os.tmpdir(), name)))).toEqual(
      [],
    )
    await expect(adapter.sendTurn(thread.id, 'after close')).rejects.toThrow(
      'Grok session is closed',
    )
    expect(children).toHaveLength(1)
  })

  it('removes the new prompt folder when the previous turn does not stop', async () => {
    class Unstoppable extends FakeChild {
      override kill(): boolean {
        throw new Error('Access is denied.')
      }
    }
    const listPromptFolders = promptFolders()
    const adapter = new GrokAdapter({ spawn: () => new Unstoppable() })
    const thread = await adapter.startThread('C:\\repo')
    await adapter.sendTurn(thread.id, 'first')
    const promptDirectories = () =>
      listPromptFolders().filter((name) => name.startsWith('harness-grok-'))
    const before = new Set(promptDirectories())
    // The running first turn's folder: the listing sees where the adapter writes.
    expect(before.size).toBe(1)

    await expect(adapter.sendTurn(thread.id, 'second')).rejects.toThrow('Access is denied.')

    // It holds the user's prompt and the session instructions.
    expect(promptDirectories().filter((name) => !before.has(name))).toEqual([])
  })

  it('records how long a thought ran on the completed reasoning item', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({
      spawn: () => child,
    })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo')
    const turnId = await adapter.sendTurn(thread.id, 'think')

    child.stdout.write(`${JSON.stringify({ type: 'thought', data: 'first' })}\n`)
    await new Promise((resolve) => setImmediate(resolve))
    const started = events.find(
      (event) => event.type === 'item.started' && event.item.type === 'reasoning',
    )
    child.stdout.end(
      [
        { type: 'thought', data: ' second' },
        { type: 'text', data: 'Done.' },
        { type: 'end', stopReason: 'end_turn' },
      ]
        .map((frame) => JSON.stringify(frame))
        .join('\n') + '\n',
    )
    child.emit('close', 0)
    await new Promise((resolve) => setImmediate(resolve))

    const completed = events.find(
      (event) => event.type === 'item.completed' && event.item.type === 'reasoning',
    )
    expect(started).toMatchObject({
      item: { id: expect.any(String), createdAt: expect.any(Number) },
    })
    expect(completed).toMatchObject({
      item: {
        turnId,
        type: 'reasoning',
        status: 'completed',
        text: 'first second',
        createdAt: started && 'item' in started ? started.item.createdAt : undefined,
        durationMs: expect.any(Number),
      },
    })
    expect(
      completed && 'item' in completed ? completed.item.durationMs : undefined,
    ).toBeGreaterThanOrEqual(0)
  })

  it('closes a thought burst when a tool or answer starts so later thinking is its own row', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo')
    await adapter.sendTurn(thread.id, 'two thoughts')

    child.stdout.end(
      [
        { type: 'thought', data: 'first look' },
        {
          type: 'tool_call',
          toolCallId: 'read-1',
          toolName: 'read_file',
          title: 'read_file',
          rawInput: { file_path: 'C:\\repo\\one.txt' },
        },
        {
          type: 'tool_call_update',
          toolCallId: 'read-1',
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: 'file contents' } }],
        },
        { type: 'thought', data: 'after the file' },
        { type: 'text', data: 'Done.' },
        { type: 'end', stopReason: 'end_turn' },
      ]
        .map((frame) => JSON.stringify(frame))
        .join('\n') + '\n',
    )
    child.emit('close', 0)
    await new Promise((resolve) => setImmediate(resolve))

    const reasoning = events
      .filter(
        (event): event is Extract<DomainEvent, { type: 'item.completed' }> =>
          event.type === 'item.completed' && event.item.type === 'reasoning',
      )
      .map((event) => event.item)
    expect(reasoning).toMatchObject([
      { text: 'first look', durationMs: expect.any(Number) },
      { text: 'after the file', durationMs: expect.any(Number) },
    ])
    expect(reasoning[0]?.id).not.toBe(reasoning[1]?.id)
    adapter.dispose()
  })

  it('drains a final end frame before classifying process close', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({
      spawn: () => child,
    })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo')
    const turnId = await adapter.sendTurn(thread.id, 'finish normally')

    child.emit('exit', 0)
    const drained = new Promise<void>((resolve) => child.stdout.once('end', resolve))
    child.stdout.end(
      [
        { type: 'tool_call', toolCallId: 'open-tool', toolName: 'read', title: 'read' },
        { type: 'end', stopReason: 'end_turn' },
      ]
        .map((frame) => JSON.stringify(frame))
        .join('\n'),
    )
    await drained
    child.emit('close', 0)
    await new Promise((resolve) => setImmediate(resolve))

    expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
      { type: 'turn.completed', turnId, status: 'completed' },
    ])
    expect(events.find((event) => event.type === 'item.completed')).toMatchObject({
      item: { turnId, status: 'completed' },
    })
  })

  it('completes the turn when an event listener throws on the end frame', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({
      spawn: () => child,
    })
    const events: DomainEvent[] = []
    const logs: string[] = []
    adapter.on('event', (event) => {
      events.push(event)
      if (event.type === 'usage.updated') throw new Error('listener failed')
    })
    adapter.on('log', (line: string) => logs.push(line))
    const thread = await adapter.startThread('C:\\repo')
    const turnId = await adapter.sendTurn(thread.id, 'finish normally')

    const drained = new Promise<void>((resolve) => child.stdout.once('end', resolve))
    child.stdout.end(
      JSON.stringify({
        type: 'end',
        stopReason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      }),
    )
    await drained

    expect(events.filter((event) => event.type === 'turn.completed')).toEqual([
      { type: 'turn.completed', turnId, status: 'completed' },
    ])
    expect(logs.some((line) => line.includes('unparsable'))).toBe(false)
    expect(logs.some((line) => line.includes('listener failed'))).toBe(true)
    expect(child.wasKilled).toBe(false)
    child.emit('close', 0)
  })

  it('parses the captured models listing and its auth line', () => {
    expect(parseGrokModels(MODELS_OUTPUT)).toEqual([
      {
        id: 'grok-4.5',
        displayName: 'Grok 4.5',
        isDefault: true,
        reasoningEfforts: ['low', 'medium', 'high'],
        defaultReasoningEffort: 'high',
        serviceTiers: [],
        family: 'grok',
        generation: '4.5',
      },
    ])
    expect(parseGrokAccount(MODELS_OUTPUT)).toEqual({ signedIn: false })
    expect(parseGrokAccount('Default model: grok-4.5\nAvailable models:\n  * grok-4.5')).toEqual({
      signedIn: true,
    })
  })

  it('keeps secondary models from the Grok 1.0 listing', () => {
    expect(
      parseGrokModels(
        'Default model: grok-4.6\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5',
      ),
    ).toEqual([
      {
        id: 'grok-4.6',
        displayName: 'Grok 4.6',
        isDefault: true,
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
        defaultReasoningEffort: 'high',
        serviceTiers: [],
        family: 'grok',
        generation: '4.6',
      },
      {
        id: 'grok-4.5',
        displayName: 'Grok 4.5',
        isDefault: false,
        reasoningEfforts: ['low', 'medium', 'high'],
        defaultReasoningEffort: 'high',
        serviceTiers: [],
        family: 'grok',
        generation: '4.5',
      },
    ])
  })

  it('uses the live Grok 4.7 roster and its model-specific reasoning levels', () => {
    const models = parseGrokModels(
      'Available models:\n  * grok-4.7 (default)\n  - grok-4.7-build-fast\n  - grok-4.6\n  - grok-4.5',
    )
    expect(models.map((model) => model.id)).toEqual([
      'grok-4.7',
      'grok-4.7-build-fast',
      'grok-4.6',
      'grok-4.5',
    ])
    expect(models[0]).toMatchObject({
      isDefault: true,
      reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      defaultReasoningEffort: 'high',
    })
    expect(models[1]?.reasoningEfforts).toEqual([])
    expect(models.map((model) => [model.family, model.generation])).toEqual([
      ['grok', '4.7'],
      ['grok-build-fast', '4.7'],
      ['grok', '4.6'],
      ['grok', '4.5'],
    ])
    expect(grokLineage('grok-code-fast-1')).toEqual({ family: 'grok-code-fast', generation: '1' })
    expect(grokLineage('grok-20251001')).toEqual({})
    expect(grokLineage('grok')).toEqual({})
  })

  it('stops parsing after the available-model rows', () => {
    const models = parseGrokModels(
      'Available models:\n  * grok-4.6 (default)\n  - grok-4.5\n\n  - install',
    )
    expect(models.map((model) => model.id)).toEqual(['grok-4.6', 'grok-4.5'])
  })

  it('does not guess reasoning levels for models without model-specific metadata', () => {
    const models = parseGrokModels('Available models:\n  * grok-future (default)')
    expect(models).toEqual([
      {
        id: 'grok-future',
        displayName: 'Grok Future',
        isDefault: true,
        reasoningEfforts: [],
        serviceTiers: [],
      },
    ])
  })

  it('maps approval modes onto the documented permission modes', () => {
    expect(grokTurnArgs('x', { approval: 'auto' }, undefined)).toContain('acceptEdits')
    expect(grokTurnArgs('x', { approval: 'full' }, undefined)).toContain('bypassPermissions')
    expect(grokTurnArgs('x', { approval: 'ask' }, undefined).join(' ')).not.toContain(
      '--permission-mode',
    )
    expect(grokTurnArgs('x', {}, { id: 'sess-1', mode: 'create' })).toEqual(
      expect.arrayContaining(['--session-id', 'sess-1']),
    )
    expect(grokTurnArgs('x', {}, { id: 'sess-1', mode: 'resume' })).toEqual(
      expect.arrayContaining(['--resume', 'sess-1']),
    )
    expect(grokTurnArgs('x', {}, { id: 'sess-1', mode: 'create' })).not.toContain('--resume')
    expect(grokTurnArgs('x', {}, { id: 'sess-1', mode: 'resume' })).not.toContain('--session-id')
  })

  it('runs ephemeral background writing on grok-4.6 at low with a single turn', async () => {
    const child = new FakeChild()
    let args: string[] = []
    const adapter = new GrokAdapter({
      spawn: (_command, value) => {
        args = value
        return child
      },
    })
    const thread = await adapter.startThread('C:\\repo', { ephemeral: true })
    await adapter.sendTurn(thread.id, 'Title this session')
    expect(args).toEqual([
      '--prompt-file',
      expect.any(String),
      '--output-format',
      'streaming-json',
      '--model',
      'grok-4.6',
      '--reasoning-effort',
      'low',
      '--max-turns',
      '1',
      '--session-id',
      expect.any(String),
    ])
    adapter.dispose()
  })

  it('formats Grok tool rows as a headline and readable output', () => {
    expect(
      grokToolLabel('read_file', 'read_file', { file_path: '/repo/apps/web/src/ui/Thread.tsx' }),
    ).toBe('Read /repo/apps/web/src/ui/Thread.tsx')
    expect(grokToolLabel('grep', 'grep', { pattern: 'thoughtLabel' })).toBe('Searched thoughtLabel')
    expect(
      grokToolOutput({
        content: [
          {
            type: 'content',
            content: { type: 'text', text: 'found 29 matches' },
          },
        ],
        rawOutput: { type: 'GrepSearch', stdout: [60, 119, 140] },
      }),
    ).toBe('found 29 matches')
    expect(
      grokToolOutput({
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: '130→ return `${event.message?.id ?? event.uuid ?? fallback}-${id}`',
            },
          },
        ],
      }),
    ).toBe('130→ return `${event.message?.id ?? event.uuid ?? fallback}-${id}`')
  })

  it('maps a grep tool call onto a searchable headline instead of JSON', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo')
    await adapter.sendTurn(thread.id, 'search')

    child.stdout.end(
      [
        {
          type: 'tool_call',
          toolCallId: 'call-grep',
          toolName: 'grep',
          title: 'grep',
          rawInput: { pattern: 'thoughtLabel', path: 'apps/web/src/ui/Thread.tsx' },
        },
        {
          type: 'tool_call_update',
          toolCallId: 'call-grep',
          status: 'completed',
          content: [{ type: 'content', content: { type: 'text', text: 'found 12 matches' } }],
          rawOutput: { type: 'GrepSearch', stdout: [60, 119] },
        },
        { type: 'end', stopReason: 'end_turn' },
      ]
        .map((frame) => JSON.stringify(frame))
        .join('\n') + '\n',
    )
    child.emit('close', 0)
    await new Promise((resolve) => setImmediate(resolve))

    // Headline, then the input as one JSON line, then the output: the same
    // text convention every provider's tool calls use.
    const arguments_ = '{"path":"apps/web/src/ui/Thread.tsx","pattern":"thoughtLabel"}'
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'item.started',
          item: expect.objectContaining({
            type: 'tool_call',
            text: `Searched thoughtLabel\n${arguments_}`,
          }),
        }),
        expect.objectContaining({
          type: 'item.completed',
          item: expect.objectContaining({
            type: 'tool_call',
            text: `Searched thoughtLabel\n${arguments_}\nfound 12 matches`,
          }),
        }),
      ]),
    )
    adapter.dispose()
  })

  it('counts edited lines that look like diff headers', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({ spawn: () => child })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo')
    await adapter.sendTurn(thread.id, 'Update the schema')
    const completed = new Promise<void>((resolve) => {
      adapter.on('event', (event) => {
        if (event.type === 'turn.completed') resolve()
      })
    })

    const frames = [
      {
        type: 'tool_call',
        toolCallId: 'tool-1',
        toolName: 'search_replace',
        title: 'search_replace',
        rawInput: { file_path: 'C:\\repo\\schema.sql' },
      },
      {
        type: 'tool_call_update',
        toolCallId: 'tool-1',
        status: 'completed',
        content: [
          {
            type: 'diff',
            path: 'C:\\repo\\schema.sql',
            oldText: '-- old note\nSELECT 1;\n',
            newText: '++ counter\nSELECT 2;\n',
          },
        ],
      },
      { type: 'end', stopReason: 'end_turn', sessionId: 'session-1' },
    ]
    child.stdout.end(frames.map((frame) => JSON.stringify(frame)).join('\n'))
    await completed

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'item.completed',
        item: expect.objectContaining({ type: 'file_change', linesAdded: 2, linesRemoved: 2 }),
      }),
    )
    adapter.dispose()
  })

  it('renders an edit as a unified diff with line counts', () => {
    expect(
      grokDiff([
        { type: 'diff', path: 'C:\\repo\\one.txt', oldText: 'a\nb\n', newText: 'a\nc\n' },
        { type: 'content', content: { type: 'text', text: 'ignored' } },
      ]),
    ).toEqual({
      text: [
        'diff --git a/C:\\repo\\one.txt b/C:\\repo\\one.txt',
        '--- a/C:\\repo\\one.txt',
        '+++ b/C:\\repo\\one.txt',
        '@@ -1,2 +1,2 @@',
        '-a',
        '-b',
        '+a',
        '+c',
      ].join('\n'),
      linesAdded: 2,
      linesRemoved: 2,
    })
    expect(
      grokDiff([{ type: 'diff', path: 'new.txt', oldText: '', newText: 'x' }])?.text,
    ).toContain('--- /dev/null')
    expect(grokDiff([{ type: 'content', content: 'nothing' }])).toBeUndefined()
  })

  it('declares the one-shot print-mode capability set', () => {
    expect(GROK_CAPABILITIES).toMatchObject({ steer: false, interrupt: true, reasoningItems: true })
    // Grok asks over ACP; a print session answers for itself that it cannot.
    expect(GROK_CAPABILITIES).toMatchObject({ approvals: true })
    expect(new GrokAdapter().capabilities).toMatchObject({ approvals: false, askFirst: false })
  })
})

describe('bounded model discovery capture', () => {
  it.each(['stdout', 'stderr'] as const)(
    'rejects a %s flood before parsing output',
    async (stream) => {
      const child = new FakeChild()
      let killed = 0
      child.kill = () => {
        killed++
        return true
      }
      const adapter = new GrokAdapter({ spawn: () => child })
      const discovery = adapter.listModels()
      const rejected = expect(discovery).rejects.toThrow('CLI output exceeded the size limit')
      child[stream].write('harmless-fixture'.repeat(100_000))
      await rejected
      child[stream].write('late output')
      child.emit('close', 0)
      expect(killed).toBe(1)
    },
  )
})

describe('a signed-out model listing (QA bug 40)', () => {
  const listed = (output: string, read?: { refresh?: boolean }) => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({ spawn: () => child })
    const discovery = adapter.listModels(read)
    setImmediate(() => {
      child.stdout.end(output)
      child.stderr.end()
      child.emit('close', 0)
    })
    return discovery
  }
  const SIGNED_IN = ['Available models:', '  * grok-4.7 (default)', '  - grok-4.6', ''].join('\n')

  it('fails a refresh instead of replacing the kept list with the signed-out one', async () => {
    await expect(listed(MODELS_OUTPUT, { refresh: true })).rejects.toThrow('not signed in')
    await expect(listed(SIGNED_IN, { refresh: true })).resolves.toMatchObject([
      { id: 'grok-4.7' },
      { id: 'grok-4.6' },
    ])
  })

  it('still answers with it when nothing was listed before', async () => {
    await expect(listed(MODELS_OUTPUT)).resolves.toMatchObject([{ id: 'grok-4.5' }])
    await expect(listed(MODELS_OUTPUT, { refresh: false })).resolves.toHaveLength(1)
  })
})

describe('a further Grok account', () => {
  it("runs the CLI in the account's GROK_HOME, and the default account without one", async () => {
    const homes: Array<string | undefined> = []
    const spawnAs = (accountHome?: string) =>
      new GrokAdapter({
        ...(accountHome === undefined ? {} : { accountHome }),
        spawn: (_command, _args, options) => {
          homes.push((options as { env?: NodeJS.ProcessEnv } | undefined)?.env?.['GROK_HOME'])
          const child = new FakeChild()
          queueMicrotask(() => {
            child.stdout.end('Default model: grok-4\n')
            child.emit('close', 0)
          })
          return child
        },
      })

    await spawnAs(path.join(os.tmpdir(), 'grok-work')).listModels()
    await spawnAs().listModels()

    expect(homes).toEqual([path.join(os.tmpdir(), 'grok-work'), undefined])
  })
})

describe('Grok delta frames', () => {
  // A `text` or `thought` that holds only its `data` is decoded ahead of the
  // schema. This pins every other delta, and every malformed one, to the
  // verdict the schema gives it.
  it('gives a delta the same result whatever else its frame holds', async () => {
    const child = new FakeChild()
    const adapter = new GrokAdapter({ spawn: () => child })
    const deltas: string[] = []
    const logs: string[] = []
    const completed = new Promise<void>((resolve) => {
      adapter.on('event', (event) => {
        if (event.type === 'item.delta') deltas.push(event.textDelta)
        if (event.type === 'turn.completed') resolve()
      })
    })
    adapter.on('log', (line) => logs.push(line))
    const thread = await adapter.startThread('C:\\repo')
    await adapter.sendTurn(thread.id, 'go')

    const accepted = [
      { type: 'thought', data: 'plain thought' },
      { type: 'thought', data: ' with a session', sessionId: 'session-1' },
      { type: 'text', data: 'plain' },
      { type: 'text', data: ' with an unknown field', index: 3 },
      { type: 'text', data: ' with a null status', status: null },
    ]
    const silent = [{ type: 'text', data: '' }, { type: 'text' }, { data: 'no type' }]
    const refused = [
      { type: 'thought', data: ' with a bad session', sessionId: 5 },
      { type: 'text', data: ' with a bad status', status: 5 },
      { type: 'text', data: 5 },
      { type: 'text', data: null },
      { type: 5, data: ' typed wrong' },
      ['text', 'an array'],
      'text',
      null,
    ]
    const frames = [...accepted, ...silent, ...refused, { type: 'end', stopReason: 'end_turn' }]
    child.stdout.end(frames.map((frame) => JSON.stringify(frame)).join('\n'))
    await completed

    expect(deltas).toEqual(accepted.map((frame) => frame.data))
    expect(logs.filter((line) => line.startsWith('unrecognized'))).toEqual(
      refused.map((frame) => `unrecognized Grok frame: ${JSON.stringify(frame)}`),
    )
    await adapter.dispose()
  })
})
