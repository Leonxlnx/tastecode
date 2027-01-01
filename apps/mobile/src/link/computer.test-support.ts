/// <reference types="node" />
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { vi } from 'vitest'
import { onlyStandIns } from './only-stand-ins.test-support'

/**
 * The two ends of the phone link in one process: the computer's whole server over a throwaway
 * data folder, with a stand-in for an agent's program and no way to any real one, and the phone app's own state over a
 * stand-in for its native link (modules/tastecode-link, Swift). Everything stays on loopback
 * and the keys stay in memory; the networks a phone is on are a list of addresses here.
 */
const server = path.join(import.meta.dirname, '../../../server')
export const available = existsSync(path.join(server, 'node_modules', 'ws'))
const fromServer = <T>(file: string) =>
  import(/* @vite-ignore */ pathToFileURL(path.join(server, 'src', file)).href) as Promise<T>

/* ---------- The computer ---------- */

/** Answers an agent's protocol over its own process. What it is told decides what it does. */
const AGENT = `
import readline from 'node:readline'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
let asked = 0, sessions = 0, answer
const waiting = new Map()
const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }]
const ask = (method, params) => new Promise((resolve) => { answer = resolve; send({ id: 'ask-' + ++asked, method, params }) })
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (!method) return void answer?.(result)
  const update = (update) => send({ method: 'session/update', params: { sessionId: params.sessionId, update } })
  const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  const over = (stopReason = 'end_turn') => send({ id, result: { stopReason } })
  if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentInfo: { name: 'stand-in', version: '1.0.0' }, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } })
  if (method === 'session/new') return send({ id, result: { sessionId: 'session-' + ++sessions + '-' + process.pid } })
  if (method === 'session/load') return send({ id, result: {} })
  if (method === 'session/cancel') return void (waiting.get(params.sessionId)?.(), waiting.delete(params.sessionId))
  if (method !== 'session/prompt') return id === undefined ? undefined : send({ id, error: { code: -32601, message: 'no such method' } })
  const text = params.prompt.filter((part) => part.type === 'text').map((part) => part.text).join('\\n').split('\\n').at(-1)
  appendFileSync(path.join(process.env.STANDIN_DIR, 'heard.txt'), text + '\\n')
  const [word, count] = text.split(' ')
  if (word === 'count') {
    for (let at = 1; at <= Number(count); at += 1) { say('n' + at + ' '); await new Promise((resolve) => setTimeout(resolve, 8)) }
    return over()
  }
  if (word === 'run') {
    const call = { toolCallId: 'call-' + ++asked, title: 'npm test', kind: 'execute', rawInput: { command: 'npm test' } }
    update({ sessionUpdate: 'tool_call', status: 'pending', ...call })
    const { outcome } = await ask('session/request_permission', { sessionId: params.sessionId, toolCall: call, options })
    update({ sessionUpdate: 'tool_call_update', toolCallId: call.toolCallId, status: outcome?.optionId === 'yes' ? 'completed' : 'failed' })
    say(outcome?.optionId === 'yes' ? 'Ran it.' : 'Left alone.')
    return over()
  }
  if (word === 'ask') {
    const reply = await ask('elicitation/create', { sessionId: params.sessionId, mode: 'form', message: 'Which colour?',
      requestedSchema: { type: 'object', properties: { colour: { type: 'string', title: 'Colour', enum: ['red', 'blue'] } }, required: ['colour'] } })
    say('You said ' + reply?.content?.colour)
    return over()
  }
  if (word === 'wait') { say('Working'); await new Promise((resolve) => waiting.set(params.sessionId, resolve)); return over('cancelled') }
  if (word === 'look') { say(params.prompt.filter((part) => part.type === 'image').length + ' picture'); return over() }
  say('Heard ' + text)
  over()
})
`

