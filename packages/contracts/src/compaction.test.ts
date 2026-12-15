import { describe, expect, it } from 'vitest'
import {
  CapabilitiesSchema,
  ContextControlSchema,
  DomainEventSchema,
  UsageSchema,
} from './domain.js'

const control = { windows: [200_000], compaction: true, compactionOff: false }
const reading = {
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  totalTokens: 38_000,
  contextWindow: 200_000,
}

describe('compaction', () => {
  it('is something an engine may declare it can do on request', () => {
    expect(ContextControlSchema.parse({ ...control, compactNow: true }).compactNow).toBe(true)
    // Engines that said nothing still parse, and are not asked.
    expect(ContextControlSchema.parse(control).compactNow).toBeUndefined()
    expect(ContextControlSchema.safeParse({ ...control, compactNow: 'yes' }).success).toBe(false)
  })

  it('travels with the capabilities', () => {
    const capabilities = CapabilitiesSchema.parse({
      steer: false,
      fork: false,
      interrupt: true,
      reasoningItems: false,
      approvals: true,
      images: false,
      context: { ...control, compactNow: true },
    })
    expect(capabilities.context?.compactNow).toBe(true)
  })

  it('carries the size before on the reading after', () => {
    const event = DomainEventSchema.parse({
      type: 'usage.updated',
      usage: { ...reading, compactedFrom: 740_000 },
    })
    expect(event.type === 'usage.updated' && event.usage.compactedFrom).toBe(740_000)
    expect(UsageSchema.parse(reading).compactedFrom).toBeUndefined()
    expect(UsageSchema.safeParse({ ...reading, compactedFrom: -1 }).success).toBe(false)
    expect(UsageSchema.safeParse({ ...reading, compactedFrom: 1.5 }).success).toBe(false)
  })
})
