import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { EventEmitter, once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import type { ApprovalRequest, DomainEvent } from '@harness/contracts'
import {
  JsonRpcValueSchema,
  MAX_PROTOCOL_FRAME_BYTES,
  type JsonRpcValue,
  type spawnCli,
} from '@harness/proc'
import type { Event } from '@opencode-ai/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  OpenCodeAdapter,
  OPENCODE_CAPABILITIES,
  OPENCODE_SERVER_START_TIMEOUT_MS,
  openCodeMcpConfig,
  openCodeReasoningEfforts,
} from './adapter.js'
import type { OpenCodeV2Event, OpenCodeWireEvent } from './events.js'

// SAFETY: This immutable fixture is a direct capture of the SDK event stream and
// every entry is exercised by the mapper before its fields are used in assertions.
const CAPTURED = JSON.parse(
  readFileSync(new URL('./fixtures/events.json', import.meta.url), 'utf8'),
) as Event[]
// Captured from opencode 1.18.13's inventory routes; the mock serves its `/command` answer.
const OPENCODE_INVENTORY = JSON.parse(
  readFileSync(new URL('./fixtures/inventory-opencode-1.18.13.json', import.meta.url), 'utf8'),
) as { command: unknown[] }

// SAFETY: Frames captured from opencode 1.18.31's v1 /event stream against a
// scripted model (session id normalised to the mock's): a plain answer, a bash
// call that asks permission, a provider error, and a question answered and one
// rejected.
const CAPTURED_1_18_31 = JSON.parse(
  readFileSync(new URL('./fixtures/opencode-1.18.31-v1-turns.json', import.meta.url), 'utf8'),
) as Record<'text' | 'tool' | 'failure' | 'question' | 'rejectedQuestion', OpenCodeWireEvent[]>

function fixtureText(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
}

function fixture(name: string): JsonRpcValue {
  return JsonRpcValueSchema.parse(JSON.parse(fixtureText(name)))
}

/**
 * Captured from `opencode serve` 1.18.13 with one stored credential (MiniMax
 * Token Plan) plus OpenCode's free tier, trimmed to the fields the adapter
 * reads: `GET /config/providers`, the warm v2 `GET /api/model` (with its
 * deprecated rows) and `GET /api/agent`, and the ids `opencode models` printed.
 */
const OPENCODE_CONFIG_PROVIDERS = fixture('opencode-1.18.13-config-providers.json')
const OPENCODE_API_MODEL = fixture('opencode-1.18.13-api-model.json')
const OPENCODE_API_AGENT = fixture('opencode-1.18.13-api-agent.json')
const OPENCODE_MODELS = fixtureText('opencode-1.18.13-models.txt').split(/\r?\n/).filter(Boolean)
const CONFIG_PROVIDERS = z
  .object({
    providers: z.array(
      z.object({
        id: z.string(),
        models: z.record(z.string(), z.object({ id: z.string(), release_date: z.string() })),
      }),
    ),
  })
  .parse(OPENCODE_CONFIG_PROVIDERS)
const API_MODEL_ROWS = z.object({ data: z.array(JsonRpcValueSchema) }).parse(OPENCODE_API_MODEL)
const API_MODELS = z
  .object({
    data: z.array(z.object({ id: z.string(), providerID: z.string(), status: z.string() })),
  })
  .parse(OPENCODE_API_MODEL)
const servers: ReturnType<typeof createServer>[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
})

