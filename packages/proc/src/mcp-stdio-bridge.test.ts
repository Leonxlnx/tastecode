import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { createServer, type Server } from 'node:http'
import { createInterface } from 'node:readline'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHttpMcpBridgeLaunch } from './mcp-stdio-bridge.js'

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        }),
    ),
  )
})

async function listen(
  handler: Parameters<typeof createServer>[0],
): Promise<{ url: string; server: Server }> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host: '127.0.0.1', port: 0 }, () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('server did not bind')
  return { url: `http://127.0.0.1:${address.port}/mcp`, server }
}

describe('createHttpMcpBridgeLaunch', () => {
  it('bridges stdio JSON-RPC to HTTP with headers only in env, never on disk or argv', async () => {
    const secret = 'Bearer bridge-test-secret-token'
    const seen: Array<{ method?: string; auth?: string }> = []
    const { url } = await listen((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk.toString()
      })
      req.on('end', () => {
        const parsed = JSON.parse(body) as { id?: number; method?: string }
        seen.push({ method: parsed.method, auth: req.headers.authorization })
        if (parsed.id === undefined) {
          res.writeHead(202).end()
          return
        }
        if (parsed.method === 'fail') {
          res.writeHead(500).end('boom')
          return
        }
        if (parsed.method === 'sse') {
          res
            .writeHead(200, { 'content-type': 'text/event-stream' })
            .end(
              `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { ok: 'sse' } })}\n\n`,
            )
          return
        }
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id, result: { method: parsed.method } }))
      })
    })

    const launch = createHttpMcpBridgeLaunch({ url, headers: { Authorization: secret } })
    expect(launch.args.join(' ')).not.toContain(secret)
    expect(launch.args.join(' ')).not.toContain(url)
    expect(readFileSync(launch.args[0]!, 'utf8')).not.toContain(secret)
    expect(launch.env['ELECTRON_RUN_AS_NODE']).toBe('1')

    const child = spawn(launch.command, launch.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...launch.env },
    })
    const answers: Array<Record<string, unknown>> = []
    let buffer = ''
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let newline: number
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line) answers.push(JSON.parse(line) as Record<string, unknown>)
      }
    })

    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })}\n`)
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    )
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'sse' })}\n`)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'fail' })}\n`)

    for (let attempt = 0; attempt < 200 && answers.length < 3; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
    child.stdin.end()
    await new Promise<void>((resolve) => child.once('close', () => resolve()))

    expect(seen).toEqual([
      { method: 'initialize', auth: secret },
      { method: 'notifications/initialized', auth: secret },
      { method: 'sse', auth: secret },
      { method: 'fail', auth: secret },
    ])
    expect(answers).toEqual(
      expect.arrayContaining([
        { jsonrpc: '2.0', id: 1, result: { method: 'initialize' } },
        { jsonrpc: '2.0', id: 2, result: { ok: 'sse' } },
        { jsonrpc: '2.0', id: 3, error: { code: -32603, message: 'HTTP 500' } },
      ]),
    )
  })
})

describe('a server with sessions', () => {
  /** Answers like the official SDK's stateful transport: 400 without the id, 404 for an old one. */
  async function sessionServer(answerAs: 'json' | 'sse') {
    const seen: Array<{ method: string; session?: string; version?: string }> = []
    let session = 0
    let initializeWhileDown: number | 'dropped' | undefined
    const { url } = await listen((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk.toString()))
      req.on('end', () => {
        const message = JSON.parse(body) as { id?: number; method: string }
        const sent = req.headers['mcp-session-id'] as string | undefined
        const version = req.headers['mcp-protocol-version'] as string | undefined
        seen.push({
          method: message.method,
          ...(sent ? { session: sent } : {}),
          ...(version ? { version } : {}),
        })
        if (initializeWhileDown !== undefined) {
          if (message.method !== 'initialize') return void res.writeHead(404).end()
          if (initializeWhileDown === 'dropped') return void res.destroy()
          return void res.writeHead(initializeWhileDown).end()
        }
        if (message.method === 'initialize') session += 1
        else if (sent !== `session-${session}`) return void res.writeHead(sent ? 404 : 400).end()
        if (message.id === undefined) return void res.writeHead(202).end()
        const answer = JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result:
            message.method === 'initialize'
              ? { protocolVersion: '2025-11-25' }
              : { tools: [`from session-${session}`] },
        })
        // Slow enough that whatever was sent right behind it is waiting by now.
        setTimeout(
          () => {
            res.writeHead(200, {
              'content-type': answerAs === 'sse' ? 'text/event-stream' : 'application/json',
              'mcp-session-id': `session-${session}`,
            })
            res.end(answerAs === 'sse' ? `event: message\ndata: ${answer}\n\n` : answer)
          },
          message.method === 'initialize' ? 100 : 0,
        )
      })
    })
    return {
      url,
      seen,
      restart: () => (session += 1),
      /** Knows no session, and answers `initialize` this way, until it is up again. */
      goDown: (initialize: number | 'dropped') => (initializeWhileDown = initialize),
      comeBack: () => (initializeWhileDown = undefined),
    }
  }

  function bridge(url: string) {
    const launch = createHttpMcpBridgeLaunch({ url })
    const child = spawn(launch.command, launch.args, {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, ...launch.env },
    })
    const answers = new Map<number, unknown>()
    createInterface({ input: child.stdout }).on('line', (line) => {
      const message = JSON.parse(line) as { id: number; result?: unknown; error?: unknown }
      answers.set(message.id, message.result ?? message.error)
    })
    return {
      send: (...messages: object[]) =>
        child.stdin.write(
          messages.map((one) => `${JSON.stringify({ jsonrpc: '2.0', ...one })}\n`).join(''),
        ),
      answer: (id: number) =>
        vi.waitFor(
          () => {
            if (!answers.has(id)) throw new Error(`no answer to ${id}`)
            return answers.get(id)
          },
          { timeout: 20_000 },
        ),
      close: async () => {
        child.stdin.end()
        await new Promise<void>((resolve) => child.once('close', () => resolve()))
      },
    }
  }

  it.each(['json', 'sse'] as const)(
    'names the session and the agreed version on every request after initialize (%s)',
    async (answerAs) => {
      const { url, seen } = await sessionServer(answerAs)
      const client = bridge(url)
      client.send(
        { id: 1, method: 'initialize' },
        { method: 'notifications/initialized' },
        { id: 2, method: 'tools/list' },
      )
      expect(await client.answer(2)).toEqual({ tools: ['from session-1'] })
      await client.close()
      const named = { session: 'session-1', version: '2025-11-25' }
      expect(seen[0]).toEqual({ method: 'initialize' })
      expect(seen.slice(1)).toHaveLength(2)
      expect(seen.slice(1)).toEqual(
        expect.arrayContaining([
          { method: 'notifications/initialized', ...named },
          { method: 'tools/list', ...named },
        ]),
      )
    },
  )

  it('opens a new session once when the server no longer knows this one', async () => {
    const { url, seen, restart } = await sessionServer('json')
    const client = bridge(url)
    client.send({ id: 1, method: 'initialize' }, { id: 2, method: 'tools/list' })
    await client.answer(2)
    restart()
    client.send({ id: 3, method: 'tools/list' }, { id: 4, method: 'tools/list' })
    expect(await client.answer(3)).toEqual({ tools: ['from session-3'] })
    expect(await client.answer(4)).toEqual({ tools: ['from session-3'] })
    await client.close()
    expect(seen.filter(({ method }) => method === 'initialize')).toHaveLength(2)
  })

  it.each([404, 503, 'dropped'] as const)(
    'opens a new session once the server is back when it could not at first (initialize: %s)',
    async (initialize) => {
      const { url, seen, restart, goDown, comeBack } = await sessionServer('json')
      const client = bridge(url)
      client.send({ id: 1, method: 'initialize' }, { id: 2, method: 'tools/list' })
      await client.answer(2)
      restart()
      goDown(initialize)
      client.send({ id: 3, method: 'tools/list' })
      expect(await client.answer(3)).toEqual({ code: -32603, message: 'HTTP 404' })
      client.send({ id: 4, method: 'tools/list' })
      expect(await client.answer(4)).toEqual({ code: -32603, message: 'HTTP 404' })
      comeBack()
      client.send({ id: 5, method: 'tools/list' }, { id: 6, method: 'tools/list' })
      expect(await client.answer(5)).toEqual({ tools: ['from session-3'] })
      expect(await client.answer(6)).toEqual({ tools: ['from session-3'] })
      await client.close()
      // The client's own, one for each request while it was down, and the one that worked.
      expect(seen.filter(({ method }) => method === 'initialize')).toHaveLength(4)
    },
  )
})

describe('bridge script on disk', () => {
  it('is written again when a temp cleaner removed it while the app kept running', () => {
    const script = createHttpMcpBridgeLaunch({ url: 'http://127.0.0.1:1/mcp' }).args[0]!
    rmSync(script, { force: true })
    const again = createHttpMcpBridgeLaunch({ url: 'http://127.0.0.1:1/mcp' }).args[0]!
    expect(again).toBe(script)
    expect(existsSync(again)).toBe(true)
  })

  it('is written again when its whole temp folder was removed', () => {
    const script = createHttpMcpBridgeLaunch({ url: 'http://127.0.0.1:1/mcp' }).args[0]!
    rmSync(path.dirname(script), { recursive: true, force: true })
    const again = createHttpMcpBridgeLaunch({ url: 'http://127.0.0.1:1/mcp' }).args[0]!
    expect(readFileSync(again, 'utf8')).toContain('readline')
  })
})
