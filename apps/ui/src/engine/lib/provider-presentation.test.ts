import { ProviderIdSchema, type ProviderId } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import {
  AGENT_MARK_IDS,
  agentPresentation,
  PROVIDER_ORDER,
  providerPresentation,
  providerRank,
  sessionSourcePresentation,
  sourceAbout,
  sourcePresentation,
} from './provider-presentation.js'

describe('provider presentation', () => {
  it.each([
    ['codex', 'Codex', 'openai'],
    ['claude-code', 'Claude Code', 'anthropic'],
    ['grok', 'Grok', 'grok'],
    ['cursor', 'Grok Build', 'cursor'],
    ['opencode', 'OpenCode', 'opencode'],
    ['antigravity', 'Antigravity', 'antigravity'],
    ['pi', 'Pi', 'pi'],
    ['acp', 'ACP', 'acp'],
    ['api', 'API connection', 'custom'],
  ] as const)('presents %s consistently', (provider, label, mark) => {
    expect(providerPresentation(provider satisfies ProviderId)).toEqual({ label, mark })
  })

  it('uses an ACP source name and mark instead of the generic transport identity', () => {
    expect(sourcePresentation({ provider: 'acp', sourceName: 'My Agent', mark: 'acp' })).toEqual({
      label: 'My Agent',
      mark: 'acp',
    })
  })

  it.each([
    ['gemini', 'Gemini CLI', 'gemini'],
    ['kimi', 'Kimi Code', 'kimi'],
    ['qwen', 'Qwen Code', 'qwen'],
    ['third-party-agent', 'third-party-agent', 'acp'],
  ] as const)('presents the %s ACP source by product name', (agent, label, mark) => {
    expect(agentPresentation(agent)).toEqual({ label, mark })
  })

  it('uses an API connection name and preset mark instead of the generic transport identity', () => {
    expect(
      sourcePresentation({
        provider: 'api',
        sourceName: 'Work OpenRouter',
        mark: 'openrouter',
      }),
    ).toEqual({ label: 'Work OpenRouter', mark: 'openrouter' })
  })

  it('does not let a transport override a direct provider product identity', () => {
    expect(sourcePresentation({ provider: 'codex', sourceName: 'OpenAI', mark: 'custom' })).toEqual(
      { label: 'Codex', mark: 'openai' },
    )
  })

  it('ignores an empty source override and keeps the honest generic fallback', () => {
    expect(sourcePresentation({ provider: 'api', sourceName: '  ' })).toEqual({
      label: 'API connection',
      mark: 'custom',
    })
  })

  it('resolves recovered session sources without leaking ACP transport identity', () => {
    expect(sessionSourcePresentation('acp', 'gemini')).toEqual({
      label: 'Gemini CLI',
      mark: 'gemini',
    })
    expect(sessionSourcePresentation('claude-code')).toEqual({
      label: 'Claude Code',
      mark: 'anthropic',
    })
  })

  it('says in a few words what every agent of the library is', () => {
    for (const id of [...AGENT_MARK_IDS, 'kimi']) {
      const about = sourceAbout('acp', id)
      expect(about, id).toBeTruthy()
      // It stands on one line of the menu.
      expect(about!.length, id).toBeLessThanOrEqual(50)
    }
    expect(sourceAbout('opencode')).toBe('Models from many makers, some of them free')
    expect(sourceAbout('acp', 'my-own')).toBeUndefined()
  })

  it('ranks every provider exactly once, Claude Code first', () => {
    expect(PROVIDER_ORDER[0]).toBe('claude-code')
    expect([...PROVIDER_ORDER].sort()).toEqual([...ProviderIdSchema.options].sort())
    expect([...ProviderIdSchema.options].sort((a, b) => providerRank(a) - providerRank(b))).toEqual(
      PROVIDER_ORDER,
    )
  })
})