describe('OpenCode adapter', () => {
  it('speaks v1 to a server that answers its probe only once it has loaded', async () => {
    // A cold 1.18.13 answered v1's probe 3.1-5.7 s late at 100% CPU, v2's health check at once.
    const mock = await serveOpenCode(
      undefined,
      [],
      () => new Promise((resolve) => setTimeout(resolve, 2_000)),
    )
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      await adapter.startThread('C:\\repo')
      expect(mock.requests.some((request) => request.url.startsWith('/api/session'))).toBe(false)
      expect(
        mock.requests.some(
          (request) =>
            request.method === 'POST' &&
            new URL(request.url, 'http://mock').pathname === '/session',
        ),
      ).toBe(true)
    } finally {
      adapter.dispose()
    }
  }, 10_000)

  it('speaks v1 when the probe gets no answer, though the v2 health check does', async () => {
    const mock = await serveOpenCode(undefined, [], async (request) => {
      request.socket.destroy()
    })
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      await adapter.startThread('C:\\repo')
      expect(mock.requests.some((request) => request.url.startsWith('/api/session'))).toBe(false)
      expect(
        mock.requests.some(
          (request) =>
            request.method === 'POST' &&
            new URL(request.url, 'http://mock').pathname === '/session',
        ),
      ).toBe(true)
    } finally {
      adapter.dispose()
    }
  })

  it('speaks v2 to a server that refuses v1 only once it has loaded', async () => {
    const mock = await serveOpenCodeV2(0, false, false, 2_000)
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      await adapter.startThread('C:\\repo')
      expect(
        mock.requests.some(
          (request) => request.method === 'POST' && request.url === '/api/session',
        ),
      ).toBe(true)
    } finally {
      adapter.dispose()
    }
  }, 10_000)

  it("names OpenCode's reason when it refuses a v2 prompt", async () => {
    // How 1.18.13 refused the prompt this adapter sends over v2 (fixtures/).
    const mock = await serveOpenCodeV2(0, false, true)
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    try {
      await adapter.resumeThread('opencode-session-v2', 'C:\\repo')
      await adapter.sendTurn('opencode-session-v2', 'Hi')
      await expect
        .poll(() => events.find((event) => event.type === 'thread.error'))
        .toMatchObject({ message: 'The OpenCode request failed: Missing key at ["prompt"]' })
      expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'failed' })
    } finally {
      adapter.dispose()
    }
  })

  it('does not reuse a turn identity when a fresh instance resumes', async () => {
    const mock = await serveOpenCodeV2()
    const first = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const resumed = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      const thread = await first.startThread('/repo')
      const previous = await first.sendTurn(thread.id, 'One')
      first.dispose()
      await resumed.resumeThread(thread.id, '/repo')
      expect(await resumed.sendTurn(thread.id, 'Two')).not.toBe(previous)
    } finally {
      first.dispose()
      resumed.dispose()
    }
  })

  it('speaks v2 to opencode 2.4.0, whose v1 probe serves the web UI', async () => {
    // 2.4.0 answers `/session/status` with the UI's HTML and dropped `/api/health`,
    // so only `/api/model` proves the protocol. Reading the status code alone
    // picked v1, whose client then parsed that HTML as a providers payload.
    const mock = await serveOpenCodeV2(0, false, false, 0, true)
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      await expect(adapter.listModels()).resolves.toMatchObject([
        { id: 'provider-1/model-1', displayName: 'Model One' },
        { id: 'provider-1/model-2', displayName: 'Model Two' },
      ])
      // v1's client is never used: its session route answers nothing here.
      expect(mock.requests.some((request) => request.url.startsWith('/config/providers'))).toBe(
        true,
      )
    } finally {
      await adapter.dispose()
    }
  })

  it('lists models from /api/provider and /api/model when /config/providers is the UI', async () => {
    const mock = await serveOpenCodeV2(0, false, false, 0, true)
    mock.serveUiForConfigProviders = true
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      await expect(adapter.listModels()).resolves.toMatchObject([
        { id: 'provider-1/model-1', displayName: 'Model One' },
        { id: 'provider-1/model-2', displayName: 'Model Two' },
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('waits for a catalog that grows as configured providers load', async () => {
    // A configured provider such as commandcode is resolved after the bundled
    // ones, so `/api/model` first answers with a partial list. Returning that
    // first non-empty answer hid those models from the picker.
    const mock = await serveOpenCodeV2(0, false, false, 0, true)
    mock.serveUiForConfigProviders = true
    mock.extraProviders = [{ id: 'provider-2', name: 'Provider Two' }]
    mock.catalogStages = [[1], [1, 1]]
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      const models = await adapter.listModels()
      expect(models.map((model) => model.id).sort()).toEqual([
        'provider-1/staged-0-0',
        'provider-2/staged-1-0',
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('keeps reasoning efforts when the catalog arrives in stages', async () => {
    // `/api/model` is read twice: once for the model list and once for the
    // variants. The second read must see the settled catalog too, or every
    // model loses its reasoning effort even though the list looks complete.
    const mock = await serveOpenCodeV2(0, false, false, 0, true)
    mock.serveUiForConfigProviders = true
    mock.catalogStages = [[1, 1]]
    mock.catalogVariants = { 'provider-1/staged-0-0': ['low', 'high', 'max'] }
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      const models = await adapter.listModels()
      const model = models.find((entry) => entry.id === 'provider-1/staged-0-0')
      expect(model?.reasoningEfforts).toEqual(['default', 'low', 'high', 'max'])
    } finally {
      await adapter.dispose()
    }
  })

  it('fails the listing when a v2 server that serves /config/providers refuses it', async () => {
    // On a server that still has the route, `/api/provider` and `/api/model`
    // return the whole models.dev catalog while they warm up: falling back on a
    // passing error offered models no credential reaches.
    const mock = await serveOpenCodeV2()
    mock.configProvidersStatus = 500
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      await expect(adapter.listModels()).rejects.toThrow(
        'OpenCode v2 request failed (500): providers unavailable',
      )
      expect(mock.requests.some((request) => request.url.startsWith('/api/provider'))).toBe(false)
    } finally {
      await adapter.dispose()
    }
  })

  it('lists models from the v2 routes when /config/providers is gone', async () => {
    const mock = await serveOpenCodeV2(0, false, false, 0, true)
    mock.configProvidersStatus = 404
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      await expect(adapter.listModels()).resolves.toMatchObject([
        { id: 'provider-1/model-1', displayName: 'Model One' },
        { id: 'provider-1/model-2', displayName: 'Model Two' },
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('reads the v2 catalog again after a read that failed', async () => {
    // One failed `/api/model` answer was kept for the life of the server, so
    // opencode 2.4 listed no models until TasteCode restarted.
    const mock = await serveOpenCodeV2(0, false, false, 0, true)
    mock.serveUiForConfigProviders = true
    mock.catalogStages = [[2]]
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      // After the start, whose protocol probe reads `/api/model` too.
      await adapter.start()
      mock.catalogFailures = 1
      await adapter.listModels().catch(() => undefined)
      const models = await adapter.listModels()
      expect(models.map((model) => model.id).sort()).toEqual([
        'provider-1/staged-0-0',
        'provider-1/staged-0-1',
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('shows models the v2 catalog gained after an earlier listing', async () => {
    // A provider connected while the server runs must show on the next listing,
    // as it does on servers that serve `/config/providers`.
    const mock = await serveOpenCodeV2(0, false, false, 0, true)
    mock.serveUiForConfigProviders = true
    mock.catalogStages = [[1]]
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      expect((await adapter.listModels()).map((model) => model.id)).toEqual([
        'provider-1/staged-0-0',
      ])
      mock.catalogStages = [[2]]
      expect((await adapter.listModels()).map((model) => model.id).sort()).toEqual([
        'provider-1/staged-0-0',
        'provider-1/staged-0-1',
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('does not wait on a v2 catalog read that outlived its settle budget', async () => {
    // A request that never answers held every later listing on the same read.
    const mock = await serveOpenCodeV2(0, false, false, 0, true)
    mock.serveUiForConfigProviders = true
    mock.catalogStages = [[1]]
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      // After the start, whose protocol probe reads `/api/model` too.
      await adapter.start()
      mock.holdCatalog = true
      void adapter.listModels().catch(() => undefined)
      await mock.waitFor('/api/model?')
      mock.holdCatalog = false
      const now = Date.now.bind(Date)
      vi.spyOn(Date, 'now').mockImplementation(() => now() + 91_000)
      expect((await adapter.listModels()).map((model) => model.id)).toEqual([
        'provider-1/staged-0-0',
      ])
    } finally {
      vi.restoreAllMocks()
      await adapter.dispose()
    }
  })

  it.each(['v1', 'v2'] as const)(
    'fails the active turn when a %s SSE event exceeds the bound',
    async (protocol) => {
      const mock = protocol === 'v1' ? await serveOpenCode() : await serveOpenCodeV2()
      const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      try {
        const thread = await adapter.startThread('/repo')
        const events: DomainEvent[] = []
        adapter.on('event', (event) => events.push(event))
        await adapter.sendTurn(thread.id, 'Work')
        const oversize = 'x'.repeat(MAX_PROTOCOL_FRAME_BYTES)
        if (protocol === 'v1') {
          // SAFETY: Unknown vendor events are valid SSE JSON and the framing
          // limit must reject them before any domain payload is interpreted.
          mock.broadcast({ type: 'oversized', properties: { value: oversize } } as never)
        } else {
          mock.broadcast({ type: 'oversized', data: { value: oversize } } as never)
        }
        await expect
          .poll(() =>
            events.some((event) => event.type === 'turn.completed' && event.status === 'failed'),
          )
          .toBe(true)
        await expect(adapter.sendTurn(thread.id, 'Retry')).rejects.toThrow()
      } finally {
        await adapter.dispose()
      }
    },
  )

  it.each(['v1', 'v2'] as const)(
    'reports %s stream EOF after the terminal event so the owner can resume the next turn',
    async (protocol) => {
      const mock = protocol === 'v1' ? await serveOpenCode() : await serveOpenCodeV2()
      const first = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const resumed = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const events: DomainEvent[] = []
      first.on('event', (event) => events.push(event))
      const disconnected = vi.fn(() => events.slice())
      const unsubscribe = first.onDisconnected(disconnected)
      try {
        const thread = await first.startThread('C:\\repo')
        const failedTurn = await first.sendTurn(thread.id, 'First turn')
        mock.endStreams()
        await expect.poll(() => disconnected.mock.calls.length).toBe(1)
        expect(disconnected.mock.results[0]!.value).toEqual(events)
        expect(events.at(-1)).toEqual({
          type: 'turn.completed',
          turnId: failedTurn,
          status: 'failed',
        })
        await expect(first.sendTurn(thread.id, 'Next turn')).rejects.toThrow(
          'OpenCode event stream disconnected',
        )

        // The owner drops this runtime on disconnect and resumes its saved session.
        await first.dispose()
        await resumed.resumeThread(thread.id, 'C:\\repo')
        const nextTurn = await resumed.sendTurn(thread.id, 'Next turn')
        expect(nextTurn).not.toBe(failedTurn)
        await expect
          .poll(() =>
            mock.requests.filter((request) => /\/prompt(?:_async)?(?:\?|$)/.test(request.url)),
          )
          .toHaveLength(2)
        expect(disconnected).toHaveBeenCalledOnce()
        unsubscribe()
        expect(first.listenerCount('disconnected')).toBe(0)
      } finally {
        unsubscribe()
        await first.dispose()
        await resumed.dispose()
      }
    },
  )

  it.each(['v1', 'v2'] as const)(
    'does not report deliberate %s stream replacement or disposal as disconnect',
    async (protocol) => {
      const mock = protocol === 'v1' ? await serveOpenCode() : await serveOpenCodeV2()
      const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const disconnected = vi.fn()
      adapter.onDisconnected(disconnected)
      try {
        const thread = await adapter.startThread('C:\\repo')
        await adapter.resumeThread(thread.id, 'C:\\repo')
        await adapter.dispose()
        await new Promise((resolve) => setImmediate(resolve))
        expect(disconnected).not.toHaveBeenCalled()
      } finally {
        await adapter.dispose()
      }
    },
  )

  it.each(['start', 'resume'] as const)(
    'rejects v1 %s when its event stream ends while the session response is pending',
    async (operation) => {
      let releaseSession!: () => void
      const sessionResponse = new Promise<void>((resolve) => {
        releaseSession = resolve
      })
      const mock = await serveOpenCode(() => sessionResponse)
      const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const logs: string[] = []
      adapter.on('log', (line) => logs.push(line))
      try {
        const opening =
          operation === 'start'
            ? adapter.startThread('C:\\repo')
            : adapter.resumeThread('opencode-session-1', 'C:\\repo')
        const result = opening.then(
          () => undefined,
          (error: unknown) => error,
        )
        // The session request itself, not the protocol probe of /session/status.
        if (operation === 'start') {
          await expect
            .poll(() =>
              mock.requests.some(
                (request) =>
                  request.method === 'POST' &&
                  new URL(request.url, 'http://mock').pathname === '/session',
              ),
            )
            .toBe(true)
        } else await mock.waitFor('/session/session-1')
        mock.endStreams()
        await expect.poll(() => logs).toContain('OpenCode event stream disconnected')
        releaseSession()
        await expect(result).resolves.toEqual(new Error('OpenCode event stream disconnected'))
      } finally {
        releaseSession()
        await adapter.dispose()
      }
    },
  )

  it.each(['v1', 'v2'] as const)(
    'hands attached images to a %s server as files',
    async (protocol) => {
      const mock = protocol === 'v1' ? await serveOpenCode() : await serveOpenCodeV2()
      const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const image = path.join(tmpdir(), 'TasteCode', 'attachments', 'shot.png')
      try {
        const thread = await adapter.startThread('C:\repo')
        await adapter.sendTurn(thread.id, 'What is wrong here?', [image])
        const url = pathToFileURL(image).href
        if (protocol === 'v1') {
          const prompt = await mock.waitFor('/session/session-1/prompt_async')
          expect(prompt.body).toMatchObject({
            parts: [
              { type: 'text', text: 'What is wrong here?' },
              { type: 'file', mime: 'image/png', filename: 'shot.png', url },
            ],
          })
        } else {
          await expect
            .poll(() => mock.requests.find((request) => request.url.endsWith('/prompt'))?.body)
            .toMatchObject({ text: 'What is wrong here?', files: [{ uri: url, name: 'shot.png' }] })
        }
      } finally {
        adapter.dispose()
      }
    },
  )

  it.each(['v1', 'v2'] as const)(
    'replays a %s disconnect that happens before the owner attaches its listener',
    async (protocol) => {
      const mock = protocol === 'v1' ? await serveOpenCode() : await serveOpenCodeV2()
      const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const logs: string[] = []
      adapter.on('log', (line) => logs.push(line))
      try {
        const thread = await adapter.startThread('C:\\repo')
        mock.endStreams()
        await expect.poll(() => logs).toContain('OpenCode event stream disconnected')
        const disconnected = vi.fn()
        const unsubscribe = adapter.onDisconnected(disconnected)
        expect(disconnected).toHaveBeenCalledOnce()
        await new Promise((resolve) => setImmediate(resolve))
        expect(disconnected).toHaveBeenCalledOnce()
        unsubscribe()

        await adapter.dispose()
        const nextDisconnected = vi.fn()
        adapter.onDisconnected(nextDisconnected)
        expect(nextDisconnected).not.toHaveBeenCalled()
        await adapter.resumeThread(thread.id, 'C:\\repo')
        expect(nextDisconnected).not.toHaveBeenCalled()
        mock.endStreams()
        await expect.poll(() => nextDisconnected.mock.calls.length).toBe(1)
        expect(disconnected).toHaveBeenCalledOnce()
      } finally {
        await adapter.dispose()
      }
    },
  )

  it('starts and streams a captured native session through the generated SDK', async () => {
    const mock = await serveOpenCode()
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo', {
      model: 'provider-1/model-1',
      effort: 'high',
      instructions: 'Answer plainly.',
    })
    const completed = new Promise<void>((resolve) => {
      adapter.on('event', (event) => {
        if (event.type === 'turn.completed') resolve()
      })
    })

    await adapter.sendTurn(thread.id, 'Check the repository', [], {
      model: 'provider-1/model-1',
      effort: 'low',
    })
    await mock.waitFor('/session/session-1/prompt_async')
    for (const event of CAPTURED) mock.broadcast(event)
    await completed

    expect(thread).toMatchObject({ id: 'opencode-session-1', provider: 'opencode' })
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'item.delta', textDelta: 'Checking the repository.' }),
        expect.objectContaining({ type: 'item.delta', textDelta: 'Done.' }),
        expect.objectContaining({
          type: 'usage.updated',
          usage: {
            model: 'provider-1/model-1',
            inputTokens: 10,
            cachedInputTokens: 3,
            outputTokens: 7,
            reasoningTokens: 2,
            totalTokens: 20,
            costUsd: 0.01,
            inputIncludesCached: false,
          },
        }),
        expect.objectContaining({ type: 'turn.completed', status: 'completed' }),
      ]),
    )
    expect(
      events.find((event) => event.type === 'item.started' && event.item.type === 'command'),
    ).toMatchObject({
      item: { command: 'git status --short' },
    })
    const prompt = mock.requests.find((request) => request.url.includes('prompt_async'))
    expect(prompt?.body).toMatchObject({
      model: { providerID: 'provider-1', modelID: 'model-1' },
      variant: 'low',
      system: 'Answer plainly.',
      parts: [{ type: 'text', text: 'Check the repository' }],
    })
    adapter.dispose()
  })

  it('keeps a resumed chat on its own model when the turn names none', async () => {
    const mock = await serveOpenCode(undefined, [
      { info: { role: 'user', model: { providerID: 'provider-1', modelID: 'model-old' } } },
      { info: { role: 'assistant', providerID: 'provider-1', modelID: 'model-old' } },
      { info: { role: 'user', model: { providerID: 'provider-1', modelID: 'model-1' } } },
    ])
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      const thread = await adapter.resumeThread('opencode-session-1', 'C:\\repo')
      await adapter.sendTurn(thread.id, 'Carry on')
      const prompt = await mock.waitFor('/session/session-1/prompt_async')
      expect(prompt.body).toMatchObject({ model: { providerID: 'provider-1', modelID: 'model-1' } })
      expect(mock.requests.some((request) => request.url.includes('/message?limit=20'))).toBe(true)
    } finally {
      adapter.dispose()
    }
  })

  it('runs a listed command through the command route with its arguments', async () => {
    const mock = await serveOpenCode()
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      const thread = await adapter.resumeThread('opencode-session-1', 'C:\\repo', {
        model: 'provider-1/model-1',
      })
      await adapter.sendTurn(thread.id, '/review  the parser\nand its tests ')
      const command = await mock.waitFor('/session/session-1/command')
      expect(command.method).toBe('POST')
      expect(command.body).toEqual({
        command: 'review',
        arguments: 'the parser\nand its tests',
        model: 'provider-1/model-1',
      })
      expect(mock.requests.some((request) => request.url.includes('prompt_async'))).toBe(false)
    } finally {
      adapter.dispose()
    }
  })

  it('names the attached files to a command, whose route takes none', async () => {
    const mock = await serveOpenCode()
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      const thread = await adapter.resumeThread('opencode-session-1', 'C:\\repo')
      await adapter.sendTurn(thread.id, '/review the parser', ['C:\\shots\\one.png'])
      const command = await mock.waitFor('/session/session-1/command')
      expect(command.body).toMatchObject({
        arguments: 'the parser\n\nAttached files:\n- C:\\shots\\one.png',
      })
    } finally {
      adapter.dispose()
    }
  })

  it('sends an unlisted slash word as typed text', async () => {
    const mock = await serveOpenCode()
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      const thread = await adapter.resumeThread('opencode-session-1', 'C:\\repo')
      await adapter.sendTurn(thread.id, '/usr/bin is missing')
      const prompt = await mock.waitFor('/session/session-1/prompt_async')
      expect(prompt.body).toMatchObject({ parts: [{ type: 'text', text: '/usr/bin is missing' }] })
    } finally {
      adapter.dispose()
    }
    expect(
      mock.requests.some((request) => request.url.includes('/session/session-1/command')),
    ).toBe(false)
  })

  it('lets the resuming caller choose the model over the last one used', async () => {
    const mock = await serveOpenCode(undefined, [
      { info: { role: 'user', model: { providerID: 'provider-1', modelID: 'model-old' } } },
    ])
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      const thread = await adapter.resumeThread('opencode-session-1', 'C:\\repo', {
        model: 'provider-1/model-1',
      })
      await adapter.sendTurn(thread.id, 'Carry on')
      const prompt = await mock.waitFor('/session/session-1/prompt_async')
      expect(prompt.body).toMatchObject({ model: { providerID: 'provider-1', modelID: 'model-1' } })
      expect(mock.requests.some((request) => request.url.includes('/message?'))).toBe(false)
    } finally {
      adapter.dispose()
    }
  })

  it('rejects a model without a provider before the turn opens', async () => {
    const mock = await serveOpenCode()
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))
    const thread = await adapter.startThread('C:\\repo', { model: 'provider-1/model-1' })

    await expect(adapter.sendTurn(thread.id, 'Go', [], { model: 'gpt-5' })).rejects.toThrow(
      'OpenCode models use provider/model',
    )
    expect(events.some((event) => event.type === 'turn.started')).toBe(false)

    await adapter.sendTurn(thread.id, 'Go again', [], { model: 'provider-1/model-1' })
    const prompt = await mock.waitFor('/session/session-1/prompt_async')
    expect(prompt.body).toMatchObject({ model: { providerID: 'provider-1', modelID: 'model-1' } })
    adapter.dispose()
  })

  it('hands the turn over through the duplicated completion idle (#373)', async () => {
    const mock = await serveOpenCode()
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const thread = await adapter.startThread('C:\\repo', { model: 'provider-1/model-1' })
    const completions: string[] = []
    adapter.on('event', (event) => {
      if (event.type === 'turn.completed') completions.push(event.turnId)
    })
    // The design flow sends the next phase prompt synchronously inside the
    // turn.completed emit; the adapter must already accept a new turn there.
    const followUp = new Promise<string>((resolve, reject) => {
      adapter.on('event', (event) => {
        if (event.type === 'turn.completed' && completions.length === 1) {
          adapter.sendTurn(thread.id, 'Next phase prompt').then(resolve, reject)
        }
      })
    })
    const busy = {
      type: 'session.status',
      properties: { sessionID: 'session-1', status: { type: 'busy' } },
    } satisfies OpenCodeWireEvent
    const idle = {
      type: 'session.idle',
      properties: { sessionID: 'session-1' },
    } satisfies OpenCodeWireEvent

    await adapter.sendTurn(thread.id, 'First prompt')
    mock.broadcast(busy)
    // The real server emits BOTH `session.status idle` and `session.idle`
    // ~1ms apart for one completion. The duplicate lands on the fresh
    // synchronously-started turn and must not finish it as empty/successful.
    mock.broadcast(idle)
    mock.broadcast(idle)
    expect(await followUp).not.toBe(completions[0])
    expect(completions).toHaveLength(1)

    mock.broadcast(busy)
    mock.broadcast(idle)
    await expect.poll(() => completions).toHaveLength(2)
    expect(completions[1]).not.toBe(completions[0])
    adapter.dispose()
  })

  describe('opencode 1.18.31', () => {
    async function capturedTurn(approval: 'ask' | 'full' = 'ask') {
      const mock = await serveOpenCode()
      const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      const thread = await adapter.startThread('/repo', { approval })
      const completed = new Promise<DomainEvent>((resolve) => {
        adapter.on('event', (event) => {
          if (event.type === 'turn.completed') resolve(event)
        })
      })
      return { mock, adapter, events, thread, completed }
    }

    it("reads a model's context size once, as OpenCode lists it", async () => {
      const { mock, adapter } = await capturedTurn()
      try {
        await expect(adapter.modelContextWindow('provider-1/model-1')).resolves.toBe(32_000)
        await expect(adapter.modelContextWindow('provider-1/model-1')).resolves.toBe(32_000)
        await expect(adapter.modelContextWindow('provider-1/unknown')).resolves.toBeUndefined()
        await expect(adapter.modelContextWindow('no-provider')).resolves.toBeUndefined()
        await expect(adapter.modelContextWindow(undefined)).resolves.toBeUndefined()
        expect(
          mock.requests.filter((request) => request.url.startsWith('/config/providers')),
        ).toHaveLength(2)
      } finally {
        await adapter.dispose()
      }
    })

    it('speaks v1 to a server that also answers v2', async () => {
      const { mock, adapter } = await capturedTurn()
      try {
        expect(
          mock.requests.some(
            (request) =>
              request.method === 'POST' &&
              new URL(request.url, 'http://mock').pathname === '/session',
          ),
        ).toBe(true)
        expect(mock.requests.some((request) => request.url.startsWith('/api/session'))).toBe(false)
      } finally {
        await adapter.dispose()
      }
    })

    it('streams the answer of a captured turn without echoing the prompt as one', async () => {
      const { mock, adapter, events, thread, completed } = await capturedTurn()
      try {
        await adapter.sendTurn(thread.id, 'Reply with only OK')
        await mock.waitFor('/session/session-1/prompt_async')
        for (const event of CAPTURED_1_18_31.text) mock.broadcast(event)

        expect(await completed).toMatchObject({ status: 'completed' })
        const messages = events.flatMap((event) =>
          event.type === 'item.completed' && event.item.type === 'message' ? [event.item] : [],
        )
        expect(messages.map((item) => [item.role, item.text])).toEqual([['assistant', 'OK']])
        // The answer streamed as it arrived, not only once it was complete.
        expect(events).toContainEqual(
          expect.objectContaining({ type: 'item.delta', textDelta: 'OK' }),
        )
      } finally {
        await adapter.dispose()
      }
    })

    it('reports the usage of each captured answer once', async () => {
      const { mock, adapter, events, thread, completed } = await capturedTurn('full')
      try {
        await adapter.sendTurn(thread.id, 'RUN_TOOL please')
        await mock.waitFor('/session/session-1/prompt_async')
        // Two answers, the tool call and the reply. Each arrives as a `step-finish` part
        // and two finished `message.updated`, all three with the same counts.
        for (const event of CAPTURED_1_18_31.tool) mock.broadcast(event)

        expect(await completed).toMatchObject({ status: 'completed' })
        expect(
          events.flatMap((event) => (event.type === 'usage.updated' ? [event.usage.model] : [])),
        ).toEqual(['stub/stub-model', 'stub/stub-model'])
      } finally {
        await adapter.dispose()
      }
    })

    it('reports an answer once when its step arrives after it or twice', async () => {
      const { mock, adapter, events, thread, completed } = await capturedTurn('full')
      try {
        await adapter.sendTurn(thread.id, 'Reply with only OK')
        await mock.waitFor('/session/session-1/prompt_async')
        const frames = CAPTURED_1_18_31.text
        const step = frames.findIndex(
          (event) =>
            event.type === 'message.part.updated' && event.properties.part.type === 'step-finish',
        )
        const finished = frames.findLastIndex(
          (event) =>
            event.type === 'message.updated' &&
            event.properties.info.role === 'assistant' &&
            event.properties.info.time.completed !== undefined,
        )
        // The step after the finished answer, and once more after that.
        const reordered = frames.filter((_, index) => index !== step)
        reordered.splice(finished, 0, frames[step]!, frames[step]!)
        for (const event of reordered) mock.broadcast(event)

        expect(await completed).toMatchObject({ status: 'completed' })
        expect(events.filter((event) => event.type === 'usage.updated')).toHaveLength(1)
      } finally {
        await adapter.dispose()
      }
    })

    it('asks a captured permission and resolves it once', async () => {
      const { mock, adapter, events, thread, completed } = await capturedTurn('ask')
      try {
        await adapter.sendTurn(thread.id, 'RUN_TOOL please')
        await mock.waitFor('/session/session-1/prompt_async')
        const frames = CAPTURED_1_18_31.tool
        const asked = frames.findIndex((event) => event.type === 'permission.asked')
        for (const event of frames.slice(0, asked + 1)) mock.broadcast(event)
        const request = await vi.waitFor(() => {
          const found = events.find((event) => event.type === 'approval.requested')
          if (!found || found.type !== 'approval.requested') throw new Error('not asked yet')
          return found.request
        })
        expect(request).toMatchObject({ kind: 'command', command: 'echo stub-ran' })

        adapter.respondToApproval(request.id, 'approve')
        const reply = await mock.waitFor(`/session/session-1/permissions/${request.id}`)
        expect(reply.body).toEqual({ response: 'once' })
        for (const event of frames.slice(asked + 1)) mock.broadcast(event)

        expect(await completed).toMatchObject({ status: 'completed' })
        expect(events.filter((event) => event.type === 'approval.resolved')).toHaveLength(1)
        expect(
          events.find((event) => event.type === 'item.completed' && event.item.type === 'command'),
        ).toMatchObject({ item: { command: 'echo stub-ran', status: 'completed' } })
        expect(
          events.flatMap((event) =>
            event.type === 'item.completed' && event.item.type === 'message'
              ? [event.item.text]
              : [],
          ),
        ).toEqual(['The command printed stub-ran.'])
      } finally {
        await adapter.dispose()
      }
    })

    it('asks a captured question and sends the answer back', async () => {
      const { mock, adapter, events, thread, completed } = await capturedTurn()
      try {
        await adapter.sendTurn(thread.id, 'ASK_QUESTION please')
        await mock.waitFor('/session/session-1/prompt_async')
        const frames = CAPTURED_1_18_31.question
        const asked = frames.findIndex((event) => event.type === 'question.asked')
        for (const event of frames.slice(0, asked + 1)) mock.broadcast(event)
        const request = await vi.waitFor(() => {
          const found = events.find((event) => event.type === 'user_input.requested')
          if (!found || found.type !== 'user_input.requested') throw new Error('not asked yet')
          return found.request
        })
        expect(request.questions).toEqual([
          {
            id: '0',
            header: 'Color',
            question: 'Which color should the button be?',
            allowOther: true,
            secret: false,
            options: [
              { label: 'Red', description: 'Warm and loud' },
              { label: 'Blue', description: 'Calm' },
            ],
          },
        ])

        adapter.respondToUserInput(request.id, { '0': ['Blue'] })
        const reply = await mock.waitFor(`/question/${request.id}/reply`)
        expect(reply.body).toEqual({ answers: [['Blue']] })
        for (const event of frames.slice(asked + 1)) mock.broadcast(event)

        expect(await completed).toMatchObject({ status: 'completed' })
        expect(events.filter((event) => event.type === 'user_input.resolved')).toEqual([
          { type: 'user_input.resolved', id: request.id },
        ])
        expect(
          events.flatMap((event) =>
            event.type === 'item.completed' && event.item.type === 'message'
              ? [event.item.text]
              : [],
          ),
        ).toEqual([
          'Tool said: User has answered your questions: "Which color should the button be?"="Blue". You can now continue with the user\'s answers in mind.',
        ])
      } finally {
        await adapter.dispose()
      }
    })

    it('settles a question rejected from another OpenCode client', async () => {
      const { mock, adapter, events, thread, completed } = await capturedTurn()
      try {
        await adapter.sendTurn(thread.id, 'ASK_QUESTION again')
        await mock.waitFor('/session/session-1/prompt_async')
        for (const event of CAPTURED_1_18_31.rejectedQuestion) mock.broadcast(event)

        expect(await completed).toMatchObject({ status: 'completed' })
        const asked = events.find((event) => event.type === 'user_input.requested')
        expect(asked).toBeDefined()
        expect(events.filter((event) => event.type === 'user_input.resolved')).toHaveLength(1)
      } finally {
        await adapter.dispose()
      }
    })

    it('settles a question the turn still waits on when the turn is stopped', async () => {
      const { mock, adapter, events, thread } = await capturedTurn()
      try {
        await adapter.sendTurn(thread.id, 'ASK_QUESTION please')
        await mock.waitFor('/session/session-1/prompt_async')
        const frames = CAPTURED_1_18_31.question
        for (const event of frames.slice(
          0,
          frames.findIndex((e) => e.type === 'question.asked') + 1,
        ))
          mock.broadcast(event)
        await vi.waitFor(() =>
          expect(events.some((event) => event.type === 'user_input.requested')).toBe(true),
        )

        await adapter.interrupt(thread.id)

        expect(events.filter((event) => event.type === 'user_input.resolved')).toHaveLength(1)
        expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'interrupted' })
      } finally {
        await adapter.dispose()
      }
    })

    it("names the provider's reason when a captured turn fails", async () => {
      const { mock, adapter, events, thread, completed } = await capturedTurn()
      try {
        await adapter.sendTurn(thread.id, 'FAIL please')
        await mock.waitFor('/session/session-1/prompt_async')
        for (const event of CAPTURED_1_18_31.failure) mock.broadcast(event)

        expect(await completed).toMatchObject({ status: 'failed' })
        expect(events).toContainEqual(
          expect.objectContaining({
            type: 'thread.error',
            message: 'The OpenCode request failed: stub refused the request',
          }),
        )
      } finally {
        await adapter.dispose()
      }
    })

    describe('a request the provider refuses as too long', () => {
      // opencode 1.18.31 reports it, shortens the chat and asks again without going idle in
      // between; with its automatic compaction off it reports the same and goes idle.
      const refused = {
        type: 'session.error',
        properties: {
          sessionID: 'session-1',
          error: { name: 'ContextOverflowError', data: { message: 'prompt is too long' } },
        },
      } as OpenCodeWireEvent
      const idle = {
        type: 'session.idle',
        properties: { sessionID: 'session-1' },
      } as OpenCodeWireEvent
      const reply = (id: string) =>
        ({
          type: 'message.updated',
          properties: {
            sessionID: 'session-1',
            info: { id, role: 'assistant', sessionID: 'session-1', time: { created: 1 } },
          },
        }) as OpenCodeWireEvent

      it('goes on with the reply that follows', async () => {
        const { mock, adapter, events, thread, completed } = await capturedTurn()
        try {
          await adapter.sendTurn(thread.id, 'Fix it')
          await mock.waitFor('/session/session-1/prompt_async')
          for (const event of [
            reply('msg-refused'),
            refused,
            // Closing the refused reply is no new one.
            reply('msg-refused'),
            reply('msg-next'),
            {
              type: 'message.part.updated',
              properties: {
                part: {
                  id: 'part-next',
                  messageID: 'msg-next',
                  sessionID: 'session-1',
                  type: 'text',
                  text: 'I fixed it.',
                  time: { start: 1, end: 2 },
                },
              },
            } as OpenCodeWireEvent,
            idle,
          ])
            mock.broadcast(event)

          expect(await completed).toMatchObject({ status: 'completed' })
          expect(events).toContainEqual(
            expect.objectContaining({
              type: 'item.completed',
              item: expect.objectContaining({ type: 'message', text: 'I fixed it.' }),
            }),
          )
          expect(events.some((event) => event.type === 'thread.error')).toBe(false)
          expect(events.filter((event) => event.type === 'turn.completed')).toHaveLength(1)
        } finally {
          await adapter.dispose()
        }
      })

      it('fails with the reason when no reply follows', async () => {
        const { mock, adapter, events, thread, completed } = await capturedTurn()
        try {
          await adapter.sendTurn(thread.id, 'Fix it')
          await mock.waitFor('/session/session-1/prompt_async')
          for (const event of [reply('msg-refused'), refused, reply('msg-refused'), idle])
            mock.broadcast(event)

          expect(await completed).toMatchObject({ status: 'failed' })
          expect(events).toContainEqual(
            expect.objectContaining({
              type: 'thread.error',
              message: 'The OpenCode request failed: prompt is too long',
            }),
          )
        } finally {
          await adapter.dispose()
        }
      })
    })

    it('ends a turn stopped from another OpenCode client as interrupted', async () => {
      const { mock, adapter, events, thread, completed } = await capturedTurn()
      try {
        await adapter.sendTurn(thread.id, 'SLOW please')
        await mock.waitFor('/session/session-1/prompt_async')
        // The prompt's own frames first, so the turn has seen session activity.
        for (const event of CAPTURED_1_18_31.text.slice(0, 3)) mock.broadcast(event)
        mock.broadcast({
          type: 'session.error',
          properties: {
            sessionID: 'session-1',
            error: { name: 'MessageAbortedError', data: { message: 'Aborted' } },
          },
        } as OpenCodeWireEvent)

        expect(await completed).toMatchObject({ status: 'interrupted' })
        expect(events.some((event) => event.type === 'thread.error')).toBe(false)
      } finally {
        await adapter.dispose()
      }
    })
  })

  it('resumes, answers permissions, interrupts and lists connected models', async () => {
    const mock = await serveOpenCode()
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const thread = await adapter.resumeThread('opencode-session-1', 'C:\\repo')
    const approval = new Promise<string>((resolve) => {
      adapter.on('event', (event) => {
        if (event.type === 'approval.requested') resolve(event.request.id)
      })
    })
    await adapter.sendTurn(thread.id, 'Run a command')
    mock.broadcast({
      type: 'permission.updated',
      properties: {
        id: 'permission-1',
        type: 'bash',
        sessionID: 'session-1',
        messageID: 'message-1',
        title: 'npm test',
        metadata: {},
        time: { created: 200 },
      },
    })
    expect(await approval).toBe('permission-1')
    adapter.respondToApproval('permission-1', 'approve-session')
    const permission = await mock.waitFor('/session/session-1/permissions/permission-1')
    expect(permission.body).toEqual({ response: 'always' })

    await adapter.interrupt(thread.id)
    expect(mock.requests.some((request) => request.url.includes('/abort'))).toBe(true)
    await expect(adapter.listModels()).resolves.toMatchObject([
      {
        id: 'provider-1/model-1',
        displayName: 'Model One',
        isDefault: true,
        reasoningEfforts: ['default', 'low', 'high'],
        defaultReasoningEffort: 'default',
      },
    ])
    expect(adapter.capabilities).toEqual(OPENCODE_CAPABILITIES)
    adapter.dispose()
  })

  it.each(['v1', 'v2'] as const)(
    'keeps %s Full auto-approvals one-shot so narrowing to Ask takes effect',
    async (protocol) => {
      const mock = protocol === 'v1' ? await serveOpenCode() : await serveOpenCodeV2()
      const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const session = protocol === 'v1' ? 'session-1' : 'session-v2'
      const replyBody = (response: string) =>
        protocol === 'v1' ? { response } : { decision: response, reply: response }
      const replyPath = (id: string) =>
        protocol === 'v1'
          ? `/session/${session}/permissions/${id}`
          : `/api/session/${session}/permission/${id}/reply`
      const requestPermission = (id: string) => {
        if ('releaseHeldPermissionReply' in mock) {
          mock.broadcast(permissionAsked(id))
        } else {
          mock.broadcast({
            type: 'permission.updated',
            properties: {
              id,
              type: 'bash',
              sessionID: session,
              messageID: 'message-1',
              title: 'pnpm test',
              metadata: {},
              time: { created: 200 },
            },
          })
        }
      }
      const requested: string[] = []
      const resolved: string[] = []
      adapter.on('event', (event) => {
        if (event.type === 'approval.requested') requested.push(event.request.id)
        if (event.type === 'approval.resolved') resolved.push(event.id)
      })
      try {
        const thread = await adapter.resumeThread(`opencode-${session}`, 'C:\\repo')
        adapter.setApproval('full')
        await adapter.sendTurn(thread.id, 'Run a command')
        requestPermission('permission-full')
        expect((await mock.waitFor(replyPath('permission-full'))).body).toEqual(replyBody('once'))
        await expect.poll(() => resolved).toEqual(['permission-full'])
        expect(requested).toEqual([])

        adapter.setApproval('ask')
        requestPermission('permission-ask')
        await expect.poll(() => requested).toEqual(['permission-ask'])
        expect(mock.requests.some((request) => request.url === replyPath('permission-ask'))).toBe(
          false,
        )
        adapter.respondToApproval('permission-ask', 'approve')
        expect((await mock.waitFor(replyPath('permission-ask'))).body).toEqual(replyBody('once'))

        requestPermission('permission-explicit-session')
        await expect
          .poll(() => requested)
          .toEqual(['permission-ask', 'permission-explicit-session'])
        adapter.respondToApproval('permission-explicit-session', 'approve-session')
        expect((await mock.waitFor(replyPath('permission-explicit-session'))).body).toEqual(
          replyBody('always'),
        )
      } finally {
        await adapter.dispose()
      }
    },
  )

  // OpenCode's `task` tool runs a sub-agent in a session of its own, and what that one asks
  // waits without a limit: unanswered, the chat's turn never ended.
  describe('a sub-agent of the chat', () => {
    const session = (id: string, parentID?: string) => ({
      type: 'session.created' as const,
      properties: {
        sessionID: id,
        info: {
          id,
          ...(parentID ? { parentID } : {}),
          projectID: 'project-1',
          directory: 'C:\\repo',
          title: 'Child',
          version: '1.18.31',
          time: { created: 200, updated: 200 },
        },
      },
    })
    const asks = (id: string, sessionID: string) => ({
      type: 'permission.asked' as const,
      properties: {
        id,
        sessionID,
        permission: 'bash',
        patterns: ['pnpm test'],
        metadata: { command: 'pnpm test' },
      },
    })
    const started = async (approval: 'ask' | 'full') => {
      const mock = await serveOpenCode()
      const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      const thread = await adapter.startThread('C:\\repo', { approval })
      await adapter.sendTurn(thread.id, 'Use a sub-agent')
      await mock.waitFor('/session/session-1/prompt_async')
      return { mock, adapter, events, thread }
    }
    const requested = (events: DomainEvent[]) =>
      events.flatMap((event) => (event.type === 'approval.requested' ? [event.request] : []))

    it('is answered under Full access, also one started by a sub-agent', async () => {
      const { mock, adapter, events } = await started('full')
      try {
        mock.broadcast(session('child', 'session-1'))
        mock.broadcast(session('grandchild', 'child'))
        mock.broadcast(asks('permission-child', 'child'))
        mock.broadcast(asks('permission-grandchild', 'grandchild'))
        for (const id of ['child', 'grandchild']) {
          const reply = await mock.waitFor(`/session/${id}/permissions/permission-${id}`)
          expect(reply.body).toEqual({ response: 'once' })
        }
        expect(requested(events)).toEqual([])
      } finally {
        await adapter.dispose()
      }
    })

    it('asks the user under Ask first, answers its session and is settled by a Stop', async () => {
      const { mock, adapter, events, thread } = await started('ask')
      try {
        mock.broadcast(session('child', 'session-1'))
        mock.broadcast(asks('permission-1', 'child'))
        await expect
          .poll(() => requested(events))
          .toEqual([expect.objectContaining({ id: 'permission-1', command: 'pnpm test' })])
        adapter.respondToApproval('permission-1', 'approve')
        const reply = await mock.waitFor('/session/child/permissions/permission-1')
        expect(reply.body).toEqual({ response: 'once' })

        mock.broadcast(asks('permission-2', 'child'))
        await expect.poll(() => requested(events)).toHaveLength(2)
        await adapter.interrupt(thread.id)
        expect(events).toContainEqual({ type: 'approval.resolved', id: 'permission-2' })
      } finally {
        await adapter.dispose()
      }
    })

    it('asks its question in the chat, and only for sub-agents of this chat', async () => {
      const { mock, adapter, events } = await started('ask')
      const question = (id: string, sessionID: string) => ({
        type: 'question.asked' as const,
        properties: {
          id,
          sessionID,
          questions: [{ question: 'Which one?', options: [{ label: 'This one' }] }],
        },
      })
      try {
        mock.broadcast(session('other-child', 'other-session'))
        mock.broadcast(asks('permission-other', 'other-child'))
        mock.broadcast(question('question-other', 'other-child'))
        mock.broadcast(session('child', 'session-1'))
        mock.broadcast(question('question-1', 'child'))
        await expect
          .poll(() =>
            events.flatMap((event) =>
              event.type === 'user_input.requested' ? [event.request.id] : [],
            ),
          )
          .toEqual(['question-1'])
        expect(requested(events)).toEqual([])
      } finally {
        await adapter.dispose()
      }
    })

    describe('on a v2 server', () => {
      // The fields of 2.6.7's own event: the parent stands beside the session, in no `info`.
      const created = (sessionID: string, parentID: string): OpenCodeV2Event => ({
        type: 'session.created',
        data: {
          sessionID,
          projectID: 'project-1',
          location: { directory: 'C:\\repo' },
          parentID,
          slug: 'quiet-river',
          title: 'Child',
          agent: 'general',
          version: '2.6.7',
        },
      })
      const asks = (id: string, sessionID: string): OpenCodeV2Event => ({
        type: 'permission.asked',
        data: { id, sessionID, action: 'bash', resources: ['ls'] },
      })
      const ended = (sessionID: string, how: 'succeeded' | 'interrupted' | 'failed') => ({
        type: `session.execution.${how}`,
        data: { sessionID },
      })
      const resumed = async (approval: 'ask' | 'full') => {
        const mock = await serveOpenCodeV2()
        const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
        const events: DomainEvent[] = []
        adapter.on('event', (event) => events.push(event))
        const thread = await adapter.resumeThread('opencode-session-v2', 'C:\\repo', { approval })
        return { mock, adapter, events, thread }
      }

      it('is answered in its own session, also one started by a sub-agent', async () => {
        const { mock, adapter, events } = await resumed('full')
        try {
          mock.broadcast(created('child', 'session-v2'))
          mock.broadcast(created('grandchild', 'child'))
          for (const id of ['child', 'grandchild']) {
            mock.broadcast(asks(`permission-${id}`, id))
            const reply = await mock.waitFor(`/api/session/${id}/permission/permission-${id}/reply`)
            expect(reply.body).toMatchObject({ decision: 'once' })
          }
          expect(requested(events)).toEqual([])
        } finally {
          await adapter.dispose()
        }
      })

      it('is found when it goes on after a restart, which sends no session.created', async () => {
        const { mock, adapter, events } = await resumed('ask')
        mock.parents.set('child', 'session-v2').set('grandchild', 'child').set('other', undefined)
        const lookups = (id: string) =>
          mock.requests.filter((request) => request.url === `/api/session/${id}`).length
        try {
          mock.broadcast(asks('permission-other', 'other'))
          await expect.poll(() => lookups('other')).toBe(1)
          mock.broadcast(asks('permission-1', 'grandchild'))
          // Answered elsewhere while the server is asked whose session it is.
          mock.broadcast({
            type: 'permission.replied',
            data: { sessionID: 'grandchild', requestID: 'permission-1', reply: 'once' },
          })
          await expect.poll(() => events).toHaveLength(2)
          expect(events).toEqual([
            {
              type: 'approval.requested',
              request: expect.objectContaining({ id: 'permission-1', command: 'ls' }),
            },
            { type: 'approval.resolved', id: 'permission-1' },
          ])

          mock.broadcast(asks('permission-other-2', 'other'))
          mock.broadcast(asks('permission-2', 'child'))
          // Stopped while the server is asked whose session it is.
          mock.broadcast(ended('child', 'interrupted'))
          await expect.poll(() => events).toHaveLength(4)
          expect(requested(events)[1]).toMatchObject({ id: 'permission-2' })
          expect(events[3]).toEqual({ type: 'approval.resolved', id: 'permission-2' })
          expect([lookups('other'), lookups('child')]).toEqual([1, 1])
        } finally {
          await adapter.dispose()
        }
      })

      it('is asked about again when the server could not say whose it is', async () => {
        const { mock, adapter, events } = await resumed('full')
        mock.parents.set('child', 'session-v2')
        mock.sessionFailures = 2
        try {
          mock.broadcast(asks('permission-1', 'child'))
          const reply = await mock.waitFor('/api/session/child/permission/permission-1/reply')
          expect(reply.body).toMatchObject({ decision: 'once' })
          expect(requested(events)).toEqual([])
        } finally {
          await adapter.dispose()
        }
      })

      it('is put to the user, also under Full access, while the server never says', async () => {
        const { mock, adapter, events } = await resumed('full')
        mock.parents.set('child', 'session-v2')
        mock.sessionFailures = 4
        const answered = (id: string) =>
          mock.waitFor(`/api/session/child/permission/${id}/reply`).then(({ body }) => body)
        try {
          for (const id of ['permission-1', 'permission-2']) mock.broadcast(asks(id, 'child'))
          await expect.poll(() => requested(events), { timeout: 20_000 }).toHaveLength(2)
          adapter.respondToApproval('permission-1', 'approve')
          expect(await answered('permission-1')).toMatchObject({ decision: 'once' })
          mock.broadcast(ended('child', 'interrupted'))
          await expect
            .poll(() => events.flatMap((e) => (e.type === 'approval.resolved' ? [e.id] : [])))
            .toEqual(['permission-1', 'permission-2'])

          // The next request asks the server again, which knows by now.
          mock.broadcast(asks('permission-3', 'child'))
          expect(await answered('permission-3')).toMatchObject({ decision: 'once' })
          expect(requested(events)).toHaveLength(2)
        } finally {
          await adapter.dispose()
        }
      })

      it.each(['completed', 'interrupted', 'failed'] as const)(
        'can still be answered when the turn that started it has %s',
        async (status) => {
          const { mock, adapter, events, thread } = await resumed('ask')
          try {
            await adapter.sendTurn(thread.id, 'Use a sub-agent')
            mock.broadcast(created('child', 'session-v2'))
            mock.broadcast(asks('permission-child', 'child'))
            mock.broadcast(asks('permission-parent', 'session-v2'))
            await expect.poll(() => requested(events)).toHaveLength(2)
            events.length = 0

            if (status === 'interrupted') await adapter.interrupt(thread.id)
            else {
              mock.broadcast(ended('session-v2', status === 'completed' ? 'succeeded' : 'failed'))
            }
            await expect.poll(() => requested(events)).toHaveLength(1)
            // Clients drop what is open when a turn ends, so the sub-agent's request follows it.
            expect(events.filter((event) => event.type !== 'thread.error')).toEqual([
              { type: 'approval.resolved', id: 'permission-parent' },
              expect.objectContaining({ type: 'turn.completed', status }),
              { type: 'approval.resolved', id: 'permission-child' },
              {
                type: 'approval.requested',
                request: expect.objectContaining({ id: 'permission-child' }),
              },
            ])

            adapter.respondToApproval('permission-child', 'approve')
            const reply = await mock.waitFor('/api/session/child/permission/permission-child/reply')
            expect(reply.body).toMatchObject({ decision: 'once' })
            await expect.poll(() => events.at(-1)).toMatchObject({ type: 'approval.resolved' })
          } finally {
            await adapter.dispose()
          }
        },
      )

      it.each(['succeeded', 'interrupted', 'failed'] as const)(
        'asks nothing any more once its own work has %s, and the turn goes on',
        async (how) => {
          const { mock, adapter, events, thread } = await resumed('ask')
          try {
            await adapter.sendTurn(thread.id, 'Use a sub-agent')
            for (const id of ['child', 'sibling']) {
              mock.broadcast(created(id, 'session-v2'))
              mock.broadcast(asks(`permission-${id}`, id))
            }
            mock.broadcast(asks('permission-parent', 'session-v2'))
            await expect.poll(() => requested(events)).toHaveLength(3)
            events.length = 0

            mock.broadcast(ended('child', how))
            mock.broadcast(ended('session-v2', 'succeeded'))
            await expect.poll(() => requested(events)).toHaveLength(1)
            expect(events.slice(0, 3)).toEqual([
              { type: 'approval.resolved', id: 'permission-child' },
              { type: 'approval.resolved', id: 'permission-parent' },
              expect.objectContaining({ type: 'turn.completed', status: 'completed' }),
            ])
            expect(requested(events)[0]).toMatchObject({ id: 'permission-sibling' })
          } finally {
            await adapter.dispose()
          }
        },
      )

      it('asks nothing any more once its server is gone', async () => {
        const { mock, adapter, events, thread } = await resumed('ask')
        try {
          await adapter.sendTurn(thread.id, 'Use a sub-agent')
          mock.broadcast(created('child', 'session-v2'))
          mock.broadcast(asks('permission-child', 'child'))
          mock.broadcast(ended('session-v2', 'succeeded'))
          await expect.poll(() => requested(events)).toHaveLength(2)
          events.length = 0
          mock.endStreams()
          await expect
            .poll(() => events)
            .toEqual([{ type: 'approval.resolved', id: 'permission-child' }])
        } finally {
          await adapter.dispose()
        }
      })
    })
  })

  // OpenCode 2.x asks through forms. The events and the answers have the fields of 2.6.7's own
  // schema and question tool.
  describe('a form of a v2 server', () => {
    const question = (id: string, sessionID: string, fields: JsonRpcValue[]): OpenCodeV2Event => ({
      type: 'form.created',
      data: {
        form: {
          id,
          sessionID,
          title: 'Questions',
          metadata: { kind: 'question', tool: { messageID: 'msg_1', id: 'call_1' } },
          fields,
        },
      },
    })
    const mcpForm = (id: string, fields: JsonRpcValue[]): OpenCodeV2Event => ({
      type: 'form.created',
      data: {
        form: {
          id,
          sessionID: 'global',
          title: 'docs is requesting input',
          metadata: { kind: 'mcp-elicitation', server: 'docs', message: 'Set it up' },
          fields,
        },
      },
    })
    const field = (key: string, multiple = false): JsonRpcValue => ({
      key,
      title: 'Color',
      description: `Which color for ${key}?`,
      type: multiple ? 'multiselect' : 'string',
      options: [
        { value: 'Red', label: 'Red', description: 'A warm one' },
        { value: 'Blue', label: 'Blue', description: '' },
      ],
      custom: true,
    })
    const asked = (events: DomainEvent[]) =>
      events.flatMap((event) => (event.type === 'user_input.requested' ? [event.request] : []))
    const resolved = (events: DomainEvent[]) =>
      events.flatMap((event) => (event.type === 'user_input.resolved' ? [event.id] : []))
    const running = async () => {
      const mock = await serveOpenCodeV2()
      const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const events: DomainEvent[] = []
      adapter.on('event', (event) => events.push(event))
      const thread = await adapter.resumeThread('opencode-session-v2', 'C:\\repo')
      const turnId = await adapter.sendTurn(thread.id, 'Ask me')
      return { mock, adapter, events, thread, turnId }
    }

    it("asks the agent's questions and sends the answers back", async () => {
      const { mock, adapter, events, turnId } = await running()
      try {
        mock.broadcast(
          question('frm_1', 'session-v2', [field('q0'), field('q1', true), field('q2')]),
        )
        await expect.poll(() => asked(events)).toHaveLength(1)
        expect(asked(events)[0]).toMatchObject({
          id: 'frm_1',
          turnId,
          questions: [
            {
              id: 'q0',
              header: 'Color',
              question: 'Which color for q0?',
              allowOther: true,
              secret: false,
              options: [
                { label: 'Red', description: 'A warm one' },
                { label: 'Blue', description: 'Blue' },
              ],
            },
            { id: 'q1', multiSelect: true },
            { id: 'q2' },
          ],
        })

        adapter.respondToUserInput('frm_1', {
          q0: ['Blue'],
          q1: ['Red', 'something green'],
          q2: ['My own'],
        })
        const reply = await mock.waitFor('/api/session/session-v2/form/frm_1/reply')
        expect(reply.body).toEqual({
          answer: { q0: 'Blue', q1: ['Red', 'something green'], q2: 'My own' },
        })
        await expect.poll(() => resolved(events)).toEqual(['frm_1'])
      } finally {
        await adapter.dispose()
      }
    })

    it('tells the agent that a skipped question has no answer', async () => {
      const { mock, adapter, events } = await running()
      try {
        mock.broadcast(question('frm_1', 'session-v2', [field('q0')]))
        await expect.poll(() => asked(events)).toHaveLength(1)
        adapter.respondToUserInput('frm_1', {})
        const reply = await mock.waitFor('/api/session/session-v2/form/frm_1/reply')
        expect(reply.body).toEqual({ answer: {} })
      } finally {
        await adapter.dispose()
      }
    })

    it('is settled when another client answers it or its asker is stopped', async () => {
      const { mock, adapter, events, thread } = await running()
      try {
        for (const id of ['frm_1', 'frm_2', 'frm_3'])
          mock.broadcast(question(id, 'session-v2', [field('q0')]))
        mock.broadcast({
          type: 'form.replied',
          data: { id: 'frm_1', sessionID: 'session-v2', answer: { q0: 'Red' } },
        })
        mock.broadcast({ type: 'form.cancelled', data: { id: 'frm_2', sessionID: 'session-v2' } })
        await expect.poll(() => resolved(events)).toEqual(['frm_1', 'frm_2'])

        await adapter.interrupt(thread.id)
        expect(resolved(events)).toEqual(['frm_1', 'frm_2', 'frm_3'])
        expect(events.at(-1)).toMatchObject({ type: 'turn.completed', status: 'interrupted' })
        adapter.respondToUserInput('frm_3', { q0: ['Red'] })
        expect(mock.requests.filter(isFormAnswer)).toEqual([])
      } finally {
        await adapter.dispose()
      }
    })

    it("is asked for this chat's sub-agents alone, and outlives a Stop with them", async () => {
      const { mock, adapter, events, thread } = await running()
      mock.parents.set('child', 'session-v2').set('other', undefined)
      try {
        mock.broadcast(question('frm_other', 'other', [field('q0')]))
        mock.broadcast(question('frm_child', 'child', [field('q0')]))
        await expect.poll(() => asked(events).map(({ id }) => id)).toEqual(['frm_child'])

        await adapter.interrupt(thread.id)
        // Clients close what is open when a turn is stopped, so it is asked once more.
        expect(events.slice(-3)).toMatchObject([
          { type: 'turn.completed', status: 'interrupted' },
          { type: 'user_input.resolved', id: 'frm_child' },
          { type: 'user_input.requested', request: { id: 'frm_child' } },
        ])
        adapter.respondToUserInput('frm_child', { q0: ['Red'] })
        const reply = await mock.waitFor('/api/session/child/form/frm_child/reply')
        expect(reply.body).toEqual({ answer: { q0: 'Red' } })

        // Asked while no turn runs, and withdrawn with the sub-agent that asked.
        mock.broadcast(question('frm_late', 'child', [field('q0')]))
        await expect.poll(() => asked(events).at(-1)?.id).toBe('frm_late')
        expect(asked(events).at(-1)?.turnId).toBe(asked(events)[0]!.turnId)
        mock.broadcast({ type: 'session.execution.interrupted', data: { sessionID: 'child' } })
        await expect.poll(() => resolved(events).at(-1)).toBe('frm_late')
      } finally {
        await adapter.dispose()
      }
    })

    it('asks what an MCP server wants to know, a condition only once it holds', async () => {
      const { mock, adapter, events } = await running()
      try {
        mock.broadcast({
          type: 'form.created',
          location: { directory: 'C:\\repo\\ä' },
          data: {
            form: {
              id: 'frm_mcp',
              sessionID: 'global',
              title: 'docs is requesting input',
              metadata: { kind: 'mcp-elicitation', server: 'docs', message: 'Set up the search' },
              fields: [
                { key: 'count', title: 'Results', type: 'integer', required: true, minimum: 1 },
                { key: 'mail', type: 'boolean', title: 'Send a mail?', required: true },
                {
                  key: 'address',
                  type: 'string',
                  format: 'email',
                  title: 'Address',
                  required: true,
                  when: [{ key: 'mail', op: 'eq', value: true }],
                },
                {
                  key: 'why',
                  type: 'string',
                  title: 'Why not?',
                  when: [{ key: 'mail', op: 'eq', value: false }],
                },
              ],
            },
          },
        })
        await expect.poll(() => asked(events)).toHaveLength(1)
        expect(asked(events)[0]!.questions).toEqual([
          {
            id: 'count',
            header: 'docs is requesting input',
            question: 'Set up the search\nResults\nA whole number, 1 or more.',
            allowOther: true,
            secret: false,
            options: null,
          },
          {
            id: 'mail',
            header: 'docs is requesting input',
            question: 'Send a mail?',
            allowOther: false,
            secret: false,
            options: [
              { label: 'Yes', description: 'Yes' },
              { label: 'No', description: 'No' },
            ],
          },
        ])
        adapter.respondToUserInput('frm_mcp', { count: ['many'], mail: ['Yes'] })
        await expect.poll(() => asked(events)).toHaveLength(2)
        expect(asked(events)[1]!.questions.map(({ question }) => question)).toEqual([
          'Address\nAn email address.',
        ])

        // OpenCode checks the answer: a refused one is asked again, with its reason.
        mock.formRefusals.push({ status: 400, message: 'Expected number for form field: count' })
        adapter.respondToUserInput(asked(events)[1]!.id, { address: ['a@example.test'] })
        await expect.poll(() => asked(events)).toHaveLength(3)
        expect(asked(events)[2]!.questions[0]!.question).toContain(
          'OpenCode did not take that answer: Expected number for form field: count',
        )
        const again = asked(events)[2]!.id
        adapter.respondToUserInput(again, { count: ['3'], mail: ['No'] })
        await expect.poll(() => asked(events)).toHaveLength(4)
        adapter.respondToUserInput(asked(events)[3]!.id, {})
        await expect.poll(() => mock.requests.filter(isFormAnswer)).toHaveLength(2)
        expect(mock.requests.filter(isFormAnswer)).toEqual([
          {
            method: 'POST',
            url: '/api/session/global/form/frm_mcp/reply',
            directory: encodeURIComponent('C:\\repo\\ä'),
            body: { answer: { count: 'many', mail: true, address: 'a@example.test' } },
          },
          {
            method: 'POST',
            url: '/api/session/global/form/frm_mcp/reply',
            directory: encodeURIComponent('C:\\repo\\ä'),
            body: { answer: { count: 3, mail: false } },
          },
        ])
        await expect
          .poll(() => new Set(resolved(events)))
          .toEqual(new Set(asked(events).map(({ id }) => id)))
      } finally {
        await adapter.dispose()
      }
    })

    it('asks the fields a form can do without one by one, and leaves out what is skipped', async () => {
      const { mock, adapter, events } = await running()
      const words = () => asked(events).map(({ questions }) => questions.map((one) => one.question))
      try {
        mock.broadcast(
          mcpForm('frm_open', [
            { key: 'mail', type: 'string', title: 'Email', format: 'email' },
            { key: 'name', type: 'string', title: 'Name', required: true, default: 'main' },
            {
              key: 'size',
              type: 'string',
              title: 'Size',
              options: [
                { value: 's', label: 'Small' },
                { value: 'l', label: 'Large' },
              ],
              default: 's',
            },
            { key: 'keep', type: 'boolean', title: 'Keep it?', default: false },
            {
              key: 'days',
              type: 'integer',
              title: 'Days',
              required: true,
              // Not a shape this app knows: the form is shown without it.
              default: { of: 'another shape' },
              when: [{ key: 'keep', op: 'eq', value: true }],
            },
          ]),
        )
        await expect.poll(words).toEqual([['Set it up\nName\nDefault: main']])
        adapter.respondToUserInput(asked(events)[0]!.id, { name: ['Atlas'] })
        await expect.poll(() => words()[1]).toEqual(['Email\nAn email address.\nOptional.'])
        adapter.respondToUserInput(asked(events)[1]!.id, {})
        await expect.poll(() => words()[2]).toEqual(['Size\nOptional.\nDefault: Small'])
        adapter.respondToUserInput(asked(events)[2]!.id, { size: ['Large'] })
        await expect.poll(() => words()[3]).toEqual(['Keep it?\nOptional.\nDefault: No'])
        adapter.respondToUserInput(asked(events)[3]!.id, { keep: ['Yes'] })
        await expect.poll(() => words()[4]).toEqual(['Days\nA whole number.'])
        adapter.respondToUserInput(asked(events)[4]!.id, { days: ['3'] })
        const reply = await mock.waitFor('/api/session/global/form/frm_open/reply')
        expect(reply.body).toEqual({ answer: { name: 'Atlas', size: 'l', keep: true, days: 3 } })
        expect(asked(events)).toHaveLength(5)
        await expect.poll(() => new Set(resolved(events)).size).toBe(5)
      } finally {
        await adapter.dispose()
      }
    })

    it('cancels a form with a reason when it is skipped or cannot be shown', async () => {
      const { mock, adapter, events } = await running()
      const page = (id: string): OpenCodeV2Event => ({
        type: 'form.created',
        data: {
          form: {
            id,
            sessionID: 'global',
            title: 'docs is requesting input',
            fields: [{ key: 'elicitation', type: 'external', url: 'https://example.test/sign-in' }],
          },
        },
      })
      const cancelled = async (path: string) => {
        const request = await mock.waitFor(path)
        expect(request.method).toBe('DELETE')
        return new URL(request.url, 'http://mock').searchParams.get('message')
      }
      try {
        mock.broadcast(page('frm_page'))
        await expect.poll(() => asked(events)).toHaveLength(1)
        expect(asked(events)[0]!.questions[0]).toMatchObject({
          question: 'Open https://example.test/sign-in',
          options: [{ label: 'Done' }],
          allowOther: false,
        })
        adapter.respondToUserInput('frm_page', { elicitation: ['Done'] })
        const reply = await mock.waitFor('/api/session/global/form/frm_page/reply')
        expect(reply.body).toEqual({ answer: { elicitation: true } })

        mock.broadcast(page('frm_skipped'))
        await expect.poll(() => asked(events)).toHaveLength(2)
        adapter.respondToUserInput('frm_skipped', {})
        expect(await cancelled('/api/session/global/form/frm_skipped')).toBe(
          'The user did not answer.',
        )

        mock.broadcast(question('frm_new', 'session-v2', [{ key: 'q0', type: 'signature' }]))
        expect(await cancelled('/api/session/session-v2/form/frm_new')).toContain('cannot show')
        expect(asked(events)).toHaveLength(2)
      } finally {
        await adapter.dispose()
      }
    })

    it('asks again when the answer does not arrive, and not once nothing waits', async () => {
      const { mock, adapter, events } = await running()
      try {
        mock.broadcast(question('frm_1', 'session-v2', [field('q0')]))
        await expect.poll(() => asked(events)).toHaveLength(1)
        mock.formRefusals.push({ status: 503, message: '' }, { status: 409, message: 'settled' })
        adapter.respondToUserInput('frm_1', { q0: ['Red'] })
        await expect.poll(() => asked(events)).toHaveLength(2)
        expect(resolved(events)).toEqual(['frm_1'])
        expect(asked(events)[1]).toEqual(asked(events)[0])
        // It is asked anew: what is picked now counts, not the answer that got lost.
        adapter.respondToUserInput('frm_1', { q0: ['Blue'] })
        await expect.poll(() => resolved(events)).toEqual(['frm_1', 'frm_1'])
        expect(asked(events)).toHaveLength(2)
        expect(mock.requests.filter(isFormAnswer).map(({ body }) => body)).toEqual([
          { answer: { q0: 'Red' } },
          { answer: { q0: 'Blue' } },
        ])
      } finally {
        await adapter.dispose()
      }
    })

    it('forgets an answer that did not arrive when the question is skipped after it', async () => {
      const { mock, adapter, events } = await running()
      try {
        mock.broadcast(
          mcpForm('frm_drop', [
            { key: 'name', type: 'string', title: 'Name', required: true },
            { key: 'go', type: 'boolean', title: 'Delete the old index?', required: true },
            {
              key: 'sure',
              type: 'boolean',
              title: 'Really?',
              required: true,
              when: [{ key: 'go', op: 'eq', value: true }],
            },
          ]),
        )
        await expect.poll(() => asked(events)).toHaveLength(1)
        adapter.respondToUserInput('frm_drop', { name: ['main'], go: ['Yes'] })
        await expect.poll(() => asked(events)).toHaveLength(2)
        const last = asked(events)[1]!.id
        mock.formRefusals.push({ status: 503, message: '' })
        adapter.respondToUserInput(last, { sure: ['Yes'] })
        await expect.poll(() => asked(events)).toHaveLength(3)
        expect(asked(events)[2]).toEqual(asked(events)[1])

        adapter.respondToUserInput(last, {})
        await expect.poll(() => mock.requests.filter(isFormAnswer)).toHaveLength(2)
        expect(mock.requests.filter(isFormAnswer)).toMatchObject([
          { method: 'POST', body: { answer: { name: 'main', go: true, sure: true } } },
          { method: 'DELETE' },
        ])
      } finally {
        await adapter.dispose()
      }
    })
  })

  it('asks a permission again when the reply request fails', async () => {
    const mock = await serveOpenCodeV2(1)
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const requested: string[] = []
    const resolved: string[] = []
    const logs: string[] = []
    adapter.on('event', (event) => {
      if (event.type === 'approval.requested') requested.push(event.request.id)
      if (event.type === 'approval.resolved') resolved.push(event.id)
    })
    adapter.on('log', (message) => logs.push(message))
    await adapter.resumeThread('opencode-session-v2', 'C:\\repo')

    mock.broadcast({
      type: 'permission.asked',
      data: {
        id: 'permission-retry',
        sessionID: 'session-v2',
        action: 'bash',
        resources: ['pnpm test'],
      },
    })
    await expect.poll(() => requested).toEqual(['permission-retry'])

    adapter.respondToApproval('permission-retry', 'approve')
    adapter.respondToApproval('permission-retry', 'approve')
    await expect.poll(() => logs).toContain('OpenCode permission response failed')
    expect(mock.requests.filter(isPermissionReply)).toHaveLength(1)
    // Clients took the card away with the answer, so it is closed and asked once more.
    expect(resolved).toEqual(['permission-retry'])
    expect(requested).toEqual(['permission-retry', 'permission-retry'])
    adapter.respondToApproval('permission-retry', 'approve')

    await expect.poll(() => mock.requests.filter(isPermissionReply)).toHaveLength(2)
    await expect.poll(() => resolved).toEqual(['permission-retry', 'permission-retry'])
    expect(requested).toHaveLength(2)
    adapter.dispose()
  })

  it.each([
    { approval: 'full' as const, action: 'bash' },
    { approval: 'auto' as const, action: 'read' },
  ])('surfaces a retry when $approval auto-reply fails', async ({ approval, action }) => {
    const mock = await serveOpenCodeV2(1)
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const requested: string[] = []
    const resolved: string[] = []
    adapter.on('event', (event) => {
      if (event.type === 'approval.requested') requested.push(event.request.id)
      if (event.type === 'approval.resolved') resolved.push(event.id)
    })
    await adapter.resumeThread('opencode-session-v2', 'C:\\repo', { approval })

    mock.broadcast({
      type: 'permission.asked',
      data: { id: 'permission-auto', sessionID: 'session-v2', action, resources: ['file.txt'] },
    })
    await expect.poll(() => requested).toEqual(['permission-auto'])
    adapter.respondToApproval('permission-auto', 'approve')

    await expect.poll(() => mock.requests.filter(isPermissionReply)).toHaveLength(2)
    await expect.poll(() => resolved).toEqual(['permission-auto'])
    adapter.dispose()
  })

  // What 1.18.31 sends for each: an edit names its file outright and as a pattern counted from
  // the repository's root, a patch lists every file, a file elsewhere asks for its folder first.
  it.each([
    ['an edit in the project', 'edit', ['src/a.ts'], { filepath: 'src/a.ts' }, undefined],
    [
      'an edit outside the project',
      'edit',
      ['../.bashrc'],
      { filepath: '../.bashrc' },
      { kind: 'file_change', path: '../.bashrc' },
    ],
    [
      'an edit in the git directory',
      'edit',
      ['.git/hooks/pre-commit'],
      { filepath: '.git/hooks/pre-commit' },
      { kind: 'file_change', path: '.git/hooks/pre-commit' },
    ],
    [
      'a patch with one file elsewhere',
      'edit',
      ['src/a.ts', 'b.ts'],
      { filepath: 'src/a.ts, b.ts', files: [{ filePath: 'src/a.ts' }, { filePath: '../b.ts' }] },
      { kind: 'file_change', path: 'src/a.ts, b.ts' },
    ],
    ['an edit that names no file', 'edit', [], {}, { kind: 'file_change', path: 'edit' }],
    [
      'a folder outside the project',
      'external_directory',
      ['/home/dev/*'],
      { filepath: '/home/dev/.bashrc' },
      { kind: 'permissions', path: '/home/dev/*' },
    ],
    [
      'a step repeated without end',
      'doom_loop',
      ['read'],
      {},
      { kind: 'permissions', reason: 'Run the same step again: read' },
    ],
    [
      "a tool the user's config asks for",
      'webfetch',
      ['https://example.com'],
      {},
      { kind: 'permissions', reason: 'webfetch\n{"query":"https://example.com"}' },
    ],
  ] as const)(
    'under Auto-approve decides %s by what it touches',
    async (_name, permission, patterns, metadata, card) => {
      const workspace = mkdtempSync(path.join(tmpdir(), 'opencode-auto-'))
      const mock = await serveOpenCode()
      const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
      const requested: ApprovalRequest[] = []
      adapter.on('event', (event) => {
        if (event.type === 'approval.requested') requested.push(event.request)
      })
      try {
        await adapter.startThread(workspace, { approval: 'auto' })
        mock.broadcast({
          type: 'permission.asked',
          properties: {
            id: 'permission-1',
            sessionID: 'session-1',
            permission,
            patterns: [...patterns],
            metadata: JsonRpcValueSchema.parse(metadata),
          },
        })
        if (card) {
          await expect.poll(() => requested).toEqual([expect.objectContaining(card)])
          expect(mock.requests.some((request) => request.url.includes('/permissions/'))).toBe(false)
        } else {
          const reply = await mock.waitFor('/session/session-1/permissions/permission-1')
          expect(reply.body).toEqual({ response: 'once' })
          expect(requested).toEqual([])
        }
      } finally {
        await adapter.dispose()
        rmSync(workspace, { recursive: true, force: true })
      }
    },
  )

  it('asks for a v2 edit outside the project under Auto-approve', async () => {
    const mock = await serveOpenCodeV2()
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const requested: string[] = []
    adapter.on('event', (event) => {
      if (event.type === 'approval.requested') requested.push(event.request.id)
    })
    await adapter.resumeThread('opencode-session-v2', 'C:\\repo', { approval: 'auto' })
    const ask = (id: string, file: string) =>
      mock.broadcast({
        type: 'permission.asked',
        data: { id, sessionID: 'session-v2', action: 'edit', resources: [file] },
      })
    ask('permission-inside', 'src/a.ts')
    await mock.waitFor('/api/session/session-v2/permission/permission-inside/reply')
    ask('permission-outside', '/home/dev/.bashrc')
    await expect.poll(() => requested).toEqual(['permission-outside'])
    await adapter.dispose()
  })

  it('ignores a late reply from a disposed session with the same approval id', async () => {
    const mock = await serveOpenCodeV2(0, true)
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const requested: string[] = []
    const resolved: string[] = []
    adapter.on('event', (event) => {
      if (event.type === 'approval.requested') requested.push(event.request.id)
      if (event.type === 'approval.resolved') resolved.push(event.id)
    })
    await adapter.resumeThread('opencode-session-v2', 'C:\\repo')
    mock.broadcast(permissionAsked('permission-reused'))
    await expect.poll(() => requested).toHaveLength(1)
    adapter.respondToApproval('permission-reused', 'approve')
    await mock.waitFor('/api/session/session-v2/permission/permission-reused/reply')

    adapter.dispose()
    await adapter.resumeThread('opencode-session-v2', 'C:\\repo')
    mock.broadcast(permissionAsked('permission-reused'))
    await expect.poll(() => requested).toHaveLength(2)
    adapter.respondToApproval('permission-reused', 'approve')
    await expect.poll(() => resolved).toEqual(['permission-reused'])

    await mock.releaseHeldPermissionReply()
    await new Promise((resolve) => setImmediate(resolve))
    expect(resolved).toEqual(['permission-reused'])
    adapter.dispose()
  })

  it('reads model-specific variants from both OpenCode catalog shapes', () => {
    expect(
      openCodeReasoningEfforts({
        variants: { low: {}, high: {}, obsolete: { disabled: true } },
      }),
    ).toEqual(['default', 'low', 'high'])
    expect(
      openCodeReasoningEfforts({
        variants: [{ id: 'fast' }, { id: 'deep' }, { id: 'off', disabled: true }],
      }),
    ).toEqual(['default', 'fast', 'deep'])
  })

  it("uses each OpenCode v2 model's own variants on the wire", async () => {
    const mock = await serveOpenCodeV2()
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))

    await expect(adapter.listModels()).resolves.toMatchObject([
      {
        id: 'provider-1/model-1',
        displayName: 'Model One',
        isDefault: true,
        reasoningEfforts: ['default', 'low', 'high'],
      },
      {
        id: 'provider-1/model-2',
        displayName: 'Model Two',
        // v2 sessions start on the build agent's model, not a provider's pick.
        isDefault: false,
        reasoningEfforts: ['default', 'max'],
      },
    ])

    const thread = await adapter.startThread('C:\\repo', {
      model: 'provider-1/model-1',
      effort: 'high',
      instructions: 'Answer plainly.',
    })
    const completed = new Promise<void>((resolve) => {
      adapter.on('event', (event) => {
        if (event.type === 'turn.completed') resolve()
      })
    })
    await adapter.sendTurn(thread.id, 'Check it', [], { effort: 'low' })
    await mock.waitFor('/api/session/session-v2/model')
    await mock.waitFor('/api/session/session-v2/prompt')
    mock.broadcast({
      type: 'session.reasoning.started',
      created: 200,
      data: { sessionID: 'session-v2', assistantMessageID: 'message-v2', ordinal: 0 },
    })
    mock.broadcast({
      type: 'session.reasoning.delta',
      data: {
        sessionID: 'session-v2',
        assistantMessageID: 'message-v2',
        ordinal: 0,
        delta: 'Checking.',
      },
    })
    mock.broadcast({
      type: 'session.reasoning.ended',
      data: {
        sessionID: 'session-v2',
        assistantMessageID: 'message-v2',
        ordinal: 0,
        text: 'Checking.',
      },
    })
    mock.broadcast({
      type: 'session.text.started',
      data: { sessionID: 'session-v2', assistantMessageID: 'message-v2', ordinal: 0 },
    })
    mock.broadcast({
      type: 'session.text.delta',
      data: {
        sessionID: 'session-v2',
        assistantMessageID: 'message-v2',
        ordinal: 0,
        delta: 'Done.',
      },
    })
    mock.broadcast({
      type: 'session.text.ended',
      data: {
        sessionID: 'session-v2',
        assistantMessageID: 'message-v2',
        ordinal: 0,
        text: 'Done.',
      },
    })
    mock.broadcast({
      type: 'session.usage.updated',
      data: {
        sessionID: 'session-v2',
        tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 0 } },
        cost: 0.01,
      },
    })
    mock.broadcast({ type: 'session.execution.succeeded', data: { sessionID: 'session-v2' } })
    await completed

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'item.delta', textDelta: 'Checking.' }),
        expect.objectContaining({ type: 'item.delta', textDelta: 'Done.' }),
        expect.objectContaining({
          type: 'usage.updated',
          usage: {
            model: 'provider-1/model-1',
            inputTokens: 10,
            cachedInputTokens: 3,
            outputTokens: 7,
            reasoningTokens: 2,
            totalTokens: 20,
            costUsd: 0.01,
            inputIncludesCached: false,
            cumulative: true,
          },
        }),
        expect.objectContaining({ type: 'turn.completed', status: 'completed' }),
      ]),
    )
    expect(
      mock.requests.find((request) => request.method === 'POST' && request.url.endsWith('/model'))
        ?.body,
    ).toEqual({ model: { providerID: 'provider-1', id: 'model-1', variant: 'low' } })
    expect(
      mock.requests.find((request) => request.method === 'POST' && request.url.endsWith('/prompt'))
        ?.body,
    ).toEqual({
      text: '<system-instructions>\nAnswer plainly.\n</system-instructions>\n\nCheck it',
    })
    adapter.dispose()
  })

  it('offers only the models of providers OpenCode reports as connected', async () => {
    // The warm v2 catalog with its deprecated rows, plus a models.dev row of a
    // provider without a credential, as a cold v2 catalog lists them.
    const catalog = {
      data: [
        ...API_MODEL_ROWS.data,
        { id: 'deepseek-v4-pro', providerID: 'deepseek', name: 'DeepSeek V4 Pro', variants: [] },
      ],
    }
    const mock = await serveCatalog({
      '/config/providers': OPENCODE_CONFIG_PROVIDERS,
      '/api/model': catalog,
      '/api/agent': OPENCODE_API_AGENT,
      '/api/provider': { data: [{ id: 'opencode' }, { id: 'deepseek' }] },
    })
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      const models = await adapter.listModels()
      const ids = models.map((model) => model.id)
      expect([...ids].sort()).toEqual([...OPENCODE_MODELS].sort())
      expect(ids.some((id) => id.startsWith('deepseek/'))).toBe(false)
      const deprecated = API_MODELS.data
        .filter((model) => model.status === 'deprecated')
        .map((model) => `${model.providerID}/${model.id}`)
      expect(deprecated.length).toBeGreaterThan(0)
      expect(ids.filter((id) => deprecated.includes(id))).toEqual([])
      const released = new Map(
        CONFIG_PROVIDERS.providers.flatMap((provider) =>
          Object.values(provider.models).map((model) => [
            `${provider.id}/${model.id}`,
            model.release_date,
          ]),
        ),
      )
      const days = ids.map((id) => released.get(id) ?? '')
      expect(days).toEqual([...days].sort().reverse())
      expect(ids[0]).toBe('opencode/nemotron-3.5-super-vl-free')
      expect(
        models
          .filter((model) => model.recommended)
          .map((model) => model.id)
          .sort(),
      ).toEqual(
        [
          'minimax-coding-plan/MiniMax-M3',
          'opencode/deepseek-v4.1-flash-free',
          'opencode/glm-5.3-flash-free',
          'opencode/mimo-v2.6-flash-free',
        ].sort(),
      )
      // No agent names a model and the v2 catalog lists no variants.
      expect(models.filter((model) => model.isDefault)).toEqual([])
      expect(models.filter((model) => model.reasoningEfforts.length > 0)).toEqual([])
      expect(mock.urls.some((url) => url.startsWith('/api/provider'))).toBe(false)
    } finally {
      await adapter.dispose()
    }
  })

  it("hands OpenCode's model status to the lineage", async () => {
    const mock = await serveCatalog({
      '/config/providers': {
        providers: [
          {
            id: 'tinfoil',
            name: 'Tinfoil',
            models: {
              'deepseek-v4-1-flash': {
                id: 'deepseek-v4-1-flash',
                name: 'DeepSeek V4.1 Flash',
                status: 'beta',
                release_date: '2026-09-10',
              },
              'deepseek-v4-flash': {
                id: 'deepseek-v4-flash',
                name: 'DeepSeek V4 Flash',
                status: 'active',
                release_date: '2026-04-24',
              },
            },
          },
        ],
        default: {},
      },
      '/api/model': { data: [] },
      '/api/agent': { data: [] },
    })
    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    try {
      expect(
        (await adapter.listModels()).map((model) => [model.id, model.family, model.generation]),
      ).toEqual([
        ['tinfoil/deepseek-v4-1-flash', 'tinfoil/deepseek v# flash beta', '4.1'],
        ['tinfoil/deepseek-v4-flash', 'tinfoil/deepseek v# flash', '4'],
      ])
    } finally {
      await adapter.dispose()
    }
  })

  it('rejects automatic approval review on resumed sessions too', async () => {
    await expect(
      new OpenCodeAdapter().resumeThread('opencode-session-1', 'C:\\repo', {
        approval: 'auto-review',
      }),
    ).rejects.toThrow('automatic approval review')
  })

  it('shares one server launch between concurrent starts', async () => {
    const mock = await serveOpenCodeV2()
    const serve = fakeOpenCodeServe()
    const adapter = new OpenCodeAdapter({ spawn: serve.spawn })
    try {
      const starts = Promise.all([adapter.start(), adapter.listModels()])
      expect(serve.children).toHaveLength(1)
      serve.children[0]!.stdout.write(`opencode server listening on ${mock.baseUrl}\n`)
      await starts
      await adapter.start()
      expect(serve.children).toHaveLength(1)
    } finally {
      await adapter.dispose()
    }
  })

  it('starts a serve that needs two minutes to print its URL', async () => {
    const mock = await serveOpenCodeV2()
    const serve = fakeOpenCodeServe()
    const adapter = new OpenCodeAdapter({ spawn: serve.spawn })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const starting = adapter.start()
      await vi.advanceTimersByTimeAsync(120_000)
      expect(serve.children[0]!.kill).not.toHaveBeenCalled()
      serve.children[0]!.stdout.write(`opencode server listening on ${mock.baseUrl}\n`)
      vi.useRealTimers()
      await starting
      expect(serve.children[0]!.kill).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      await adapter.dispose()
    }
  })

  it('stops a serve that never prints its URL before it reports OpenCode unavailable', async () => {
    const serve = fakeOpenCodeServe()
    const adapter = new OpenCodeAdapter({ spawn: serve.spawn })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const failed = expect(adapter.start()).rejects.toThrow('OpenCode is unavailable')
      await vi.advanceTimersByTimeAsync(OPENCODE_SERVER_START_TIMEOUT_MS - 1)
      expect(serve.children[0]!.kill).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await failed
      expect(serve.children[0]!.kill).toHaveBeenCalled()
      expect(serve.children).toHaveLength(1)
    } finally {
      vi.useRealTimers()
      await adapter.dispose()
    }
  })

  it('stops a server that finishes launching after dispose', async () => {
    const serve = fakeOpenCodeServe()
    const adapter = new OpenCodeAdapter({ spawn: serve.spawn })
    const starting = adapter.start()
    await adapter.dispose()
    serve.children[0]!.stdout.write('opencode server listening on http://127.0.0.1:9\n')

    await expect(starting).rejects.toThrow('stopped while it was starting')
    expect(serve.children[0]!.kill).toHaveBeenCalled()
  })

  it('stops a serve that is still starting as soon as it is disposed', async () => {
    const serve = fakeOpenCodeServe()
    const adapter = new OpenCodeAdapter({ spawn: serve.spawn })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const stopped = expect(adapter.start()).rejects.toThrow('stopped while it was starting')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(serve.children[0]!.kill).not.toHaveBeenCalled()
      // Disposal waits for the serve, without the 30 s start limit.
      await adapter.dispose()
      expect(serve.children[0]!.kill).toHaveBeenCalled()
      await stopped
      expect(serve.children).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

function fakeOpenCodeServe() {
  const children: ReturnType<typeof fakeChild>[] = []
  const spawn = () => {
    const child = fakeChild()
    children.push(child)
    return child
  }
  // SAFETY: The adapter only reads stdout, stderr, lifecycle events and the
  // kill surface that killTree needs; the double implements each of them.
  return { children, spawn: spawn as unknown as typeof spawnCli }
}

function fakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: undefined,
    exitCode: null as number | null,
    signalCode: null,
    kill: vi.fn(() => {
      child.exitCode = 0
      child.emit('close', 0)
      return true
    }),
  })
  return child
}

