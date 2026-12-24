import type { IncomingMessage, ServerResponse } from 'node:http'
import { WEBHOOK_PREFIX, type WebhookOutcome } from './schedules.js'

/** Of what a webhook sends; more is refused. */
const MAX_BODY_BYTES = 64 * 1024

const ANSWERS = {
  started: [202, 'started'],
  unknown: [404, 'not found'],
  paused: [409, 'this schedule is paused'],
  running: [409, 'its last run is not over'],
  soon: [429, 'it was started a moment ago'],
  refused: [403, 'refused'],
} as const satisfies Record<WebhookOutcome, readonly [number, string]>

/**
 * `POST /hooks/<schedule>/<secret>` on the server's own address, which starts that schedule.
 * The server listens on this computer alone, so the caller is a program here (a Git hook, a
 * script) or a tunnel the user set up. A web page is refused, whatever address it knows.
 * Answers false for any other path.
 */
export async function handleScheduleHook(
  request: IncomingMessage,
  response: ServerResponse,
  call: (id: string, secret: string, sent: string) => WebhookOutcome,
): Promise<boolean> {
  const path = request.url?.split('?', 1)[0]
  if (!path?.startsWith(WEBHOOK_PREFIX)) return false
  const answer = (outcome: WebhookOutcome, headers: Record<string, string> = {}) => {
    const [status, text] = ANSWERS[outcome]
    response
      .writeHead(status, { 'content-type': 'application/json', ...headers })
      .end(JSON.stringify({ status: text }))
    return true
  }
  if (request.headers.origin !== undefined) return answer('refused')
  if (request.method !== 'POST') {
    response.writeHead(405, { allow: 'POST' }).end()
    return true
  }
  const parts = path.slice(WEBHOOK_PREFIX.length).split('/')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return answer('unknown')
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    bytes += buffer.length
    if (bytes > MAX_BODY_BYTES) {
      response.writeHead(413, { connection: 'close' }).end()
      request.destroy()
      return true
    }
    chunks.push(buffer)
  }
  let id: string
  try {
    id = decodeURIComponent(parts[0])
  } catch {
    return answer('unknown')
  }
  const outcome = call(id, parts[1], Buffer.concat(chunks).toString('utf8'))
  return answer(outcome, outcome === 'soon' ? { 'retry-after': '10' } : {})
}