const secrets = new Map<string, string>()
export const credentials = {
  optionalCredential: (reference: string) => secrets.get(reference),
  eraseCredential: (reference: string) => secrets.delete(reference),
  readCredential: (reference: string) => {
    const value = secrets.get(reference)
    if (value === undefined) throw new Error('missing')
    return value
  },
  writeCredential: (reference: string, value: string) => secrets.set(reference, value),
  hasCredential: (reference: string) => secrets.has(reference),
  removeCredential: (reference: string) => secrets.delete(reference),
}

const root = mkdtempSync(path.join(os.tmpdir(), 'phone-computer-'))
/** The computer's folder for this run, with the one project its chats are in. */
export const project = path.join(root, 'project')
export const heard = () =>
  existsSync(path.join(root, 'heard.txt'))
    ? readFileSync(path.join(root, 'heard.txt'), 'utf8').trim().split('\n')
    : []

/** Nothing of this computer's own home, agents or settings is found from here on. */
function isolate(): void {
  const bin = path.join(root, 'bin')
  for (const folder of [bin, project, path.join(root, 'home')]) mkdirSync(folder)
  writeFileSync(path.join(bin, 'agent.mjs'), AGENT)
  const command = `"${process.execPath}"`
  if (process.platform === 'win32')
    writeFileSync(path.join(bin, 'kiro-cli.cmd'), `@${command} "%~dp0agent.mjs" %*\r\n`)
  else
    writeFileSync(
      path.join(bin, 'kiro-cli'),
      `#!/bin/sh\nexec ${command} "${path.join(bin, 'agent.mjs')}" "$@"\n`,
      { mode: 0o755 },
    )
  // Only what the system itself needs stays: no variable leads to a program, a folder or a key.
  const kept =
    /^(?:SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|TEMP|TMP|TMPDIR|OS|LANG|VITEST.*|NODE_ENV|TZ)$/i
  for (const key of Object.keys(process.env)) if (!kept.test(key)) delete process.env[key]
  const windows = process.env['SystemRoot']
  const system = windows ? [path.join(windows, 'System32'), windows] : ['/usr/bin', '/bin']
  const git = gitFolder ? [gitFolder] : []
  Object.assign(process.env, {
    PATH: [bin, ...git, ...system].join(path.delimiter),
    HOME: path.join(root, 'home'),
    USERPROFILE: path.join(root, 'home'),
    APPDATA: path.join(root, 'home', 'roaming'),
    LOCALAPPDATA: path.join(root, 'home', 'local'),
    HARNESS_DATA_DIR: path.join(root, 'data'),
    HARNESS_PHONE_HOST: '127.0.0.1',
    HARNESS_PHONE_PORT: '0',
    STANDIN_DIR: root,
  })
}
// Before anything of the server is loaded, so that nothing of it holds the real ones.
const gitFolder = (process.env['PATH'] ?? process.env['Path'] ?? '')
  .split(path.delimiter)
  .find(
    (folder) =>
      folder && existsSync(path.join(folder, process.platform === 'win32' ? 'git.exe' : 'git')),
  )
if (available) isolate()
/** What was started and what was refused: nothing but the stand-ins may run in this process. */
export const programs = available ? onlyStandIns(root) : { refused: [], started: [] }
/** The names of the secrets the computer keeps; in the real app they are in the system's store. */
export const kept = () => [...secrets.keys()]

type Networks = { home?: boolean; tailscale?: boolean }
export const HOME_ADDRESS = '192.168.50.10'
export const TAILSCALE_ADDRESS = '100.101.102.103'

/** What the computer's own networks are, as its system would list them. */
export function plug({ home = true, tailscale = false }: Networks): void {
  const entry = (address: string, netmask: string) => [
    { address, netmask, family: 'IPv4', internal: false, mac: '', cidr: null } as const,
  ]
  vi.spyOn(os, 'networkInterfaces').mockReturnValue({
    ...(home ? { 'Wi-Fi': entry(HOME_ADDRESS, '255.255.255.0') } : {}),
    ...(tailscale ? { Tailscale: entry(TAILSCALE_ADDRESS, '255.255.255.255') } : {}),
  })
}