type RequestRecord = {
  method: string
  url: string
  body: JsonRpcValue | undefined
  directory?: string | undefined
}

function serverPort(server: Server): number {
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing test port')
  return address.port
}

async function serveOpenCode(
  beforeSessionResponse?: () => Promise<void>,
  messages: unknown[] = [],
  beforeStatusResponse?: (request: IncomingMessage) => Promise<void>,
): Promise<{
  baseUrl: string
  requests: RequestRecord[]
  broadcast(event: OpenCodeWireEvent): void
  endStreams(): void
  waitFor(url: string): Promise<RequestRecord>
}> {
  const requests: RequestRecord[] = []
  const streams = new Set<ServerResponse>()
  const waiters: { url: string; resolve: (request: RequestRecord) => void }[] = []
  const session = {
    id: 'session-1',
    projectID: 'project-1',
    directory: 'C:\\repo',
    title: 'TasteCode session',
    version: '1.18.11',
    time: { created: 100, updated: 100 },
  }
  const server = createServer(async (request, response) => {
    if (request.url?.startsWith('/event')) {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        connection: 'keep-alive',
        'cache-control': 'no-cache',
      })
      response.write(`data: ${JSON.stringify({ type: 'server.connected', properties: {} })}\n\n`)
      streams.add(response)
      request.on('close', () => streams.delete(response))
      return
    }
    const record = {
      method: request.method ?? 'GET',
      url: request.url ?? '',
      body: await requestBody(request),
    }
    requests.push(record)
    const waiter = waiters.find((entry) => record.url.startsWith(entry.url))
    if (waiter) {
      waiters.splice(waiters.indexOf(waiter), 1)
      waiter.resolve(record)
    }
    // opencode 1.18.31 answers v2's health check beside v1.
    if (request.url === '/api/health') return json(response, { healthy: true })
    if (request.url?.startsWith('/session/status')) {
      await beforeStatusResponse?.(request)
      if (request.socket.destroyed) return
    }
    if (request.url?.startsWith('/config/providers')) {
      return json(response, {
        providers: [
          {
            id: 'provider-1',
            name: 'Provider One',
            env: [],
            models: {
              'model-1': {
                id: 'model-1',
                name: 'Model One',
                variants: { low: {}, high: {} },
                limit: { context: 32_000, output: 8_000 },
              },
              'model-retired': { id: 'model-retired', name: 'Retired', status: 'deprecated' },
            },
          },
        ],
        default: { 'provider-1': 'model-1' },
      })
    }
    if (request.method === 'GET' && request.url?.startsWith('/session/session-1/message')) {
      return json(response, messages)
    }
    if (request.method === 'GET' && request.url?.startsWith('/session/session-1')) {
      await beforeSessionResponse?.()
      return json(response, session)
    }
    if (
      request.method === 'POST' &&
      request.url &&
      new URL(request.url, 'http://mock').pathname === '/session'
    ) {
      await beforeSessionResponse?.()
      return json(response, session)
    }
    if (request.url?.includes('/prompt_async')) {
      response.writeHead(204)
      return response.end()
    }
    if (request.method === 'GET' && request.url?.startsWith('/command')) {
      return json(response, OPENCODE_INVENTORY.command)
    }
    if (request.method === 'POST' && request.url?.startsWith('/session/session-1/command')) {
      return json(response, { info: { id: 'message-1', role: 'assistant' }, parts: [] })
    }
    return json(response, true)
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = serverPort(server)
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    broadcast(event) {
      for (const response of streams) response.write(`data: ${JSON.stringify(event)}\n\n`)
    },
    endStreams() {
      for (const response of streams) response.end()
    },
    waitFor(url) {
      const request = requests.find((entry) => entry.url.startsWith(url))
      return request
        ? Promise.resolve(request)
        : new Promise((resolve) => waiters.push({ url, resolve }))
    },
  }
}

