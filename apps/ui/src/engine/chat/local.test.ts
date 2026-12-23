import { describe, expect, it } from 'vitest'
import type { Kept } from '../core/types'
import { createLocal } from './local'

function memory(): Kept {
  const all = new Map<string, string>()
  return {
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

describe('what the chat half keeps on this machine', () => {
  // A chat's tab, its draft and its place in a sorted list are kept under the window's id.
  it('knows every chat by the window’s id after a restart, however many there are', () => {
    const kept = memory()
    const local = createLocal(kept)
    for (let n = 0; n < 1_200; n += 1) local.alias(`ui-${n}`, `th-${n}`)
    for (let n = 0; n < 600; n += 1) local.setKind(`th-${n}`, 'side')

    const next = createLocal(kept)
    expect(next.aliased('ui-0')).toBe('th-0')
    expect(next.uiId('th-0')).toBe('ui-0')
    expect(next.kind('th-0')).toBe('side')
    expect(next.aliased('ui-1199')).toBe('th-1199')
  })

  it('forgets a chat that is deleted', () => {
    const kept = memory()
    const local = createLocal(kept)
    local.alias('ui-1', 'th-1')
    local.setKind('th-1', 'inline')
    local.setUnread('th-1', true)
    local.forget('th-1')

    const next = createLocal(kept)
    expect(next.aliased('ui-1')).toBeUndefined()
    expect(next.kind('th-1')).toBeUndefined()
    expect(next.unread('th-1')).toBe(false)
  })

  it('keeps the newest unread marks', () => {
    const kept = memory()
    const local = createLocal(kept)
    for (let n = 0; n < 501; n += 1) local.setUnread(`th-${n}`, true)
    const next = createLocal(kept)
    expect(next.unread('th-0')).toBe(false)
    expect(next.unread('th-500')).toBe(true)
  })
})