type Reply = { result?: never; error?: { message: string } }
export type Computer = Awaited<ReturnType<typeof startComputer>>

export async function startComputer() {
  plug({})
  const { takeEdition } = await fromServer<{ takeEdition(env: object): void }>(
    'provider-edition.js',
  )
  takeEdition({ HARNESS_EDITION: 'dev' })
  const { startServer } = await fromServer<{
    startServer(options: object): {
      close(): Promise<void>
      once(event: string, listener: () => void): void
      address(): { port: number }
    }
  }>('server.js')
  const WebSocket = webSocket()
  // The port is only told by the server itself: another test could hold a guessed one.
  const { createServer } = await import('node:net')
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address() as { port: number }
  await new Promise((resolve) => probe.close(resolve))
  const running = startServer({ port, instanceToken: 'window' })
  // The app's own window, which alone may turn phone access on.
  let window: import('ws').WebSocket
  for (;;) {
    window = new WebSocket(`ws://127.0.0.1:${port}`, ['tastecode', 'tastecode.window'], {
      origin: 'file://',
    })
    const opened = await new Promise((resolve) => {
      window.once('open', () => resolve(true))
      window.once('error', () => resolve(false))
    })
    if (opened) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const answers = new Map<string, (reply: Reply) => void>()
  const said: Array<{ channel: string; data: never }> = []
  window.on('message', (data: Buffer) => {
    const message = JSON.parse(String(data))
    if (message.id) answers.get(message.id)?.(message)
    else said.push(message)
  })
  let asked = 0
  const request = (method: string, params: object = {}) =>
    new Promise<never>((resolve, reject) => {
      const id = String((asked += 1))
      answers.set(id, ({ result, error }) =>
        error ? reject(new Error(error.message)) : resolve(result as never),
      )
      window.send(JSON.stringify({ id, method, params }))
    })
  await request('projects.add', { path: project })
  return {
    request,
    /** Everything pushed to the computer's own window so far. */
    said,
    pairingLink: async () =>
      ((await request('phone.startPairing')) as { pairing: { uri: string } }).pairing.uri,
    close: async () => {
      window.terminate()
      await running.close()
    },
  }
}

export function cleanUp(): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}

/* ---------- The phone ---------- */

const webSocket = () =>
  (createRequire(path.join(server, 'package.json'))('ws') as typeof import('ws')).WebSocket

const KEYS = [
  'id', 'type', 'threadId', 'turnId', 'itemId', 'createdAt', 'updatedAt', 'status',
  'provider', 'title', 'running', 'event', 'seq', 'item', 'text', 'role', 'name',
  'attachments', 'path', 'model', 'pinned', 'unread', 'agent', 'accountId', 'data',
  'channel', 'sequence', 'result', 'events', 'projectId', 'connectionId',
].map((key) => Buffer.from(`"${key}":`)) // prettier-ignore

