import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { z } from 'zod'

/**
 * How a terminal reaches the host that already runs for the same user. The running host leaves its
 * port and a new secret in a file only that user may open. Each side proves that it knows the
 * secret and neither sends it: after a crash, another user's program may have taken the port, and
 * must not be able to answer with an invite of its own.
 */

const CONTROL_FILE = 'control.json'
const PROOF_HEADER = 'x-host-proof'
const MAX_COMMAND_BYTES = 1_024
const MAX_ANSWER_BYTES = 64 * 1_024
const RECEIVE_MS = 5_000
const ANSWER_MS = 15_000
const CLOSE_MS = 1_000

/** Its text is for the terminal, and never holds a secret, a code or a path. */
export class HostControlError extends Error {
  override name = 'HostControlError'
}

const HostCommandSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('status') }),
  z.strictObject({ op: z.literal('invite') }),
  z.strictObject({ op: z.literal('stop') }),
  z.strictObject({ op: z.literal('revoke'), id: z.string().min(1).max(200) }),
])
export type HostCommand = z.infer<typeof HostCommandSchema>

type RunCommand = (command: HostCommand) => Promise<string>

const ControlSchema = z.object({
  port: z.number().int().min(1).max(65_535),
  secret: z.string().regex(/^[\w-]{43}$/),
})

/**
 * The folder must be private already, and no other host may use it until the returned close is done.
 * Close lets an answer that is on its way out finish, so `stop` can be answered before it.
 */
export async function listenHostControl(
  folder: string,
  command: RunCommand,
): Promise<() => Promise<void>> {
  const file = path.join(folder, CONTROL_FILE)
  const secret = randomBytes(32).toString('base64url')
  const server = createServer(
    {
      headersTimeout: RECEIVE_MS,
      requestTimeout: RECEIVE_MS,
      connectionsCheckingInterval: 1_000,
      maxHeaderSize: 4_096,
    },
    (incoming, response) => {
      void respond(incoming, response, secret, async (given) => {
        if (!server.listening) throw new Error('closed while this came in')
        return command(given)
      }).catch(() => response.destroy())
    },
  )
  server.maxConnections = 32
  server.on('clientError', (_error, socket) => socket.destroy())
  server.listen({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')

  const end = async () => {
    try {
      rmSync(file, { force: true })
    } catch {
      // Windows keeps a file that is being read. What it holds ends with this server anyway.
    }
    const cut = setTimeout(() => server.closeAllConnections(), CLOSE_MS)
    await new Promise<void>((resolve) => server.close(() => resolve()))
    clearTimeout(cut)
  }
  let ended: Promise<void> | undefined
  // Once only: by a second call, the file may be the next host's.
  const close = () => (ended ??= end())

  try {
    // Left by a host that crashed.
    rmSync(file, { force: true })
    const { port } = server.address() as AddressInfo
    writeFileSync(file, JSON.stringify({ port, secret }), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    await close()
    throw error
  }
  return close
}

export async function askHostControl(folder: string, command: HostCommand): Promise<string> {
  const host = readControl(folder)
  if (!host) throw notRunning()
  const nonce = randomBytes(16).toString('base64url')
  const body = JSON.stringify(command)
  const { status, text, proof } = await send(
    host.port,
    `Host ${nonce}.${prove(host.secret, 'command', nonce, body)}`,
    body,
  )
  // Whatever has the port now, it is not the host that left the file.
  if (!same(proof, prove(host.secret, 'answer', nonce, `${status}\n${text}`))) throw notRunning()
  if (status !== 200) throw new HostControlError('The host could not do this.')
  return text
}

async function respond(
  incoming: IncomingMessage,
  response: ServerResponse,
  secret: string,
  command: RunCommand,
): Promise<void> {
  const refuse = (status: number) => response.writeHead(status, { connection: 'close' }).end()
  // A page in a browser must never get further, whatever it knows.
  if (incoming.headers.origin !== undefined) return void refuse(403)
  if (incoming.method !== 'POST' || incoming.url !== '/') return void refuse(404)
  const [, nonce, proof] =
    /^Host ([\w-]{22})\.([\w-]{43})$/.exec(incoming.headers.authorization ?? '') ?? []
  if (!nonce || !proof) return void refuse(401)
  const body = await readText(incoming, MAX_COMMAND_BYTES)
  if (!same(proof, prove(secret, 'command', nonce, body))) return void refuse(401)

  let status = 200
  let text = ''
  try {
    text = await command(HostCommandSchema.parse(JSON.parse(body)))
  } catch {
    // Without the reason, which may hold what the terminal must not show.
    status = 500
  }
  response
    .writeHead(status, {
      connection: 'close',
      'content-type': 'text/plain; charset=utf-8',
      [PROOF_HEADER]: prove(secret, 'answer', nonce, `${status}\n${text}`),
    })
    .end(text)
}

async function send(port: number, authorization: string, body: string) {
  const sent = request({
    host: '127.0.0.1',
    port,
    method: 'POST',
    // The shared agent may be set to use a proxy.
    agent: false,
    headers: { authorization, 'content-length': Buffer.byteLength(body) },
  })
  // `once` hears errors only until the answer starts.
  sent.on('error', () => undefined)
  const deadline = setTimeout(() => sent.destroy(), ANSWER_MS)
  try {
    sent.end(body)
    const [response] = (await once(sent, 'response')) as [IncomingMessage]
    return {
      status: response.statusCode,
      proof: String(response.headers[PROOF_HEADER]),
      text: await readText(response, MAX_ANSWER_BYTES),
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') throw notRunning()
    throw new HostControlError('The host did not answer. Try again.')
  } finally {
    clearTimeout(deadline)
    sent.destroy()
  }
}

/** Undefined for a file that is missing, damaged or not this user's alone. */
function readControl(folder: string): z.infer<typeof ControlSchema> | undefined {
  let descriptor: number | undefined
  try {
    // Windows has neither of the last two flags, and there they count as 0.
    descriptor = openSync(
      path.join(folder, CONTROL_FILE),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    const stats = fstatSync(descriptor)
    if (!stats.isFile() || stats.size > 1_024) return undefined
    // Windows reports neither owner nor mode. There the folder keeps others out.
    if (process.getuid && (stats.uid !== process.getuid() || (stats.mode & 0o077) !== 0)) {
      return undefined
    }
    return ControlSchema.parse(JSON.parse(readFileSync(descriptor, 'utf8')))
  } catch {
    return undefined
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

function notRunning(): HostControlError {
  return new HostControlError(
    'The host is not running for this user. Start it with `syntax-host start`, or use the account that runs it.',
  )
}

async function readText(message: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of message as AsyncIterable<Buffer>) {
    bytes += chunk.length
    if (bytes > limit) throw new Error('too long')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function prove(secret: string, kind: 'command' | 'answer', nonce: string, text: string): string {
  return createHmac('sha256', secret).update(`${kind}\n${nonce}\n${text}`).digest('base64url')
}

function same(offered: string, expected: string): boolean {
  const [a, b] = [Buffer.from(offered), Buffer.from(expected)]
  return a.length === b.length && timingSafeEqual(a, b)
}
