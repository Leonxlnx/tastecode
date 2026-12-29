import { createPrivateKey, sign } from 'node:crypto'
import { createServer } from 'node:http'
import { connect, type ClientHttp2Session } from 'node:http2'
import { isIP } from 'node:net'
import { peer, handle, limiter, maxBytes, type Delivery } from './relay.mts'

function required(name: string, pattern: RegExp) {
  const value = process.env[name]
  if (!value || !pattern.test(value)) throw Error('Missing or invalid ' + name)
  return value
}
const team = required('APNS_TEAM_ID', /^[A-Z0-9]{10}$/)
const kid = required('APNS_KEY_ID', /^[A-Z0-9]{10}$/)
const topic = required('APNS_TOPIC', /^[A-Za-z0-9.-]{3,200}$/)
const key = createPrivateKey(required('APNS_PRIVATE_KEY', /BEGIN PRIVATE KEY/))
if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw Error('Expected P-256')
const keys = required('GRANT_KEYS', /^[a-fA-F0-9]{64}(,[a-fA-F0-9]{64})?$/)
  .split(',')
  .map((k) => Buffer.from(k, 'hex'))
let issued = 0,
  jwt = ''
function bearer() {
  const now = Math.floor(Date.now() / 1000)
  if (!jwt || now - issued >= 3000) {
    const data = [
      { alg: 'ES256', kid },
      { iss: team, iat: now },
    ]
      .map((o) => Buffer.from(JSON.stringify(o)).toString('base64url'))
      .join('.')
    jwt =
      data +
      '.' +
      sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')
    issued = now
  }
  return 'bearer ' + jwt
}
const sessions = new Map<string, ClientHttp2Session>()
async function send({ environment, token, collapse, payload, alert }: Delivery) {
  let session = sessions.get(environment)
  if (!session || session.closed || session.destroyed) {
    const client = connect(
      environment === 'sandbox'
        ? 'https://api.sandbox.push.apple.com'
        : 'https://api.push.apple.com',
    )
    const forget = () => {
      if (sessions.get(environment) === client) sessions.delete(environment)
    }
    client.on('error', () => {
      forget()
      client.destroy()
    })
    client.on('goaway', () => {
      forget()
      client.close()
    })
    client.on('close', forget)
    client.setTimeout(60000, () => client.destroy())
    sessions.set(environment, client)
    session = client
  }
  const stream = session.request({
    ':method': 'POST',
    ':path': '/3/device/' + token,
    authorization: bearer(),
    'apns-topic': topic,
    'apns-push-type': alert ? 'alert' : 'background',
    'apns-priority': alert ? '10' : '5',
    'apns-expiration': String(Math.floor(Date.now() / 1000) + 120),
    ...(collapse ? { 'apns-collapse-id': collapse } : {}),
  })
  return new Promise<number>((resolve) => {
    const timer = setTimeout(() => {
      stream.destroy()
      resolve(503)
    }, 5000)
    stream.once('response', (headers) => resolve(headers[':status'] ?? 502))
    stream.on('error', () => resolve(503))
    stream.once('close', () => {
      clearTimeout(timer)
      resolve(503)
    })
    stream.resume()
    stream.end(JSON.stringify(payload))
  })
}
const trusted = new Set(
  (process.env['TRUSTED_PROXIES'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
)
for (const ip of trusted) if (!isIP(ip)) throw Error('Invalid TRUSTED_PROXIES')
const allow = limiter()
const server = createServer(
  { requestTimeout: 6000, headersTimeout: 4000, connectionsCheckingInterval: 1000 },
  (req, res) => {
    const finish = (code: number) => {
      res.writeHead(code, { 'cache-control': 'no-store', connection: 'close' })
      res.end()
    }
    if (req.headers.origin !== undefined) return finish(403)
    if (req.method === 'POST' && req.headers['content-type'] !== 'application/json')
      return finish(415)
    const chunks: Buffer[] = []
    let size = 0
    req.on('error', () => res.destroy())
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxBytes) {
        if (!res.headersSent) finish(413)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!res.headersSent)
        void handle(
          {
            method: req.method ?? '',
            path: req.url ?? '',
            address: peer(
              req.socket.remoteAddress ?? '',
              req.headers['x-forwarded-for']?.toString(),
              trusted,
            ),
            body: Buffer.concat(chunks),
          },
          { now: Date.now(), keys, allow, send },
        ).then(finish, () => finish(503))
    })
  },
)
server.maxConnections = 512
server.listen(Number(process.env['PORT'] ?? 4318), '127.0.0.1')