/** `PhoneParts` of LinkClient.swift. */
class Parts {
  #bytes: Buffer[] = []
  #deflated: Buffer[] | undefined
  append(raw: Buffer): string | undefined {
    const flags = raw[1]!
    const rest = raw.subarray(2)
    if (flags & 4) {
      this.#deflated ??= []
      this.#deflated.push(rest)
      if (!(flags & 1)) return undefined
      const whole = Buffer.concat(this.#deflated)
      this.#deflated = undefined
      const text = inflateRawSync(whole.subarray(8, 8 + whole.readUInt32BE(4)))
      if (text.length !== whole.readUInt32BE(0)) throw new Error('length')
      return text.toString()
    }
    this.#bytes.push(
      flags & 2
        ? Buffer.concat([...rest].map((byte) => (byte <= 31 ? KEYS[byte - 1]! : Buffer.of(byte))))
        : rest,
    )
    if (!(flags & 1)) return undefined
    const text = Buffer.concat(this.#bytes).toString()
    this.#bytes = []
    return text
  }
}

type Listener = (event: never) => void
type ConnectOptions = { key: string; hosts: string[]; port: number; hello: string }
const STAGGER_MS = 180

/** The phone's native link, on networks that are a list of the addresses it gets through to. */
export async function createNative(name: string) {
  const { NoiseInitiator, generateNoiseKeyPair } =
    await fromServer<typeof import('../../../server/src/phone-noise')>('phone-noise.js')
  const WebSocket = webSocket()
  const staticKey = generateNoiseKeyPair()
  const listeners = new Map<string, Set<Listener>>()
  const emit = (event: string, data: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(data as never)
  }
  type Route = {
    close(): void
    drop(): void
    freeze(on: boolean): void
    send(frame: string): boolean
    cancel(id: string): void
    host: () => string | undefined
  }
  const routes = new Map<number, Route>()
  let serial = 0
  let active = 0
  let pairing: string | null = null
  const reach = new Set([HOME_ADDRESS])
  const preferences = new Map<string, string>()
  /** What the phone hands its link just before it is dropped. */
  let onSend: ((frame: string) => 'cut-before' | 'cut-after' | undefined) | undefined

  function start(options: ConnectOptions): number {
    const attempt = (serial += 1)
    type Session = ReturnType<InstanceType<typeof NoiseInitiator>['readMessage2']>['session']
    let won: { socket: import('ws').WebSocket; session: Session; host: string } | undefined
    let frozen = false
    const sockets = new Set<import('ws').WebSocket>()
    const timers: Array<ReturnType<typeof setTimeout>> = []
    let left = options.hosts.length
    let over = false
    const failures: string[] = []
    const end = (state: 'failed' | 'closed', code: string) => {
      if (over) return
      over = true
      timers.forEach(clearTimeout)
      for (const socket of sockets) socket.terminate()
      queueMicrotask(() => emit('onLinkState', { attempt, state, error: code, code }))
    }
    const fail = (code: string) => {
      failures.push(code)
      left -= 1
      if (left === 0 && !won) end('failed', failures.find((one) => one !== 'unreachable') ?? code)
    }
    const connect = (host: string) => {
      if (over || won) return
      if (!reach.has(host)) return fail('unreachable')
      const socket = new WebSocket(`ws://127.0.0.1:${options.port}/link`)
      sockets.add(socket)
      const initiator = new NoiseInitiator({
        staticKey,
        remoteStaticKey: Buffer.from(options.key, 'base64url'),
      })
      let session: Session | undefined
      const parts = new Parts()
      socket.on('open', () => socket.send(initiator.writeMessage1(Buffer.alloc(0))))
      socket.on('error', () => {})
      socket.on('close', () => (won?.socket === socket ? end('closed', 'closed') : fail('refused')))
      socket.on('message', (data: Buffer) => {
        if (over || frozen || (won && won.socket !== socket)) return
        if (!session) {
          ;({ session } = initiator.readMessage2(data))
          return void socket.send(session.send.encrypt(Buffer.from(options.hello)))
        }
        const raw = session.receive.decrypt(data)
        if (!won) {
          const answer = JSON.parse(raw.toString())
          if (!answer.ok) return end('failed', answer.error)
          won = { socket, session, host }
          for (const other of sockets) if (other !== socket) other.terminate()
          emit('onLinkState', { attempt, state: 'open', host, rtt: 1, ...answer })
          return
        }
        if (raw.length === 1 && raw[0] === 254) return
        if (raw[0] !== 255) return emit('onLinkFrames', { attempt, frames: [raw.toString()] })
        const frame = parts.append(raw)
        socket.send(session.send.encrypt(Buffer.of(255)))
        if (frame !== undefined) emit('onLinkFrames', { attempt, frames: [frame] })
      })
    }
    options.hosts.forEach((host, index) =>
      timers.push(setTimeout(() => connect(host), index * STAGGER_MS)),
    )
    routes.set(attempt, {
      close: () => {
        over = true
        timers.forEach(clearTimeout)
        for (const socket of sockets) socket.terminate()
      },
      drop: () => end('closed', 'closed'),
      freeze: (on) => {
        frozen = on
      },
      host: () => won?.host,
      cancel: (id) => {
        if (won)
          won.socket.send(
            won.session.send.encrypt(Buffer.concat([Buffer.of(254), Buffer.from(id)])),
          )
      },
      send: (frame) => {
        if (!won || over) return false
        if (frozen) return true
        const what = onSend?.(frame)
        if (what === 'cut-before') {
          end('closed', 'closed')
          return true
        }
        const { socket, session } = won
        socket.send(session.send.encrypt(Buffer.from(frame)), () => {
          if (what === 'cut-after') setTimeout(() => end('closed', 'closed'), 30)
        })
        if (what === 'cut-after') frozen = true
        return true
      },
    })
    return attempt
  }

  const closeAll = () => {
    for (const route of routes.values()) route.close()
    routes.clear()
    active = 0
  }
  return {
    name,
    reach,
    /** The line is gone, as out of a tunnel's end. */
    drop: () => routes.get(active)?.drop(),
    /** Neither side hears the other, and neither is told. */
    freeze: (on: boolean) => routes.get(active)?.freeze(on),
    host: () => routes.get(active)?.host(),
    onSend: (listener: typeof onSend) => {
      onSend = listener
    },
    path: (event: object) => emit('onPathChange', { satisfied: true, expensive: false, ...event }),
    attempts: () => serial,
    module: {
      addListener: (event: string, listener: Listener) => {
        const set = listeners.get(event) ?? new Set()
        listeners.set(event, set.add(listener))
        return { remove: () => set.delete(listener) }
      },
      deviceKey: () => staticKey.publicKey.toString('base64url'),
      readPairing: () => pairing,
      writePairing: (json: string) => {
        pairing = json
      },
      forgetPairing: () => {
        pairing = null
        closeAll()
      },
      connect: (options: ConnectOptions) => {
        closeAll()
        return (active = start(options))
      },
      prepareRoute: start,
      useRoute: (id: number) => {
        if (!routes.has(id)) return false
        active = id
        return true
      },
      retireRoute: (id: number) => {
        routes.get(id)?.close()
        routes.delete(id)
      },
      send: (frame: string) => routes.get(active)?.send(frame) ?? false,
      cancelRead: (route: number, id: string) => routes.get(route)?.cancel(id),
      backgroundGrace: () => {},
      close: closeAll,
      readPreference: (key: string) => preferences.get(key) ?? null,
      writePreference: (key: string, value: string | null) =>
        value === null ? preferences.delete(key) : preferences.set(key, value),
    },
  }
}

/** A phone of its own: the app's modules are loaded anew over a link of their own. */
export async function createPhone(name: string) {
  const native = await createNative(name)
  const appState = new Set<(state: string) => void>()
  vi.resetModules()
  delete (globalThis as { __tastecode?: unknown }).__tastecode
  vi.doMock('react-native', () => ({
    Alert: { alert: () => {}, prompt: () => {} },
    Platform: { OS: 'ios' },
    AppState: {
      currentState: 'active',
      addEventListener: (_: string, listener: (state: string) => void) => {
        appState.add(listener)
        return { remove: () => appState.delete(listener) }
      },
    },
  }))
  vi.doMock('expo-device', () => ({ deviceName: name, modelName: 'iPhone' }))
  vi.doMock('../../modules/tastecode-link', () => ({ TasteLink: native.module }))
  const app = await import('../state/app')
  const chats = await import('../state/new-chat')
  return {
    ...app,
    ...chats,
    native,
    /** The app goes to the back or comes to the front. */
    turn: (state: 'active' | 'background') => {
      for (const listener of appState) listener(state)
    },
  }
}
export type Phone = Awaited<ReturnType<typeof createPhone>>
