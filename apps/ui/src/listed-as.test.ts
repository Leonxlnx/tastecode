import { describe, expect, it } from 'vitest'
import { listedAs, usedNames, usedNamesOf } from './listed-as'

const list = (...models: [id: string, name: string][]) => models.map(([id, name]) => ({ id, name }))
const GEMINI = list(
  ['gemini-4-neon-high', 'Gemini Neon'],
  ['gemini-4-carbon-medium', 'Gemini Carbon'],
  ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'],
  ['claude-opus-5-5-low', 'Claude Opus 5.5'],
)
const CLAUDE = list(
  ['fable', 'Fable 5.2'],
  ['opus', 'Opus 5.6'],
  ['claude-opus-5-5', 'Opus 5.5'],
  ['claude-opus-4-6', 'Opus 4.6'],
  ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
)
const CODEX = list(
  ['gpt-6.3-astra', 'GPT-6.3-Astra'],
  ['gpt-6.1-sol', 'GPT-6.1-Sol'],
  ['gpt-6.2-sol', 'GPT-6.2-Sol'],
  ['gpt-6-astra', 'GPT-6-Astra'],
)

describe('listedAs', () => {
  it.each([
    [GEMINI, 'gemini-4-neon', 'gemini-4-neon-high'],
    [GEMINI, 'gemini-4-carbon', 'gemini-4-carbon-medium'],
    [GEMINI, 'gemini-4-carbon-low', 'gemini-4-carbon-medium'],
    [CLAUDE, 'claude-opus-5-6', 'opus'],
    [CLAUDE, 'claude-fable-5-2[1m]', 'fable'],
    [CLAUDE, 'claude-opus-5-5', 'claude-opus-5-5'],
    [CLAUDE, 'claude-haiku-4-5', 'claude-haiku-4-5-20251001'],
    [CODEX, 'gpt-6-astra', 'gpt-6-astra'],
  ])('finds the same model under the id its agent lists', (models, saved, id) => {
    expect(listedAs(models, saved)?.id).toBe(id)
  })

  it('takes the newest of the line for a model that is gone', () => {
    expect(listedAs(CODEX, 'gpt-5.6-sol')?.id).toBe('gpt-6.2-sol')
    expect(listedAs(CLAUDE, 'claude-opus-5')?.id).toBe('opus')
  })

  it('never takes an older one, or one of another line', () => {
    expect(listedAs(CODEX, 'gpt-7-sol')).toBeUndefined()
    expect(listedAs(CODEX, 'gpt-5.6-terra')).toBeUndefined()
    expect(listedAs(CLAUDE, 'my-own-model')).toBeUndefined()
    expect(listedAs([], 'opus')).toBeUndefined()
  })
})

describe('usedNames', () => {
  const names = (models: typeof CLAUDE, ...used: string[]) =>
    usedNames(
      models,
      used.map((name) => ({ name })),
    )

  it('names a used model as the menu does, and never as a newer one', () => {
    expect(names(CLAUDE, 'claude-opus-5-6', 'claude-haiku-4-5', 'claude-opus-4-1')).toEqual([
      'Opus 5.6',
      'Haiku 4.5',
      'claude-opus-4-1',
    ])
  })

  it('keeps the ids of two that would go by one name', () => {
    expect(names(GEMINI, 'gemini-4-carbon-low', 'gemini-4-carbon-high')).toEqual([
      'gemini-4-carbon-low',
      'gemini-4-carbon-high',
    ])
  })
})

describe('usedNamesOf', () => {
  it('says whose model it is where several agents are counted together', () => {
    const agents = [
      {
        name: 'Kiro',
        models: [
          { id: 'auto', name: 'Auto' },
          { id: 'deep-2', name: 'Deep 2' },
        ],
      },
      { name: 'Droid', models: [{ id: 'auto', name: 'Auto' }] },
      { name: 'Kilo' },
    ]
    const used = ['deep-2', 'auto', 'gone-1'].map((name) => ({ name }))
    // Both list "Auto", so nobody knows whose it was; the last one is listed no longer.
    expect(usedNamesOf(agents, used)).toEqual(['Deep 2 · Kiro', 'Auto', 'gone-1'])
  })
})
