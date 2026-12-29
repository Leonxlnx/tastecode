import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { DomainEvent } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { OpenCodeAdapter } from './adapter.js'
import { formatRetryNotice, OpenCodeEventMapper } from './events.js'

type MockHandle = {
  baseUrl: string
  broadcast: (event: unknown) => void
  requests: Array<{ method: string; url: string; body: unknown }>
  close: () => Promise<void>
}

async function startMockServer(
  handler: (
    req: IncomingMessage,
    res: ServerResponse,
    body: unknown,
    broadcast: (event: unknown) => void,
  ) => void | Promise<void>,
): Promise<MockHandle> {
  const streams = new Set<ServerResponse>()
  const requests: Array<{ method: string; url: string; body: unknown }> = []
  const broadcast = (event: unknown) => {
    const payload = `data: ${JSON.stringify(event)}\n\n`
    for (const stream of streams) stream.write(payload)
  }
  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    const method = req.method ?? 'GET'
    if (url.startsWith('/event') || url.startsWith('/api/event')) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      res.write(': connected\n\n')
      streams.add(res)
      req.on('close', () => streams.delete(res))
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      let body: unknown = undefined
      if (text) {
        try {
          body = JSON.parse(text)
        } catch {
          body = text
        }
      }
      requests.push({ method, url, body })
      void handler(req, res, body, broadcast)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    broadcast,
    requests,
    close: async () => {
      for (const stream of streams) stream.end()
      streams.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

const json = (res: ServerResponse, value: unknown, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

describe('S117 OpenCode models with zero/missing context limit or malformed entries', () => {
  it('keeps all valid v1 models and context windows when one model reports limit.context 0 or invalid shape', async () => {
    const mock = await startMockServer((req, res) => {
      const url = req.url ?? ''
      if (url.startsWith('/global/health')) return json(res, { healthy: true })
      if (url.startsWith('/config/providers')) {
        return json(res, {
          providers: [
            {
              id: 'openai',
              name: 'OpenAI',
              models: {
                'chatgpt-image-latest': {
                  id: 'chatgpt-image-latest',
                  name: 'ChatGPT Image',
                  limit: { context: 0 },
                },
                'gpt-5.2': {
                  id: 'gpt-5.2',
                  name: 'GPT-5.2',
                  limit: { context: 128_000 },
                },
                broken: { id: 123, name: null },
              },
            },
            {
              id: 'local',
              name: 'Local',
              models: {
                llama2: { id: 'llama2', name: 'Llama 2' },
              },
            },
          ],
        })
      }
      res.writeHead(404)
      res.end()
    })
    cleanups.push(() => mock.close())

    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    cleanups.push(() => adapter.dispose())

    const models = await adapter.listModels()
    expect(models.map((m) => m.id)).toEqual(
      expect.arrayContaining(['openai/gpt-5.2', 'openai/chatgpt-image-latest', 'local/llama2']),
    )
    expect(await adapter.modelContextWindow('openai/gpt-5.2')).toBe(128_000)
    expect(await adapter.modelContextWindow('openai/chatgpt-image-latest')).toBeUndefined()
    expect(await adapter.modelContextWindow('local/llama2')).toBeUndefined()
  })

  it('keeps all valid v2 models when a row reports limit.context 0 or is malformed', async () => {
    const mock = await startMockServer((req, res) => {
      const url = req.url ?? ''
      if (url.startsWith('/api/health')) return json(res, { healthy: true })
      if (url.startsWith('/config/providers')) {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end('<html>web ui</html>')
        return
      }
      if (url.startsWith('/api/provider')) {
        return json(res, { data: [{ id: 'openai', name: 'OpenAI' }] })
      }
      if (url.startsWith('/api/model')) {
        return json(res, {
          data: [
            { id: 'img-1', providerID: 'openai', name: 'Image 1', limit: { context: 0 } },
            { id: 'gpt-5.2', providerID: 'openai', name: 'GPT-5.2', limit: { context: 200_000 } },
            { id: null, providerID: 'openai' },
          ],
        })
      }
      if (url.startsWith('/api/agent')) return json(res, { data: [] })
      res.writeHead(404)
      res.end()
    })
    cleanups.push(() => mock.close())

    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    cleanups.push(() => adapter.dispose())

    const models = await adapter.listModels()
    expect(models.map((m) => m.id)).toEqual(
      expect.arrayContaining(['openai/gpt-5.2', 'openai/img-1']),
    )
    expect(await adapter.modelContextWindow('openai/gpt-5.2')).toBe(200_000)
    expect(await adapter.modelContextWindow('openai/img-1')).toBeUndefined()
  }, 15_000)
})

describe('S119 OpenCode Stop races and rate-limit retry notices', () => {
  it('does not kill a replacement turn when MessageAbortedError arrives before abort HTTP reply', async () => {
    let releaseAbort: (() => void) | undefined
    const mock = await startMockServer((req, res, _body, broadcast) => {
      const url = req.url ?? ''
      if (url.startsWith('/global/health')) return json(res, { healthy: true })
      if (req.method === 'POST' && (url === '/session' || url.startsWith('/session?'))) {
        return json(res, { id: 'sess-1', time: { created: 1000 } })
      }
      if (url.startsWith('/command')) return json(res, [])
      if (url.includes('/prompt_async')) {
        res.writeHead(204)
        res.end()
        return
      }
      if (url.includes('/abort')) {
        // Server emits MessageAbortedError BEFORE answering the HTTP abort call.
        broadcast({
          type: 'session.error',
          properties: {
            sessionID: 'sess-1',
            error: { name: 'MessageAbortedError', data: { message: 'Aborted' } },
          },
        })
        releaseAbort = () => json(res, true)
        return
      }
      res.writeHead(404)
      res.end()
    })
    cleanups.push(() => mock.close())

    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    cleanups.push(() => adapter.dispose())
    const events: DomainEvent[] = []
    let turn2Id: string | undefined
    adapter.on('event', (event) => {
      events.push(event)
      if (event.type === 'turn.completed' && event.status === 'interrupted' && !turn2Id) {
        // Immediately drain queued follow-up synchronously inside turn.completed.
        void adapter.sendTurn('opencode-sess-1', 'Corrected prompt').then((id) => {
          turn2Id = id
        })
      }
    })

    const thread = await adapter.startThread('/repo')
    const turn1Id = await adapter.sendTurn(thread.id, 'First prompt')
    await expect.poll(() => mock.requests.some((r) => r.url.includes('/prompt_async'))).toBe(true)

    const interrupting = adapter.interrupt(thread.id)
    await expect.poll(() => turn2Id !== undefined).toBe(true)
    // Now release the late HTTP reply from Turn 1's abort.
    releaseAbort?.()
    await interrupting

    // Turn 1 ended interrupted, Turn 2 must still be open (NOT killed!).
    const completed = events.filter((e) => e.type === 'turn.completed')
    expect(completed).toEqual([{ type: 'turn.completed', turnId: turn1Id, status: 'interrupted' }])

    // Turn 2 now streams and completes cleanly.
    mock.broadcast({
      type: 'message.updated',
      properties: {
        sessionID: 'sess-1',
        info: { id: 'msg-u2', role: 'user', sessionID: 'sess-1', time: { created: 2000 } },
      },
    })
    mock.broadcast({
      type: 'message.part.updated',
      properties: {
        sessionID: 'sess-1',
        part: {
          id: 'prt-2',
          messageID: 'msg-a2',
          sessionID: 'sess-1',
          type: 'text',
          text: 'New answer',
          time: { start: 2001, end: 2002 },
        },
      },
    })
    mock.broadcast({ type: 'session.idle', properties: { sessionID: 'sess-1' } })

    await expect
      .poll(() =>
        events.some(
          (e) => e.type === 'turn.completed' && e.turnId === turn2Id && e.status === 'completed',
        ),
      )
      .toBe(true)
    expect(
      events.some(
        (e) =>
          e.type === 'item.completed' && e.item.turnId === turn2Id && e.item.text === 'New answer',
      ),
    ).toBe(true)
  })

  it('ignores late events from a stopped turn after HTTP abort reply starts the next turn', async () => {
    const mock = await startMockServer((req, res) => {
      const url = req.url ?? ''
      if (url.startsWith('/global/health')) return json(res, { healthy: true })
      if (req.method === 'POST' && (url === '/session' || url.startsWith('/session?'))) {
        return json(res, { id: 'sess-2', time: { created: 1000 } })
      }
      if (url.startsWith('/command')) return json(res, [])
      if (url.includes('/prompt_async')) {
        res.writeHead(204)
        res.end()
        return
      }
      if (url.includes('/abort')) {
        return json(res, true)
      }
      res.writeHead(404)
      res.end()
    })
    cleanups.push(() => mock.close())

    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    cleanups.push(() => adapter.dispose())
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))

    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'First prompt')
    await expect.poll(() => mock.requests.some((r) => r.url.includes('/prompt_async'))).toBe(true)

    // Turn 1 starts streaming message msg-a1 (parent msg-u1).
    mock.broadcast({
      type: 'message.updated',
      properties: {
        sessionID: 'sess-2',
        info: { id: 'msg-u1', role: 'user', sessionID: 'sess-2', time: { created: 1001 } },
      },
    })
    mock.broadcast({
      type: 'message.updated',
      properties: {
        sessionID: 'sess-2',
        info: {
          id: 'msg-a1',
          parentID: 'msg-u1',
          role: 'assistant',
          sessionID: 'sess-2',
          providerID: 'p',
          modelID: 'm',
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 1002 },
        },
      },
    })
    await expect.poll(() => events.some((e) => e.type === 'turn.started')).toBe(true)

    // HTTP abort finishes Turn 1 BEFORE SSE delivers old text / abort error / idle.
    await adapter.interrupt(thread.id)
    const turn2Id = await adapter.sendTurn(thread.id, 'Second prompt')

    // Now late events from Turn 1 arrive!
    mock.broadcast({
      type: 'message.part.updated',
      properties: {
        sessionID: 'sess-2',
        part: {
          id: 'prt-old',
          messageID: 'msg-a1',
          sessionID: 'sess-2',
          type: 'text',
          text: 'STALE OLD TEXT',
          time: { start: 1003 },
        },
      },
    })
    mock.broadcast({
      type: 'session.error',
      properties: {
        sessionID: 'sess-2',
        error: { name: 'MessageAbortedError', data: { message: 'Aborted' } },
      },
    })
    mock.broadcast({ type: 'session.idle', properties: { sessionID: 'sess-2' } })
    await new Promise((resolve) => setTimeout(resolve, 25))

    // Turn 2 must NOT have completed or received stale text!
    expect(events.some((e) => e.type === 'turn.completed' && e.turnId === turn2Id)).toBe(false)
    expect(
      events.some(
        (e) =>
          (e.type === 'item.delta' && e.textDelta.includes('STALE OLD TEXT')) ||
          (e.type === 'item.completed' && e.item.text?.includes('STALE OLD TEXT')),
      ),
    ).toBe(false)
  })

  it('cancels a cold Stop before promptAsync is sent when command listing is still pending', async () => {
    let releaseCommands: (() => void) | undefined
    const mock = await startMockServer((req, res) => {
      const url = req.url ?? ''
      if (url.startsWith('/global/health')) return json(res, { healthy: true })
      if (req.method === 'POST' && (url === '/session' || url.startsWith('/session?'))) {
        return json(res, { id: 'sess-3', time: { created: 1000 } })
      }
      if (url.startsWith('/command')) {
        releaseCommands = () => json(res, [])
        return
      }
      if (url.includes('/prompt_async')) {
        res.writeHead(204)
        res.end()
        return
      }
      if (url.includes('/abort')) return json(res, true)
      res.writeHead(404)
      res.end()
    })
    cleanups.push(() => mock.close())

    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    cleanups.push(() => adapter.dispose())
    const events: DomainEvent[] = []
    adapter.on('event', (event) => events.push(event))

    const thread = await adapter.startThread('/repo')
    const turnId = await adapter.sendTurn(thread.id, '/check something')
    await expect.poll(() => releaseCommands !== undefined).toBe(true)

    const interrupting = adapter.interrupt(thread.id)
    releaseCommands?.()
    await interrupting

    expect(mock.requests.some((r) => r.url.includes('/prompt_async'))).toBe(false)
    expect(events).toContainEqual({ type: 'turn.completed', turnId, status: 'interrupted' })
  })

  it('waits for an in-flight promptAsync before sending abort on a cold Stop', async () => {
    let releasePrompt: (() => void) | undefined
    const order: string[] = []
    const mock = await startMockServer((req, res) => {
      const url = req.url ?? ''
      if (url.startsWith('/global/health')) return json(res, { healthy: true })
      if (req.method === 'POST' && (url === '/session' || url.startsWith('/session?'))) {
        return json(res, { id: 'sess-4', time: { created: 1000 } })
      }
      if (url.includes('/prompt_async')) {
        order.push('prompt_start')
        releasePrompt = () => {
          order.push('prompt_done')
          res.writeHead(204)
          res.end()
        }
        return
      }
      if (url.includes('/abort')) {
        order.push('abort')
        return json(res, true)
      }
      res.writeHead(404)
      res.end()
    })
    cleanups.push(() => mock.close())

    const adapter = new OpenCodeAdapter({ baseUrl: mock.baseUrl })
    cleanups.push(() => adapter.dispose())

    const thread = await adapter.startThread('/repo')
    await adapter.sendTurn(thread.id, 'Regular prompt')
    await expect.poll(() => releasePrompt !== undefined).toBe(true)

    const interrupting = adapter.interrupt(thread.id)
    // Give microtasks a chance: abort MUST NOT fire before prompt_async finishes.
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(order).toEqual(['prompt_start'])

    releasePrompt?.()
    await interrupting
    expect(order).toEqual(['prompt_start', 'prompt_done', 'abort'])
  })

  it('surfaces v1 retry status and v2 session.retry.scheduled as a notice without ending the turn', () => {
    const mapper = new OpenCodeEventMapper('turn-1', 'stub/model')
    const now = 1_700_000_000_000
    expect(formatRetryNotice('mock rate limit 429', 1, now + 3_600_000, now)).toBe(
      'mock rate limit 429 — retrying in 1h (attempt 1)',
    )

    const retryEvents = mapper.translate({
      type: 'session.status',
      properties: {
        sessionID: 'sess-1',
        status: {
          type: 'retry',
          attempt: 1,
          message: 'mock rate limit 429',
          next: Date.now() + 3_600_000,
        },
      },
    })
    expect(retryEvents).toHaveLength(1)
    expect(retryEvents[0]).toMatchObject({
      type: 'item.started',
      item: {
        id: 'turn-1-retry',
        type: 'notice',
        status: 'started',
        text: expect.stringContaining('mock rate limit 429'),
      },
    })

    // Resuming assistant output closes the retry notice as completed.
    const resumed = mapper.translate({
      type: 'message.part.updated',
      properties: {
        part: {
          id: 'prt-1',
          messageID: 'msg-1',
          sessionID: 'sess-1',
          type: 'text',
          text: 'Recovered',
        },
      },
    })
    expect(resumed[0]).toMatchObject({
      type: 'item.completed',
      item: {
        id: 'turn-1-retry',
        type: 'notice',
        status: 'completed',
        text: 'mock rate limit 429. It answered on try 1.',
      },
    })

    // v2 session.retry.scheduled works the same way.
    const v2Mapper = new OpenCodeEventMapper('turn-2', 'stub/model')
    const v2Retry = v2Mapper.translate({
      type: 'session.retry.scheduled',
      data: { attempt: 2, message: 'Rate limit exceeded', delayMs: 120_000 },
    })
    expect(v2Retry[0]).toMatchObject({
      type: 'item.started',
      item: {
        id: 'turn-2-retry',
        type: 'notice',
        status: 'started',
        text: expect.stringContaining('Rate limit exceeded'),
      },
    })
    expect(v2Mapper.finish('completed', 'failed')).toContainEqual(
      expect.objectContaining({
        type: 'item.completed',
        item: expect.objectContaining({ id: 'turn-2-retry', type: 'notice', status: 'failed' }),
      }),
    )
  })
})
