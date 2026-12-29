import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { peer, handle, limiter } from './relay.mts'

test('only trusted proxies may identify a client', () => {
  const trusted = new Set(['127.0.0.1', '::1'])
  assert.equal(peer('127.0.0.1', '1.2.3.4', new Set()), '127.0.0.1')
  assert.equal(peer('127.0.0.1', '1.2.3.4, 192.0.2.1, ::1', trusted), '192.0.2.1')
  assert.equal(peer('127.0.0.1', 'bogus', trusted), '127.0.0.1')
})

test('independent limits and registration challenge', async () => {
  const allow = limiter()
  const attempt = randomBytes(16).toString('hex')
  const request = (path: string, data: object) =>
    handle(
      { path, body: Buffer.from(JSON.stringify(data)), address: 'peer', method: 'POST' },
      {
        now: Date.now(),
        keys: [randomBytes(32)],
        allow,
        send: async (d) => {
          assert.equal((d.payload as { attempt: string }).attempt, attempt)
          return 200
        },
      },
    )
  for (let i = 0; i < 120; i++) assert.equal(await request('/v1/push', {}), 400)
  assert.equal(await request('/v1/push', {}), 429)
  assert.equal(await request('/v1/push', { kind: 'withdraw' }), 400)
  const device = { token: randomBytes(32).toString('hex'), environment: 'sandbox' }
  assert.equal(await request('/v1/register', device), 400)
  assert.equal(await request('/v1/register', { ...device, attempt }), 202)
})

test('the service budget also applies across different addresses', async () => {
  const counts = new Map<string, number>()
  const allow = (key: string, limit: number) => {
    const n = counts.get(key) ?? 0
    counts.set(key, n + 1)
    return n < limit
  }
  const services = { allow, keys: [randomBytes(32)], send: async () => 200, now: Date.now() }
  const request = (address: string, kind: string) =>
    handle(
      { path: '/v1/push', method: 'POST', address, body: Buffer.from(JSON.stringify({ kind })) },
      services,
    )
  for (let i = 0; i < 3000; i++) await request(String(i), 'alert')
  assert.equal(await request('new', 'alert'), 429)
  assert.equal(await request('new', 'withdraw'), 400)
})