async function serveOpenCodeV2(
  failedPermissionReplies = 0,
  holdFirstPermissionReply = false,
  refusePrompts = false,
  statusRefusalDelayMs = 0,
  /** opencode 2.4.0: v1's probe answers with the web UI, and `/api/health` is gone. */
  servesWebUiOnly = false,
): Promise<{
  baseUrl: string
  requests: RequestRecord[]
  broadcast(event: OpenCodeV2Event): void
  endStreams(): void
  waitFor(url: string): Promise<RequestRecord>
  /** Further sessions the server knows, each with the one that started it. */
  parents: Map<string, string | undefined>
  /** Refusals for the next answers to a form, oldest first. */
  formRefusals: { status: number; message: string }[]
  /** How many reads of a further session fail with 500 before the server answers. */
  sessionFailures: number
  releaseHeldPermissionReply(): Promise<void>
  /** Serve the web UI at `/config/providers`, as opencode 2.4.0 does. */
  serveUiForConfigProviders: boolean
  /** Successive `/api/model` answers, oldest first; the last repeats forever. */
  catalogStages: number[][]
  /** Extra providers `/api/provider` names, for staged catalogs. */
  extraProviders: { id: string; name: string }[]
  /** Variants by `providerID/modelID` for staged rows, which carry none otherwise. */
  catalogVariants: Record<string, string[]>
  /** How many `/api/model` requests fail with 500 before the catalog answers. */
  catalogFailures: number
  /** Leave `/api/model` requests unanswered while set, as a hung server would. */
  holdCatalog: boolean
  /** Answer `/config/providers` with this status and a JSON refusal instead. */
  configProvidersStatus: number | undefined
}> {
  const requests: RequestRecord[] = []
  const streams = new Set<ServerResponse>()
  const waiters: { url: string; resolve: (request: RequestRecord) => void }[] = []
  let heldPermissionReply: ServerResponse | undefined
  let serveUiForConfigProviders = false
  /** Successive `/api/model` answers, oldest first; the last repeats forever. */
  let catalogStages: number[][] = []
  /** Extra providers `/api/provider` names, for staged catalogs. */
  const extraProviders: { id: string; name: string }[] = []
  /** Variants by `providerID/modelID` for staged rows, which carry none otherwise. */
  let catalogVariants: Record<string, string[]> = {}
  let catalogFailures = 0
  let holdCatalog = false
  let configProvidersStatus: number | undefined
  const parents = new Map<string, string | undefined>()
  const formRefusals: { status: number; message: string }[] = []
  let sessionFailures = 0
  const session = {
    id: 'session-v2',
    title: 'TasteCode v2 session',
    time: { created: 100 },
  }
  const server = createServer(async (request, response) => {
    if (request.url === '/api/event') {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        connection: 'keep-alive',
        'cache-control': 'no-cache',
      })
      response.write(`data: ${JSON.stringify({ type: 'server.connected', data: {} })}\n\n`)
      streams.add(response)
      request.on('close', () => streams.delete(response))
      return
    }
    const record = {
      method: request.method ?? 'GET',
      url: request.url ?? '',
      body: await requestBody(request),
      directory: request.headers['x-opencode-directory']?.toString(),
    }
    requests.push(record)
    const waiter = waiters.find((entry) => record.url.startsWith(entry.url))
    if (waiter) {
      waiters.splice(waiters.indexOf(waiter), 1)
      waiter.resolve(record)
    }
    // A server that has dropped v1, so the adapter speaks v2 to it.
    if (request.url?.startsWith('/session/status')) {
      if (statusRefusalDelayMs)
        await new Promise((resolve) => setTimeout(resolve, statusRefusalDelayMs))
      // 2.4.0 answers the web UI here, so the status code no longer says v1.
      if (servesWebUiOnly) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        return response.end('<!doctype html><html><head><title>OpenCode</title></head></html>')
      }
      response.writeHead(404)
      return response.end()
    }
    // 2.4.0 dropped the health check while keeping the rest of v2.
    if (request.url === '/api/health' && servesWebUiOnly) {
      response.writeHead(404, { 'content-type': 'application/json' })
      return response.end(JSON.stringify({ _tag: 'NotFoundError' }))
    }
    if (request.url === '/api/health') return json(response, { healthy: true })
    if (request.url?.startsWith('/config/providers')) {
      if (configProvidersStatus !== undefined) {
        response.writeHead(configProvidersStatus, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ message: 'providers unavailable' }))
      }
      if (serveUiForConfigProviders) {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        return response.end('<!doctype html><html><head><title>OpenCode</title></head></html>')
      }
      return json(response, {
        providers: [
          {
            id: 'provider-1',
            name: 'Provider One',
            models: {
              'model-1': { id: 'model-1', name: 'Model One' },
              'model-2': { id: 'model-2', name: 'Model Two' },
            },
          },
        ],
        default: { 'provider-1': 'model-2' },
      })
    }
    if (request.url?.startsWith('/api/provider')) {
      return json(response, {
        data: [{ id: 'provider-1', name: 'Provider One' }, ...extraProviders],
      })
    }
    if (request.url?.startsWith('/api/model')) {
      // Never answered; closing the server ends the connection.
      if (holdCatalog) return
      if (catalogFailures > 0) {
        catalogFailures -= 1
        response.writeHead(500, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ message: 'catalog unavailable' }))
      }
      // A configured provider's models land after the bundled ones, so the
      // catalog keeps growing; the read waits until it stops.
      if (catalogStages.length > 0) {
        const stage = catalogStages.length > 1 ? catalogStages.shift()! : catalogStages[0]!
        return json(response, {
          data: stage
            .map((count, index) =>
              Array.from({ length: count }, (_, row) => ({
                id: `staged-${index}-${row}`,
                providerID: index === 0 ? 'provider-1' : 'provider-2',
                name: `Staged ${index}-${row}`,
                enabled: true,
                ...(catalogVariants[
                  `${index === 0 ? 'provider-1' : 'provider-2'}/staged-${index}-${row}`
                ]
                  ? {
                      variants: catalogVariants[
                        `${index === 0 ? 'provider-1' : 'provider-2'}/staged-${index}-${row}`
                      ]!.map((id) => ({ id })),
                    }
                  : {}),
              })),
            )
            .flat(),
        })
      }
      return json(response, {
        data: [
          {
            id: 'model-1',
            providerID: 'provider-1',
            name: 'Model One',
            enabled: true,
            variants: [{ id: 'low' }, { id: 'high' }],
          },
          {
            id: 'model-2',
            providerID: 'provider-1',
            name: 'Model Two',
            enabled: true,
            variants: [{ id: 'max' }],
          },
        ],
      })
    }
    if (request.url?.startsWith('/api/agent')) {
      return json(response, {
        data: [
          {
            id: 'build',
            mode: 'primary',
            model: { providerID: 'provider-1', id: 'model-1' },
          },
        ],
      })
    }
    if (request.method === 'GET' && request.url === '/api/session/session-v2') {
      return json(response, { data: session })
    }
    const known = request.url?.split('/').at(-1) ?? ''
    if (request.method === 'GET' && parents.has(known)) {
      if (sessionFailures > 0) {
        sessionFailures -= 1
        response.writeHead(500, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ message: 'busy' }))
      }
      const parentID = parents.get(known)
      return json(response, { data: { ...session, id: known, ...(parentID ? { parentID } : {}) } })
    }
    if (request.method === 'POST' && request.url === '/api/session') {
      return json(response, { data: session })
    }
    if (request.method === 'POST' && request.url?.endsWith('/model')) {
      response.writeHead(204)
      return response.end()
    }
    if (request.method === 'POST' && request.url?.endsWith('/prompt')) {
      if (refusePrompts) {
        response.writeHead(400, { 'content-type': 'application/json' })
        return response.end(fixtureText('opencode-1.18.13-v2-prompt-refused.json'))
      }
      return json(response, { data: { id: 'input-v2' } })
    }
    if (request.method === 'POST' && request.url?.endsWith('/interrupt')) {
      response.writeHead(204)
      return response.end()
    }
    if (request.method === 'POST' && request.url?.includes('/permission/')) {
      if (failedPermissionReplies-- > 0) {
        response.writeHead(503)
        return response.end()
      }
      // 2.0.5 and later, from their own route: `{ decision, message? }`.
      if (!z.object({ decision: z.string() }).safeParse(record.body).success) {
        response.writeHead(400, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ message: 'Missing key\n  at ["decision"]' }))
      }
      if (holdFirstPermissionReply && !heldPermissionReply) {
        heldPermissionReply = response
        return
      }
      response.writeHead(204)
      return response.end()
    }
    if (isFormAnswer(record)) {
      const refusal = formRefusals.shift()
      response.writeHead(refusal?.status ?? 204, { 'content-type': 'application/json' })
      return response.end(refusal && JSON.stringify({ message: refusal.message }))
    }
    return json(response, true)
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = serverPort(server)
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    broadcast(event) {
      for (const response of streams) response.write(`data: ${JSON.stringify(event)}\n\n`)
    },
    endStreams() {
      for (const response of streams) response.end()
    },
    waitFor(url) {
      const request = requests.find((entry) => entry.url.startsWith(url))
      return request
        ? Promise.resolve(request)
        : new Promise((resolve) => waiters.push({ url, resolve }))
    },
    parents,
    formRefusals,
    async releaseHeldPermissionReply() {
      if (!heldPermissionReply) return
      const finished = once(heldPermissionReply, 'finish')
      heldPermissionReply.writeHead(204)
      heldPermissionReply.end()
      await finished
    },
    set serveUiForConfigProviders(value: boolean) {
      serveUiForConfigProviders = value
    },
    get serveUiForConfigProviders() {
      return serveUiForConfigProviders
    },
    set catalogStages(value: number[][]) {
      catalogStages = value.map((stage) => [...stage])
    },
    set extraProviders(value: { id: string; name: string }[]) {
      extraProviders.push(...value)
    },
    set catalogVariants(value: Record<string, string[]>) {
      catalogVariants = value
    },
    set catalogFailures(value: number) {
      catalogFailures = value
    },
    set sessionFailures(value: number) {
      sessionFailures = value
    },
    set holdCatalog(value: boolean) {
      holdCatalog = value
    },
    set configProvidersStatus(value: number | undefined) {
      configProvidersStatus = value
    },
  }
}

