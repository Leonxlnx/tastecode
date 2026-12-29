import { describe, expect, it } from 'vitest'
import { listedModel, modelLabel, modelNameOf } from './model-names'

describe('a chat saved with another id for its model', () => {
  const model = (id: string, displayName: string) => ({
    id,
    displayName,
    isDefault: false,
    reasoningEfforts: [],
    serviceTiers: [],
  })
  const models = [
    model('opus', 'Opus 5.6'),
    model('claude-opus-5-5', 'Opus 5.5'),
    model('gemini-4-neon-high', 'Gemini Neon'),
    model('gpt-6.2-sol', 'GPT-6.2-Sol'),
  ]

  it('names it as the agent lists it, and keeps the name of one no longer offered', () => {
    expect(modelNameOf(models, 'claude-opus-5-6')).toBe('Opus 5.6')
    expect(modelNameOf(models, 'claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelNameOf(models, 'gemini-4-neon')).toBe('Gemini Neon')
    expect(modelLabel(modelNameOf(models, 'gpt-5.6-sol'))).toBe('GPT-5.6-Sol')
    expect(modelLabel(modelNameOf([], 'claude-fable-5-2'))).toBe('Fable 5.2')
  })

  it('goes on with the same model, or the newest of a line that ended', () => {
    expect(listedModel(models, 'claude-opus-5-6')?.id).toBe('opus')
    expect(listedModel(models, 'gpt-5.6-sol')?.id).toBe('gpt-6.2-sol')
    expect(listedModel(models, 'my-own-model')).toBeUndefined()
  })
})
