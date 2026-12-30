// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { ChatHelper } from '@yolren/contracts'
import { endOf } from './asked'

it('ends a subagent that was sent on after a rest when it ended, not after the time it worked', () => {
  const helper: ChatHelper = { item: 'a', state: 'done', at: 1_000, ms: 10_000 }
  // An older server says only how long it worked.
  expect(endOf(helper)).toBe(11_000)
  expect(endOf({ ...helper, ended: 611_000 })).toBe(611_000)
})
