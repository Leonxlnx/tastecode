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
