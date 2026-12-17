import type { Agent, HostMessage } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { createConnection } from '../core/connection'
import { createRosterStore } from '../core/roster'
import { resetsOf } from './limits'
import { createAgentsService, NOTHING_TO_RESET } from './service'
import { testServer } from './test-server'

const settle = async () => {
  for (let round = 0; round < 6; round += 1) await new Promise((done) => setTimeout(done, 0))
}

const FULL = {
  id: 'five_hour',
  label: '5-hour limit',
  usedPercent: 100,
  windowMinutes: 300,
  resetsAt: 4_000_000_000_000,
}
const RESETS = {
  id: 'resets',
  label: 'Rate limit resets',
  usedPercent: 0,
  valueLabel: '2 available',
  action: 'consume-reset' as const,
}

/** A server whose Codex account is full and has two resets; `answer` says what a spend does. */
function start(answer: () => Promise<{ outcome: string }> | { outcome: string }) {
  const server = testServer(undefined, (method, next) => {
    if (method !== 'usage.consumeReset') return next()
    return answer()
  })
  server.state.limits['codex'] = [FULL, RESETS]
  const connection = createConnection(server.transport)
  const roster = createRosterStore(connection)
  const heard: HostMessage[] = []
  const service = createAgentsService({ connection, roster, emit: (one) => heard.push(one) })
  const agent = (id: string): Agent | undefined => {
    const last = heard.filter((one) => one.type === 'agents.state').at(-1)
    return last?.type === 'agents.state' ? last.agents.find((one) => one.id === id) : undefined
  }
  /** What the server was asked to spend, in order. */
  const spends = () =>
    server.transport.requests
      .filter((one) => one.method === 'usage.consumeReset')
      .map((one) => one.params)
  return { ...server, service, agent, spends }
}

describe('limit resets', () => {
  it('counts the resets from the row that declares it can be spent, never by provider', () => {
    expect(resetsOf([FULL, RESETS])).toBe(2)
    expect(resetsOf([FULL])).toBeUndefined()
    expect(
      resetsOf([{ ...RESETS, valueLabel: undefined, resetCredits: [{ expiresAt: null }] }]),
    ).toBe(1)
    // A row that only says "resets" in its words is not a reset to spend.
    expect(resetsOf([{ ...RESETS, action: undefined }])).toBeUndefined()
  })

  it('shows the count on the account, and spends nothing until asked', async () => {
    const { service, agent, spends } = start(() => ({ outcome: 'reset' }))
    service.handle({ type: 'agents.watch' })
    await settle()
    expect(agent('codex')?.accounts[0]).toMatchObject({ standing: 'held', resets: 2 })
    service.handle({ type: 'agents.refresh', now: true })
    await settle()
    expect(spends()).toEqual([])
  })

  it('spends exactly one reset per ask, with its own idempotency key, never two at once', async () => {
    let finish: (() => void) | undefined
    const { service, agent, spends } = start(
      () => new Promise((done) => (finish = () => done({ outcome: 'reset' }))),
    )
    service.handle({ type: 'agents.watch' })
    await settle()
    service.handle({ type: 'agents.reset', agent: 'codex', account: 'default' })
    // A second ask (a double click, another window's engine) while the first is under way.
    service.handle({ type: 'agents.reset', agent: 'codex', account: 'default' })
    await settle()
    expect(spends()).toHaveLength(1)
    expect(spends()[0]).toEqual({ provider: 'codex', idempotencyKey: expect.any(String) })
    expect(agent('codex')?.accounts[0]?.resetting).toBe(true)
    finish?.()
    await settle()
    expect(agent('codex')?.accounts[0]?.resetting).toBeUndefined()
    expect(spends()).toHaveLength(1)
  })

  it('spends nothing on an account whose readings show no resets', async () => {
    const { service, spends, state } = start(() => ({ outcome: 'reset' }))
    service.handle({ type: 'agents.watch' })
    await settle()
    state.limits['codex'] = [FULL]
    service.handle({ type: 'agents.refresh', now: true })
    await settle()
    service.handle({ type: 'agents.reset', agent: 'codex', account: 'default' })
    await settle()
    expect(spends()).toEqual([])
  })

  it('says when no reset was spent', async () => {
    const { service, agent } = start(() => ({ outcome: 'nothingToReset' }))
    service.handle({ type: 'agents.watch' })
    await settle()
    service.handle({ type: 'agents.reset', agent: 'codex', account: 'default' })
    await settle()
    expect(agent('codex')?.accounts[0]?.problem).toBe(NOTHING_TO_RESET)
  })
})