function permissionAsked(id: string): OpenCodeV2Event {
  return {
    type: 'permission.asked',
    data: { id, sessionID: 'session-v2', action: 'bash', resources: ['pnpm test'] },
  }
}

function isFormAnswer(request: RequestRecord): boolean {
  return request.method !== 'GET' && request.url.includes('/form/')
}

function isPermissionReply(request: RequestRecord): boolean {
  return request.method === 'POST' && request.url.includes('/permission/')
}

async function requestBody(request: IncomingMessage): Promise<JsonRpcValue | undefined> {
  let body = ''
  for await (const chunk of request) body += chunk
  return body ? JsonRpcValueSchema.parse(JSON.parse(body)) : undefined
}

/** A read-only OpenCode v2 server that answers each path prefix with fixed JSON. */
async function serveCatalog(
  routes: Record<string, JsonRpcValue>,
): Promise<{ baseUrl: string; urls: string[] }> {
  const urls: string[] = []
  const server = createServer((request, response) => {
    const url = request.url ?? ''
    urls.push(url)
    if (url === '/api/health') return json(response, { healthy: true })
    const route = Object.keys(routes).find((path) => url.startsWith(path))
    if (route) return json(response, routes[route]!)
    response.writeHead(404)
    response.end()
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { baseUrl: `http://127.0.0.1:${serverPort(server)}`, urls }
}

function json(response: ServerResponse, value: JsonRpcValue): void {
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}

describe('openCodeMcpConfig', () => {
  it('maps stdio and http servers into opencode config, resolving credentials', () => {
    expect(
      openCodeMcpConfig(
        [
          {
            id: 'docs',
            enabled: true,
            transport: {
              type: 'stdio',
              command: 'npx',
              args: ['docs-mcp'],
              environment: {
                PLAIN: { source: 'literal', value: 'x' },
                TOKEN: { source: 'credential', credentialRef: 'ref-1' },
              },
            },
          },
          {
            id: 'remote',
            enabled: true,
            transport: {
              type: 'http',
              url: 'https://mcp.example.test',
              headers: { Authorization: { source: 'credential', credentialRef: 'ref-1' } },
            },
          },
          { id: 'off', enabled: false },
        ],
        { 'ref-1': 'secret-value' },
      ),
    ).toEqual({
      docs: {
        type: 'local',
        command: ['npx', 'docs-mcp'],
        environment: { PLAIN: 'x', TOKEN: 'secret-value' },
        enabled: true,
      },
      remote: {
        type: 'remote',
        url: 'https://mcp.example.test',
        headers: { Authorization: 'secret-value' },
        enabled: true,
      },
      off: { type: 'local', command: ['true'], enabled: false },
    })
  })
})
