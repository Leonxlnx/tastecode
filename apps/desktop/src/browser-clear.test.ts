import { describe, expect, it, vi } from 'vitest'
import { clearBrowsingData } from './browser-clear.js'

type Sessions = Parameters<typeof clearBrowsingData>[0]

function sessions(extensionIds: string[] = []) {
  const user = {
    clearData: vi.fn(async (_options?: unknown) => {}),
    extensions: { getAllExtensions: () => extensionIds.map((id) => ({ id })) },
  }
  const agent = { clearData: vi.fn(async () => {}) }
  return { user, agent, given: { user, agent } as unknown as Sessions }
}

describe('Clear browsing data', () => {
  it("clears the user's and the agent's sessions, keeping the extensions' own data", async () => {
    const { user, agent, given } = sessions(['abc', 'def'])
    await clearBrowsingData(given)
    expect(agent.clearData).toHaveBeenCalledWith()
    expect(user.clearData).toHaveBeenCalledWith({
      excludeOrigins: ['chrome-extension://abc', 'chrome-extension://def'],
    })
  })

  it('clears everything of the user session when no extension is loaded', async () => {
    const { user, given } = sessions()
    await clearBrowsingData(given)
    expect(user.clearData).toHaveBeenCalledWith({})
  })
})
