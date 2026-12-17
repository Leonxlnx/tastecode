import type { ProfileStats } from '@harness/contracts'
import type { HostMessage } from '@yolren/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { Connection } from '../core/types'
import { createProfileService, isProfileStats, windowStats } from './service'

const stats: ProfileStats = {
  chats: 3,
  firstChatAt: 1_700_000_000_000,
  turns: 6,
  messages: 5,
  tokens: { input: 1_887, output: 194 },
  days: [{ date: '2026-12-14', turns: 3 }],
  sources: [
    { provider: 'claude-code', accountId: 'work-1a2b3c', chats: 1, turns: 2, tokens: 1_660 },
    { provider: 'codex', chats: 1, turns: 3, tokens: 388 },
    { provider: 'acp', agent: 'gemini', chats: 1, turns: 1, tokens: 33 },
    { provider: 'api', connectionId: 'local-llm', chats: 0, turns: 1, tokens: 0 },
  ],
  models: [{ provider: 'codex', model: 'gpt-5.5', chats: 2, tokens: 388 }],
}

function service(answer: () => Promise<unknown>) {
  const request = vi.fn(answer)
  const told: HostMessage[] = []
  const profile = createProfileService({
    connection: { request } as unknown as Connection,
    emit: (message) => told.push(message),
  })
  return { profile, request, told }
}

describe('the profile service', () => {
  it('handles only profile.stats', () => {
    expect(isProfileStats({ type: 'profile.stats', id: 'a' })).toBe(true)
    expect(isProfileStats({ type: 'profile.watch' })).toBe(false)
  })

  it("names sources and accounts as the window's agents do", () => {
    expect(windowStats(stats)).toEqual({
      chats: 3,
      first: 1_700_000_000_000,
      turns: 6,
      messages: 5,
      tokens: { in: 1_887, out: 194 },
      days: [{ day: '2026-12-14', turns: 3 }],
      accounts: [
        { agent: 'claude-code', account: 'work-1a2b3c', chats: 1, turns: 2, tokens: 1_660 },
        { agent: 'codex', account: 'default', chats: 1, turns: 3, tokens: 388 },
        { agent: 'acp:gemini', account: 'default', chats: 1, turns: 1, tokens: 33 },
        { agent: 'api:local-llm', account: 'default', chats: 0, turns: 1, tokens: 0 },
      ],
      models: [{ agent: 'codex', model: 'gpt-5.5', chats: 2, tokens: 388 }],
    })
  })

  it("asks the server with the window's time zone and answers the id", async () => {
    const { profile, request, told } = service(async () => stats)
    profile.handle({ type: 'profile.stats', id: 'ask-1' })
    await vi.waitFor(() => expect(told).toHaveLength(1))
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(request).toHaveBeenCalledWith('profile.stats', zone ? { timeZone: zone } : {})
    expect(told[0]).toEqual({ type: 'profile.stats', id: 'ask-1', stats: windowStats(stats) })
  })

  it('tells the error, and no figures, when the server cannot answer', async () => {
    const { profile, told } = service(async () => {
      throw new Error('unknown method profile.stats')
    })
    profile.handle({ type: 'profile.stats', id: 'ask-2' })
    await vi.waitFor(() => expect(told).toHaveLength(1))
    expect(told[0]).toEqual({
      type: 'profile.stats',
      id: 'ask-2',
      error: 'unknown method profile.stats',
    })
  })
})
