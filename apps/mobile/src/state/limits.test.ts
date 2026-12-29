import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Limits, tightest } from './limits'

const NOW = 1_800_000_000_000
beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date'] }))
afterEach(() => void vi.useRealTimers())

const ready = (usedPercent: number, checkedAt: number, resetsAt = NOW + 3_600_000) => {
  const limits = [{ id: 'five', label: '5 hours', usedPercent, resetsAt }]
  return { limitSource: { status: 'ready', checkedAt, limits }, limits }
}
/** Answers each intent when the test says so. */
function computer() {
  const asked: { provider: string; intent: string; answer: (value: unknown) => void }[] = []
  const request = vi.fn(
    (_: string, params: { provider: string; intent: string }) =>
      new Promise((answer) => asked.push({ ...params, answer })),
  )
  const limits = new Limits({ request } as never)
  const shown = (key: string) => {
    const reading = limits.state.get().get(key)
    return reading && [reading.limits[0]?.usedPercent, reading.reading]
  }
  return { asked, limits, shown }
}
const settle = () => new Promise((resolve) => setImmediate(resolve))

it("shows yesterday's reading at once and replaces it with the one it asks for", async () => {
  const { asked, limits, shown } = computer()
  const done = limits.show([{ provider: 'antigravity' }])
  asked[0]!.answer(ready(3.5, NOW - 14 * 3_600_000, NOW - 1000))
  await settle()
  expect(shown('antigravity|default')).toEqual([3.5, true])
  expect(asked.map((a) => a.intent)).toEqual(['visible', 'refresh'])
  asked[1]!.answer(ready(9.6, NOW))
  await done
  expect(shown('antigravity|default')).toEqual([9.6, false])
})

it('leaves the vendor alone when the values are a moment old', async () => {
  const { asked, limits, shown } = computer()
  const done = limits.show([{ provider: 'codex' }])
  asked[0]!.answer(ready(5, NOW - 20_000))
  await done
  expect(asked).toHaveLength(1)
  expect(shown('codex|default')).toEqual([5, false])
})

it('does not let a slow agent hold up the others', async () => {
  const { asked, limits, shown } = computer()
  void limits.show([{ provider: 'antigravity' }, { provider: 'claude-code', accountId: 'work' }])
  asked.find((a) => a.provider === 'claude-code')!.answer(ready(7, NOW))
  await settle()
  expect(shown('claude-code|work')).toEqual([7, false])
  expect(shown('antigravity|default')).toEqual([undefined, true])
})

it('shares one read between two pages', async () => {
  const { asked, limits } = computer()
  const pages = [limits.show([{ provider: 'grok' }]), limits.show([{ provider: 'grok' }])]
  asked[0]!.answer(ready(67, NOW))
  await Promise.all(pages)
  expect(asked).toHaveLength(1)
})

it('tries a failed account again when the person asks', async () => {
  const { asked, limits } = computer()
  const done = limits.show([{ provider: 'antigravity' }], true)
  asked[0]!.answer({ limitSource: { status: 'unavailable', reason: 'failed' }, limits: [] })
  await settle()
  expect(asked[1]!.intent).toBe('retry')
  asked[1]!.answer(ready(1, NOW))
  await done
})

it('keeps nothing of the computer it left', async () => {
  const { asked, limits } = computer()
  const done = limits.show([{ provider: 'codex' }])
  limits.forget()
  asked[0]!.answer(ready(5, NOW))
  await done
  expect(limits.state.get().size).toBe(0)
})

it('names the window that stops the whole account first', () => {
  const window = (id: string, usedPercent: number, more = {}) => ({
    id,
    label: id,
    usedPercent,
    ...more,
  })
  const limits = [
    window('session', 20),
    window('week', 40),
    window('one model', 90, { overall: false }),
    window('credits', 0, { valueLabel: '4 credits' }),
    window('over', 99, { resetsAt: NOW - 1 }),
  ]
  expect(tightest(limits, NOW)?.id).toBe('week')
  expect(tightest([], NOW)).toBeUndefined()
})
