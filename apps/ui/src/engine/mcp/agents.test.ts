import { describe, expect, it } from 'vitest'
import { serverState, testServer } from '../agents/test-server'
import { createConnection } from '../core/connection'
import { createRosterStore } from '../core/roster'
import { providerOf, toolAgents } from './agents'

const settle = async () => {
  for (let round = 0; round < 6; round += 1) await new Promise((done) => setTimeout(done, 0))
}

describe('the agents Connections and Skills offer', () => {
  // Connections never listed the ACP agents: each is one of ACP's own agents, whose servers
  // are ACP's, and ACP itself is no source of its own.
  it('lists a provider reached only through its agents once, under its own name', async () => {
    const state = serverState()
    // ACP's agents show once the user lists them.
    state.roster = ['claude-code', 'codex', 'pi', 'acp:gemini', 'acp:copilot']
    const { transport } = testServer(state)
    const roster = createRosterStore(createConnection(transport))
    await settle()
    expect(toolAgents(roster)).toEqual([
      { id: 'claude-code', name: 'Claude Code' },
      { id: 'codex', name: 'Codex' },
      { id: 'pi', name: 'Pi' },
      { id: 'acp', name: 'ACP' },
    ])
    expect(providerOf(roster, 'acp')).toBe('acp')
    expect(providerOf(roster, 'codex')).toBe('codex')
    // Not a provider the server has.
    expect(providerOf(roster, 'nothing')).toBeUndefined()
  })
})
