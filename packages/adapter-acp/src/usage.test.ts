import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { Streamer } from './events.js'
import { PromptResultSchema, SessionUpdateSchema } from './protocol.js'
import { acpSessionUsage, acpTurnUsage } from './usage.js'

describe('ACP usage extensions', () => {
  it('normalizes the draft end-turn token categories', () => {
    expect(
      acpTurnUsage(
        {
          totalTokens: 53_000,
          inputTokens: 35_000,
          outputTokens: 12_000,
          thoughtTokens: 5_000,
          cachedReadTokens: 5_000,
          cachedWriteTokens: 1_000,
        },
        'kimi-code/k3',
      ),
    ).toEqual({
      model: 'kimi-code/k3',
      inputTokens: 35_000,
      cachedInputTokens: 5_000,
      outputTokens: 17_000,
      reasoningTokens: 5_000,
      totalTokens: 53_000,
      inputIncludesCached: true,
    })
  })

  it('keeps session context separate while accepting cumulative USD cost', () => {
    expect(
      acpSessionUsage(
        { used: 53_000, size: 200_000, cost: { amount: 0.045, currency: 'USD' } },
        'kimi-code/k3',
      ),
    ).toEqual({
      model: 'kimi-code/k3',
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 53_000,
      cumulative: true,
      contextWindow: 200_000,
      costUsd: 0.045,
    })
  })

  it('reads a whole first message as Kilo sent it', () => {
    // Captured from kilo 7.11.3 on 2026-12-30: the answer to "Say hi" on a free model.
    const captured = JSON.parse(
      readFileSync(new URL('./fixtures/first-message-kilo-7.11.3.json', import.meta.url), 'utf8'),
    )
    const [said, used] = captured.updates.map((update: unknown) =>
      SessionUpdateSchema.parse(update),
    )
    const streamer = new Streamer('t1')
    expect(streamer.translate(said)).toMatchObject([
      { type: 'item.started', item: { text: 'Hi!' } },
    ])
    expect(acpSessionUsage(used)).toMatchObject({ totalTokens: 13_272, contextWindow: 256_000 })
    expect(acpTurnUsage(PromptResultSchema.parse(captured.result).usage)).toMatchObject({
      inputTokens: 13_272,
      outputTokens: 4,
      reasoningTokens: 1,
    })
  })
})
