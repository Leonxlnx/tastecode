import { describe, expect, it } from 'vitest'
import { testServer } from '../agents/test-server'
import { createConnection } from './connection'
import { createRosterStore } from './roster'

/** Lets every request in flight answer, and what follows them run. */
const settle = async () => {
  for (let round = 0; round < 5; round += 1) await new Promise((done) => setTimeout(done, 0))
}

function start(change?: (state: ReturnType<typeof testServer>['state']) => void) {
  const server = testServer()
  change?.(server.state)
  const roster = createRosterStore(createConnection(server.transport))
  return { ...server, roster }
}

const asked = (transport: ReturnType<typeof testServer>['transport'], method: string) =>
  transport.requests.filter((request) => request.method === method).map((one) => one.params)

describe('roster', () => {
  it('lists every provider that answers for itself, and the API connections', async () => {
    const { roster } = start()
    expect(roster.known).toBe(false)
    await settle()
    expect(roster.known).toBe(true)
    // Before a provider roster is saved every provider may show and no ACP agent does (the
    // classic client's rule).
    expect(roster.sources().map((source) => source.id)).toEqual([
      'claude-code',
      'codex',
      'cursor',
      'pi',
      'codex:wrap',
      'api:c1',
    ])
    expect(roster.detail('codex:wrap')).toMatchObject({ kind: 'harness', mark: 'openai' })
    expect(roster.detail('api:c1')).toMatchObject({ kind: 'connection', mark: 'openrouter' })
    expect(roster.detail('codex')).toMatchObject({ kind: 'provider', mark: 'openai' })
  })

  it('lists the ACP agents the saved roster names', async () => {
    const { roster } = start((state) => {
      state.roster = ['codex', 'acp:gemini', 'acp:copilot']
    })
    await settle()
    expect(roster.sources().map((source) => source.id)).toEqual([
      'codex',
      'acp:gemini',
      'acp:copilot',
      'codex:wrap',
      'api:c1',
    ])
    expect(roster.source('acp:gemini')).toMatchObject({
      name: 'Gemini CLI',
      ref: { provider: 'acp', agent: 'gemini' },
      modelsState: 'ready',
    })
    expect(roster.source('acp:gemini')?.models.map((one) => one.id)).toEqual(['gemini-pro'])
    expect(roster.detail('acp:gemini')?.mark).toBe('gemini')
    // Not installed: nothing is listed, nothing is started for it.
    expect(roster.source('acp:copilot')).toMatchObject({ installed: false, models: [] })
  })

  it('reads models only where a source can list them', async () => {
    const { roster, transport } = start()
    await settle()
    expect(asked(transport, 'models.list')).toEqual([
      { provider: 'claude-code' },
      { provider: 'codex' },
      { provider: 'codex', agent: 'wrap' },
    ])
    expect(asked(transport, 'connections.models')).toEqual([{ connectionId: 'c1' }])
    // Pi's chats all name a harness: it has no models of its own.
    expect(roster.source('pi')).toMatchObject({ models: [], modelsState: 'ready' })
    expect(roster.source('cursor')).toMatchObject({ installed: false, models: [] })
    expect(roster.source('codex')?.models.map((one) => one.id)).toEqual(['gpt-a', 'gpt-old'])
  })

  it("lists a provider's models as its active account sees them", async () => {
    const { roster, transport } = start((state) => {
      state.active['codex'] = 'acc-2'
    })
    await settle()
    expect(roster.activeAccount('codex')).toBe('acc-2')
    expect(asked(transport, 'models.list')).toContainEqual({
      provider: 'codex',
      accountId: 'acc-2',
    })
    expect(roster.accounts('codex').map((one) => one.id)).toEqual(['default', 'acc-2'])
    // Cursor declares no further accounts.
    expect(roster.accounts('cursor')).toEqual([])
  })

  it('starts new chats on the first source that can run them', async () => {
    const { roster } = start()
    await settle()
    // Claude Code is signed out, so Codex: its default model at its default effort.
    expect(roster.defaults()).toEqual({ source: 'codex', model: 'gpt-a', effort: 'medium' })
  })

  it('lists again only what a push names', async () => {
    const { roster, transport } = start()
    await settle()
    const before = asked(transport, 'models.list').length
    transport.emit('models.changed', { provider: 'claude-code' })
    await settle()
    expect(asked(transport, 'models.list').slice(before)).toEqual([{ provider: 'claude-code' }])
    transport.emit('accounts.changed', { provider: 'codex' })
    await settle()
    expect(asked(transport, 'models.list').slice(before + 1)).toEqual([{ provider: 'codex' }])
    expect(roster.known).toBe(true)
  })

  it('takes the newest listing of a source, not an earlier one that fails later', async () => {
    const answers: Array<() => void> = []
    const server = testServer(undefined, (method, answer) =>
      method === 'models.list'
        ? new Promise((resolve, reject) => {
            const first = answers.length === 0
            answers.push(() => (first ? reject(new Error('Not signed in')) : resolve(answer())))
          })
        : answer(),
    )
    server.state.roster = ['codex']
    const roster = createRosterStore(createConnection(server.transport))
    await settle()
    void roster.refreshModels('codex')
    await settle()
    // The provider's own listing at start, its harness's, and the one asked for since.
    expect(answers).toHaveLength(3)
    answers[2]!()
    await settle()
    expect(roster.source('codex')).toMatchObject({ modelsState: 'ready' })
    answers[0]!()
    await settle()
    expect(roster.source('codex')).toMatchObject({ modelsState: 'ready' })
    expect(roster.source('codex')?.models).toHaveLength(2)
  })

  it('takes a new provider roster from its push', async () => {
    const { roster, transport, state } = start()
    await settle()
    state.roster = ['claude-code']
    transport.emit('providers.roster', { keys: ['claude-code'] })
    await settle()
    // A harness runs through its provider, which the server still has.
    expect(roster.sources().map((source) => source.id)).toEqual([
      'claude-code',
      'codex:wrap',
      'api:c1',
    ])
  })
})
