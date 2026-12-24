import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { once } from 'node:events'
import http, { type IncomingMessage, type RequestListener } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  askHostControl,
  HostControlError,
  listenHostControl,
  type HostCommand,
} from './headless-control.js'

/** Modes do not exist on Windows, and links need rights a tester may not have. */
const posix = it.skipIf(process.platform === 'win32')

let folder: string
let file: string
const cleanups: Array<() => unknown> = []

beforeEach(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'headless-control-'))
  file = path.join(folder, 'control.json')
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  rmSync(folder, { recursive: true, force: true })
})

async function host(command: (command: HostCommand) => Promise<string> = async () => 'done') {
  const close = await listenHostControl(folder, command)
  cleanups.push(close)
  return close
}

/** Some other program on this computer. */
async function program(answer: RequestListener): Promise<number> {
  const server = http.createServer(answer)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanups.push(() => {
    server.close()
    server.closeAllConnections()
  })
  return (server.address() as AddressInfo).port
}

const control = () => JSON.parse(readFileSync(file, 'utf8')) as { port: number; secret: string }
const ask = (command: HostCommand = { op: 'status' }) => askHostControl(folder, command)

/** What the terminal sends to the running host, caught before it gets there. */
async function caught(command: HostCommand | object) {
  const running = readFileSync(file, 'utf8')
  let body = ''
  let authorization = ''
  const port = await program((request, response) => {
    authorization = String(request.headers.authorization)
    request.on('data', (chunk) => (body += String(chunk)))
    request.on('end', () => response.end())
  })
  writeFileSync(file, JSON.stringify({ ...JSON.parse(running), port }))
  await expect(ask(command as HostCommand)).rejects.toThrow(/not running/)
  writeFileSync(file, running)
  return { body, headers: { authorization } }
}

async function raw(options: http.RequestOptions, body = ''): Promise<IncomingMessage> {
  const request = http.request({
    host: '127.0.0.1',
    port: control().port,
    method: 'POST',
    agent: false,
    ...options,
  })
  request.end(body)
  const [response] = (await once(request, 'response')) as [IncomingMessage]
  response.resume()
  return response
}

describe('host control', () => {
  it('passes each command on and brings the answer back', async () => {
    const command = vi.fn(async (given: HostCommand) => `ran ${given.op} – fertig\n`)
    await host(command)
    const commands: HostCommand[] = [
      { op: 'status' },
      { op: 'invite' },
      { op: 'revoke', id: 'büro-1' },
      { op: 'stop' },
    ]
    for (const given of commands) expect(await ask(given)).toBe(`ran ${given.op} – fertig\n`)
    expect(command.mock.calls.map(([given]) => given)).toEqual(commands)
  })

  it('keeps a private file with a new secret only while it runs', async () => {
    const close = await host()
    const first = control()
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    await close()
    expect(readdirSync(folder)).toEqual([])
    await expect(ask()).rejects.toThrow(HostControlError)
    await expect(ask()).rejects.toThrow(/not running/)

    await host()
    expect(control().secret).not.toBe(first.secret)
    // Closing the first one again must not take the file of the second.
    await close()
    expect(await ask()).toBe('done')
  })

  it('answers stop before it closes', async () => {
    let closed: Promise<void> | undefined
    const close = await host(async () => {
      setImmediate(() => (closed = close()))
      return 'Stopping.'
    })
    expect(await ask({ op: 'stop' })).toBe('Stopping.')
    await closed
    await expect(ask()).rejects.toThrow(/not running/)
  })

  it('closes although a client is silent and a command never ends', async () => {
    let began = () => {}
    const running = new Promise<void>((resolve) => (began = resolve))
    const close = await host(() => {
      began()
      return new Promise(() => undefined)
    })
    const silent = connect(control().port, '127.0.0.1')
    cleanups.push(() => silent.destroy())
    silent.on('error', () => undefined)
    await once(silent, 'connect')
    const asked = expect(ask()).rejects.toThrow('The host did not answer. Try again.')
    await running
    await close()
    await asked
  })
})

describe('what a crashed host left', () => {
  it('reads as no host, and the next one replaces it', async () => {
    const close = await host()
    const left = readFileSync(file, 'utf8')
    await close()
    writeFileSync(file, left, { mode: 0o600 })
    await expect(ask()).rejects.toThrow(/not running/)
    await host()
    expect(await ask()).toBe('done')
    expect(readFileSync(file, 'utf8')).not.toBe(left)
  })

  it.each(['', 'private words', '{}', '{"port":80,"secret":"short"}', ' '.repeat(2_000)])(
    'reads as no host when damaged: %j',
    async (text) => {
      writeFileSync(file, text, { mode: 0o600 })
      await expect(ask()).rejects.toThrow(/^(?!.*private words).*not running/)
    },
  )

  it('never lets another program on its port answer, or see the secret', async () => {
    await host()
    const seen: string[] = []
    const port = await program((request, response) => {
      seen.push(JSON.stringify([request.url, request.headers]))
      response.setHeader('x-host-proof', String(request.headers.authorization).slice(-43))
      response.end('an invite of its own')
    })
    const { secret } = control()
    writeFileSync(file, JSON.stringify({ port, secret }))
    await expect(ask({ op: 'invite' })).rejects.toThrow(/not running/)
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toContain(secret)
  })

  it('never leads elsewhere', async () => {
    await host()
    const elsewhere = vi.fn<RequestListener>((_request, response) => void response.end())
    const target = await program(elsewhere)
    const port = await program((_request, response) =>
      response.writeHead(307, { location: `http://127.0.0.1:${target}/` }).end(),
    )
    writeFileSync(file, JSON.stringify({ ...control(), port }))
    await expect(ask()).rejects.toThrow(/not running/)
    expect(elsewhere).not.toHaveBeenCalled()
  })

  posix('is not used when others can open it or it is a link', async () => {
    await host()
    chmodSync(file, 0o640)
    await expect(ask()).rejects.toThrow(/not running/)
    chmodSync(file, 0o600)
    expect(await ask()).toBe('done')
    const moved = path.join(folder, 'moved.json')
    renameSync(file, moved)
    symlinkSync(moved, file)
    await expect(ask()).rejects.toThrow(/not running/)

    // A start replaces the link itself, and leaves what it leads to.
    const before = readFileSync(moved, 'utf8')
    await host()
    expect(await ask()).toBe('done')
    expect(readFileSync(moved, 'utf8')).toBe(before)
  })
})

