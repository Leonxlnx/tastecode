import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleScheduleHook } from './schedule-hooks.js'
import type { WebhookOutcome } from './schedules.js'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function open(outcome: WebhookOutcome = 'started') {
  const call = vi.fn(() => outcome)
  const server = createServer((request, response) => {
    void handleScheduleHook(request, response, call).then((handled) => {
      if (!handled) response.writeHead(418).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => server.close())
  const { port } = server.address() as AddressInfo
  const post = (path: string, init: RequestInit = {}) =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', ...init })
  return { call, post }
}

describe('the webhook address of a schedule', () => {
  it('hands on what was sent, with the schedule and the secret of the path', async () => {
    const { call, post } = await open()
    const response = await post('/hooks/s%201/secret?ignored=1', { body: '{"a":1}' })
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ status: 'started' })
    expect(call).toHaveBeenCalledWith('s 1', 'secret', '{"a":1}')
  })

  it('refuses web pages, other methods, other paths and a body that is too large', async () => {
    const { call, post } = await open()
    expect((await post('/hooks/s/x', { headers: { origin: 'https://a.test' } })).status).toBe(403)
    expect((await post('/hooks/s/x', { method: 'GET' })).status).toBe(405)
    expect((await post('/hooks/s')).status).toBe(404)
    expect((await post('/hooks/s/x/y')).status).toBe(404)
    expect((await post('/hooks/%E0%A4%A/x')).status).toBe(404)
    expect((await post('/elsewhere')).status).toBe(418)
    const large = await post('/hooks/s/x', { body: 'x'.repeat(65 * 1024) }).then(
      (response) => response.status,
      // The connection may close before the answer is read.
      () => 413,
    )
    expect(large).toBe(413)
    expect(call).not.toHaveBeenCalled()
  })

  it('says why no run started', async () => {
    for (const [outcome, status] of [
      ['unknown', 404],
      ['paused', 409],
      ['running', 409],
      ['soon', 429],
    ] as const) {
      const { post } = await open(outcome)
      expect((await post('/hooks/s/x')).status).toBe(status)
    }
  })
})
