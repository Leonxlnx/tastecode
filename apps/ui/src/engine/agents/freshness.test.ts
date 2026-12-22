import { describe, expect, it } from 'vitest'
import { createConnection } from '../core/connection'
import { createRosterStore } from '../core/roster'
import { createFreshness } from './freshness'
import { createSetupService } from './setup'
import { model, testServer } from './test-server'

const settle = async () => {
  for (let round = 0; round < 10; round += 1) await new Promise((done) => setTimeout(done, 0))
}
const MINUTE = 60_000

async function start() {
  const server = testServer(undefined, (method, answer) =>
    method === 'providers.updates'
      ? { updates: [] }
      : ['subagents.settings', 'agentNotes.settings', 'accounts.detect', 'models.hidden'].includes(
            method,
          )
        ? Promise.reject(new Error('unknown method'))
        : answer(),
  )
  const connection = createConnection(server.transport)
  const roster = createRosterStore(connection)
  const setup = createSetupService({ connection, roster, emit: () => {} })
  setup.handle({ type: 'agents.setup.watch' })
  let now = 1_000_000
  const freshness = createFreshness({ roster, setup, now: () => now })
  await settle()
  const count = (method: string) =>
    server.transport.requests.filter((request) => request.method === method).length
  /** How often each was asked since the last look at it. */
  let before = { providers: 0, models: 0, updates: 0 }
  const since = () => {
    const all = {
      providers: count('providers.list'),
      models: count('models.list'),
      updates: count('providers.updates'),
    }
    const asked = {
      providers: all.providers > before.providers,
      models: all.models > before.models,
      updates: all.updates > before.updates,
    }
    before = all
    return asked
  }
  since()
  const after = async (minutes: number, what: 'looked' | 'tick' | 'asked') => {
    now += minutes * MINUTE
    freshness[what]()
    await settle()
    return since()
  }
  return { ...server, roster, after }
}

const nothing = { providers: false, models: false, updates: false }
const lists = { providers: true, models: true, updates: false }

describe('keeping the agents fresh', () => {
  it('reads them again when the window is looked at, not on every switch to it', async () => {
    const { after, state, roster } = await start()
    expect(await after(1, 'looked')).toEqual(nothing)
    state.models['claude-code']!.push(model('claude-opus-6'))
    expect(await after(10, 'looked')).toEqual(lists)
    expect(roster.source('claude-code')?.models.map((one) => one.id)).toContain('claude-opus-6')
    expect(await after(1, 'looked')).toEqual(nothing)
  })

  it('reads them every hour while the window stays in view, and looks for updates', async () => {
    const { after } = await start()
    expect(await after(30, 'tick')).toEqual(nothing)
    expect(await after(30, 'tick')).toEqual({ ...lists, updates: true })
    expect(await after(5, 'tick')).toEqual(nothing)
    // Back after a night's sleep.
    expect(await after(9 * 60, 'tick')).toEqual({ ...lists, updates: true })
  })

  it('looks for updates with everything else when asked by hand', async () => {
    const { after, transport } = await start()
    // The models are the agents service's part of it.
    expect(await after(1, 'asked')).toEqual({ providers: true, models: false, updates: true })
    expect(
      transport.requests.filter((request) => request.method === 'providers.updates').at(-1)?.params,
    ).toEqual({ refresh: true })
    expect(await after(1, 'looked')).toEqual(nothing)
  })
})