describe('the way to the host', () => {
  it('goes past a proxy that is set for the process', async () => {
    const proxy = vi.fn<RequestListener>((_request, response) => void response.end())
    const port = await program(proxy)
    const shared = http.globalAgent
    http.globalAgent = new http.Agent({ proxyEnv: { HTTP_PROXY: `http://127.0.0.1:${port}` } })
    cleanups.push(() => (http.globalAgent = shared))
    await host()
    expect(await ask()).toBe('done')
    expect(proxy).not.toHaveBeenCalled()
  })

  it.each([
    ['never answers', () => undefined],
    ['never ends its answer', (_request, response) => void response.write('a')],
  ] satisfies Array<[string, RequestListener]>)('gives up when it %s', async (_what, answer) => {
    await host()
    const port = await program(answer)
    writeFileSync(file, JSON.stringify({ ...control(), port }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const asked = expect(ask()).rejects.toThrow('The host did not answer. Try again.')
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0))
    await new Promise((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(15_000)
    await asked
  })

  it('does not take an endless answer', async () => {
    await host(async () => 'a'.repeat(65 * 1_024))
    await expect(ask()).rejects.toThrow('The host did not answer. Try again.')
  })
})

describe('what the host refuses', () => {
  it('is every browser page, even with a command that is proven', async () => {
    const command = vi.fn(async () => 'done')
    await host(command)
    const { headers, body } = await caught({ op: 'invite' })
    for (const origin of ['null', '', 'file://', `http://127.0.0.1:${control().port}`]) {
      for (const method of ['POST', 'GET', 'OPTIONS']) {
        const response = await raw({ method, headers: { ...headers, origin } }, body)
        expect(response.statusCode).toBe(403)
        expect(Object.keys(response.headers).join()).not.toMatch(/access-control|x-host-proof/)
      }
    }
    expect(command).not.toHaveBeenCalled()
    // The same without an origin is good, so the origin was the reason.
    expect((await raw({ headers }, body)).statusCode).toBe(200)
  })

  it('is anything without a proof for exactly that command', async () => {
    const command = vi.fn(async () => 'done')
    await host(command)
    const { headers, body } = await caught({ op: 'status' })
    const status = async (options: http.RequestOptions, text = body) =>
      (await raw(options, text)).statusCode
    expect(await status({})).toBe(401)
    expect(await status({ headers: { authorization: `Bearer ${control().secret}` } })).toBe(401)
    expect(await status({ headers }, '{"op":"stop"}')).toBe(401)
    const other = headers.authorization.replace(/.$/, (last) => (last === 'A' ? 'Q' : 'A'))
    expect(await status({ headers: { authorization: other } })).toBe(401)
    expect(await status({ headers, method: 'GET' })).toBe(404)
    expect(await status({ headers, path: '/status' })).toBe(404)
    expect(command).not.toHaveBeenCalled()
  })

  it('is a command it does not know, or one that is too long', async () => {
    const command = vi.fn(async () => 'done')
    await host(command)
    for (const given of [{ op: 'run' }, { op: 'revoke' }, { op: 'revoke', id: '' }])
      await expect(ask(given as HostCommand)).rejects.toThrow('The host could not do this.')
    await expect(ask({ op: 'revoke', id: 'a'.repeat(2_000) })).rejects.toThrow(HostControlError)
    expect(command).not.toHaveBeenCalled()
  })

  it('and a failure say nothing about the reason', async () => {
    const levels = ['debug', 'error', 'info', 'log', 'warn'] as const
    const logs = levels.map((level) => vi.spyOn(console, level))
    const writes = [vi.spyOn(process.stdout, 'write'), vi.spyOn(process.stderr, 'write')]
    await host(async () => {
      throw new Error(`secret code in ${folder}`)
    })
    const error = await ask({ op: 'invite' }).catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(HostControlError)
    expect(error).toMatchObject({ message: 'The host could not do this.' })
    expect((error as Error).cause).toBeUndefined()
    for (const spy of [...logs, ...writes]) expect(spy).not.toHaveBeenCalled()
  })
})
