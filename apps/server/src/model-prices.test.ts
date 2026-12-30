import { describe, expect, it } from 'vitest'
import type { LocalUsageRecord } from '@harness/contracts'
import { listPrice, MODEL_PRICES, modelRate, normalizeModelId, priceEntry } from './model-prices.js'

const tokens = (values: Partial<LocalUsageRecord['tokens']>): LocalUsageRecord['tokens'] => ({
  uncachedInputTokens: 0,
  cachedInputTokens: 0,
  cacheWrite5mInputTokens: 0,
  cacheWrite1hInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  providerReportedCostUsd: 0,
  ...values,
})

describe('model prices', () => {
  it('prices a model under one id whatever route, date stamp or effort it is recorded with', () => {
    expect(normalizeModelId('openai/GPT-5.6-Sol')).toBe('gpt-5-6-sol')
    expect(normalizeModelId('claude-haiku-4-5-20251001')).toBe('claude-haiku-4-5')
    expect(normalizeModelId('gpt-5-2025-08-07')).toBe('gpt-5')
    expect(normalizeModelId('gemini-3.6-flash-high')).toBe('gemini-3-6-flash')
    expect(normalizeModelId('gpt_5_4_mini')).toBe('gpt-5-4-mini')
  })

  it('looks up exact list prices and the price in force on the record day', () => {
    expect(modelRate('gpt-5.6-terra', '2026-08-08')).toMatchObject({
      input: 2,
      cachedInput: 0.2,
      output: 12,
      pricing: 'exact',
    })
    expect(modelRate('claude-sonnet-5', '2026-09-01')).toMatchObject({ input: 2, output: 10 })
    expect(modelRate('claude-fable-5-2', '2026-11-20')).toMatchObject({
      input: 8,
      cachedInput: 0.2,
      output: 40,
      pricing: 'exact',
    })
    expect(modelRate('gemini-3.6-flash-high', '2026-12-31')).toMatchObject({ input: 0.75 })
    expect(modelRate('gemini-3.6-flash-high', '2027-01-01')).toMatchObject({ input: 1.5 })
    expect(modelRate('gpt-6.2-astra', '2026-11-18')).toMatchObject({
      input: 8,
      cachedInput: 0.4,
      output: 40,
      pricing: 'exact',
      longContext: { input: 16, cachedInput: 0.8, output: 60 },
    })
  })

  it('prices the models of November and December 2026 as their makers list them', () => {
    expect(modelRate('gpt-6.3-astra', '2026-12-29')).toEqual({
      input: 8,
      cachedInput: 0.4,
      output: 40,
      pricing: 'exact',
      longContext: { input: 16, cachedInput: 0.8, output: 60 },
    })
    // The launch price of Gemini 4 Carbon and the promotion of GPT-5.6 Sol ended with November.
    expect(modelRate('gemini-4-carbon-high', '2026-11-30')).toMatchObject({ input: 2, output: 10 })
    expect(modelRate('gemini-4-carbon-high', '2026-12-01')).toMatchObject({ input: 4, output: 20 })
    expect(modelRate('gpt-5.6-sol', '2026-11-30')).toMatchObject({ input: 4, output: 20 })
    expect(modelRate('gpt-5.6-sol', '2026-12-01')).toMatchObject({
      input: 5,
      cachedInput: 0.5,
      output: 30,
    })
    expect(modelRate('gemini-4-neon', '2026-12-29')).toMatchObject({ input: 3, output: 15 })
    expect(modelRate('gemini-helium', '2026-12-29')).toMatchObject({ input: 1.5, output: 7.5 })
  })

  it('prices every model in current local histories exactly', () => {
    const current = [
      'claude-opus-5-6',
      'claude-opus-5-5',
      'claude-opus-5',
      'claude-sonnet-5-6',
      'claude-sonnet-5-5',
      'claude-fable-5-2',
      'claude-fable-5-1',
      'claude-fable-5',
      'claude-opus-4-8',
      'gpt-6.3-astra',
      'gpt-6.2-astra',
      'gpt-6.2-sol',
      'gpt-6-astra',
      'gpt-6.1-terra',
      'gpt-6.1-sol',
      'gpt-6-sol',
      'gpt-6-luna',
      'gpt-5.6-sol',
      'gpt-5.6-luna',
      'grok-4.7',
      'grok-4.6',
      'gemini-4-carbon-high',
      'gemini-4-argon-medium',
      'gemini-4-neon-high',
      'gemini-4-hydrogen',
      'gemini-helium',
      'gemini-3.6-flash-high',
      'gemini-3.1-pro-high',
    ]
    const unpriced = current.filter((model) => modelRate(model, '2026-10-17')?.pricing !== 'exact')
    expect(unpriced).toEqual([])
  })

  it('marks a price the records cannot match exactly as an estimate', () => {
    const haiku = modelRate('claude-haiku-5-5', '2026-10-17')!
    expect(haiku.pricing).toBe('family')
    const usage = tokens({ uncachedInputTokens: 1_000_000, outputTokens: 1_000_000 })
    expect(priceEntry(haiku, usage, false).estimatedCostUsd).toBeCloseTo(0.6, 8)
    expect(priceEntry(haiku, usage, true).estimatedCostUsd).toBeCloseTo(3, 8)
  })

  it('estimates a named variant at its model price but never guesses a new version', () => {
    expect(modelRate('gpt-5.1-codex-mini', '2026-08-08')).toMatchObject({
      input: 1.25,
      pricing: 'family',
    })
    expect(modelRate('claude-opus-4-9', '2026-08-08')).toBeUndefined()
    expect(modelRate('private-model', '2026-08-08')).toBeUndefined()
    // No public page prices Codex's auto-review model.
    expect(modelRate('codex-auto-review', '2026-10-17')).toBeUndefined()
  })

  it('applies long-context rates and charges cache writes from the input rate', () => {
    const rate = modelRate('gpt-5.6-sol', '2026-08-08')!
    const usage = tokens({ uncachedInputTokens: 1_000_000, outputTokens: 1_000_000 })
    expect(priceEntry(rate, usage, false).estimatedCostUsd).toBeCloseTo(24, 8)
    expect(priceEntry(rate, usage, true).estimatedCostUsd).toBeCloseTo(38, 8)

    const writes = tokens({
      cacheWrite5mInputTokens: 1_000_000,
      cacheWrite1hInputTokens: 1_000_000,
    })
    const claude = modelRate('claude-opus-4-8', '2026-08-08')!
    expect(priceEntry(claude, writes, false).estimatedCostUsd).toBeCloseTo(5 * 1.25 + 5 * 2, 8)
    expect(priceEntry(null, usage, false)).toEqual({
      pricing: 'unpriced',
      estimatedCostUsd: 0,
      cacheSavingsUsd: 0,
    })
  })

  it('nets the cache-write surcharge out of what cache reads saved', () => {
    const claude = modelRate('claude-opus-4-8', '2026-08-08')!
    const reads = tokens({ cachedInputTokens: 1_000_000 })
    expect(priceEntry(claude, reads, false).cacheSavingsUsd).toBeCloseTo(5 - 0.5, 8)

    const traffic = tokens({
      cachedInputTokens: 1_000_000,
      cacheWrite5mInputTokens: 1_000_000,
      cacheWrite1hInputTokens: 1_000_000,
    })
    // Reads save 4.50; 5-minute writes cost 0.25 x 5 extra and 1-hour writes 1 x 5.
    expect(priceEntry(claude, traffic, false).cacheSavingsUsd).toBeCloseTo(4.5 - 1.25 - 5, 8)
  })

  it('cites a source for every price and lists each model once per effective date', () => {
    const seen = new Set<string>()
    for (const price of MODEL_PRICES) {
      expect(price.source).toMatch(/^https:\/\//u)
      expect(price.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/u)
      for (const model of price.models) {
        expect(normalizeModelId(model)).toBe(model)
        const key = `${model}@${price.effectiveFrom ?? ''}`
        expect(seen.has(key)).toBe(false)
        seen.add(key)
      }
    }
  })
})

describe('the price beside a listed model', () => {
  it('is found under its id, and for an alias by its family and generation', () => {
    expect(listPrice({ id: 'gpt-6.1-sol' }, '2026-12-01')).toEqual({ input: 2, output: 10 })
    expect(
      listPrice({ id: 'opus', family: 'claude-opus', generation: '5.5' }, '2026-12-01'),
    ).toEqual({ input: 4, output: 20 })
    expect(
      listPrice(
        { id: 'claude-fable-5-1[1m]', family: 'claude-fable', generation: '5.1' },
        '2026-12-01',
      ),
    ).toEqual({ input: 10, output: 50 })
  })

  it('is left out where nothing lists the model', () => {
    expect(listPrice({ id: 'my-own-model' }, '2026-12-01')).toBeUndefined()
    expect(
      listPrice({ id: 'opus', family: 'claude-opus', generation: '9' }, '2026-12-01'),
    ).toBeUndefined()
  })
})
