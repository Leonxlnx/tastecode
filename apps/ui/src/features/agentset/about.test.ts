// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { contextOf, factsOf } from './about'

const model = { id: 'm', name: 'M', efforts: [] as string[] }
const bars = (id: string, more: Partial<Parameters<typeof factsOf>[0]>) => {
  const fact = factsOf({ ...model, ...more }).find((one) => one.id === id)
  return fact && 'bars' in fact ? fact.bars : undefined
}

describe('what is known about a model', () => {
  it('lists only what is known', () => {
    expect(factsOf(model)).toEqual([])
    expect(
      factsOf({
        ...model,
        description: 'M with 1M context · Best for everyday tasks',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        price: { input: 4, output: 20 },
        tiers: [{ id: 'ultracode', name: 'Ultracode' }],
        released: '2026-09-22',
      }),
    ).toEqual([
      { id: 'effort', label: 'Effort', bars: 5 },
      { id: 'cost', label: 'Cost', bars: 4 },
      { id: 'context', label: 'Context', value: '1M' },
      { id: 'extras', label: 'Also', value: 'Ultracode' },
      { id: 'released', label: 'Released', value: 'September 2026' },
    ])
  })

  it('holds one agent’s models against another’s', () => {
    expect(bars('effort', { efforts: ['low', 'medium', 'high'] })).toBe(3)
    expect(bars('effort', { efforts: ['high'] })).toBe(3)
    expect(bars('effort', { efforts: ['low', 'high', 'ultra'] })).toBe(5)
    // A way of working, not a level.
    expect(bars('effort', { efforts: ['low', 'medium', 'persistent'] })).toBe(2)
    const cost = (output: number) => bars('cost', { price: { input: 1, output } })
    expect([0.5, 6, 10, 20, 50].map(cost)).toEqual([1, 2, 3, 4, 5])
  })

  it('leaves the ordinary way of being served out of the extras', () => {
    const tiers = [
      { id: 'standard', name: 'Standard' },
      { id: 'fast', name: 'Fast' },
    ]
    expect(factsOf({ ...model, tiers, tier: 'standard' })).toEqual([
      { id: 'extras', label: 'Also', value: 'Fast' },
    ])
  })

  it('knows the context window from the agent, or from the words about the model', () => {
    expect(factsOf({ ...model, context: 256_000 })).toEqual([
      { id: 'context', label: 'Context', value: '256K' },
    ])
    expect(contextOf('Opus 5.5 with 1M context · Best for everyday tasks')).toBe('1M')
    expect(contextOf('A 200k-token context window')).toBe('200K')
    expect(contextOf('Most capable for your hardest tasks')).toBeUndefined()
    expect(contextOf()).toBeUndefined()
  })
})
