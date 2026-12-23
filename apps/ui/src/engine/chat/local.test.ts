import { describe, expect, it } from 'vitest'
import type { Kept } from '../core/types'
import { createLocal } from './local'

function storage(): Kept {
  const all = new Map<string, string>()
  return {
    getItem: (key) => all.get(key) ?? null,
    setItem: (key, value) => void all.set(key, value),
  }
}

describe('what the chat half keeps on this machine', () => {
  // A chat's tab, its draft and its place in a sorted list are kept under the window's id.
  it('knows every chat by the window’s id after a restart, however many there are', () => {
    const kept = storage()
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
    const kept = storage()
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
    const kept = storage()
    const local = createLocal(kept)
    for (let n = 0; n < 501; n += 1) local.setUnread(`th-${n}`, true)
    const next = createLocal(kept)
    expect(next.unread('th-0')).toBe(false)
    expect(next.unread('th-500')).toBe(true)
  })
})

describe('what two windows of the app keep of their chats', () => {
  it('keeps what each wrote, whichever writes last', () => {
    const kept = storage()
    const main = createLocal(kept)
    const side = createLocal(kept)
    // A side chat started in the popped-out window, an ordinary one in the main window.
    side.alias('ui-side', 'th-side')
    side.setKind('th-side', 'side')
    main.alias('ui-main', 'th-main')
    main.setUnread('th-main', true)
    side.setKind('th-editor', 'inline')
    side.setUnread('th-other', true)

    main.reload()
    for (const one of [main, side, createLocal(kept)]) {
      expect(one.aliased('ui-side')).toBe('th-side')
      expect(one.aliased('ui-main')).toBe('th-main')
      expect(one.uiId('th-side')).toBe('ui-side')
      expect(one.kind('th-side')).toBe('side')
      expect(one.kind('th-editor')).toBe('inline')
      expect(one.unread('th-main')).toBe(true)
      expect(one.unread('th-other')).toBe(true)
    }
  })

  it('keeps what this window made when the storage takes no more', () => {
    const main = createLocal({ getItem: () => null, setItem: () => undefined })
    main.alias('ui-1', 'th-1')
    main.setKind('th-1', 'side')
    main.reload()
    expect(main.aliased('ui-1')).toBe('th-1')
    expect(main.kind('th-1')).toBe('side')
  })

  it('takes away only what one of them let go', () => {
    const kept = storage()
    const main = createLocal(kept)
    const side = createLocal(kept)
    main.alias('ui-1', 'th-1')
    main.setUnread('th-1', true)
    side.alias('ui-2', 'th-2')
    side.setKind('th-2', 'side')
    // The main window deletes the other window's chat, and that window reads the main one's.
    main.forget('th-2')
    side.setUnread('th-1', false)

    const later = createLocal(kept)
    expect(later.aliased('ui-1')).toBe('th-1')
    expect(later.unread('th-1')).toBe(false)
    expect(later.aliased('ui-2')).toBeUndefined()
    expect(later.kind('th-2')).toBeUndefined()
  })
})
