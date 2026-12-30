/**
 * Something kept per chat in the window's storage, under one key as
 * `{ [chat]: { ...value, at } }`: the newest `most` chats are kept, the oldest go first.
 * Storage that can't be read reads as nothing kept; storage that is full or off keeps nothing
 * (what's unsent then lives as long as the window does).
 *
 * A chat box's draft is kept this way (kept.ts), and so is anything else a chat holds that
 * you haven't sent yet.
 */
import { keepStorageSoon } from '../../engine/lib/keep-storage'

export type Stamped = { at: number }

export function perChat<T extends Stamped>(
  key: string,
  /** One chat's value as it was read, or null when it isn't one. */
  valid: (raw: unknown) => T | null,
  most: number,
) {
  function read(): Record<string, T> {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      const kept: Record<string, T> = {}
      for (const [chat, value] of Object.entries(raw as Record<string, unknown>)) {
        const one = valid(value)
        if (one) kept[chat] = one
      }
      return kept
    } catch {
      return {}
    }
  }

  function write(kept: Record<string, T>) {
    const newest = Object.entries(kept)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, most)
    try {
      if (newest.length === 0) localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify(Object.fromEntries(newest)))
      keepStorageSoon()
    } catch {
      // Storage full or off: it lives as long as the window does.
    }
  }

  return { read, write }
}
