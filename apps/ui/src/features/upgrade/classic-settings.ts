/**
 * Once, on an install that ran the classic interface (0.5.1 and before, the same window
 * storage): the settings it kept there that mean the same here, with the same values, are
 * taken over. Read only: the classic keys stay as they are (an older version reads them
 * again after a rollback), and a setting already chosen here is never overwritten.
 * Imported early in main.tsx, before any module reads its own setting.
 *
 * Only exact matches are here. Classic settings with no exact match (theme, fonts, a
 * notification level this interface lacks, ...) are left for a product decision.
 */

/** Set once the classic settings have been looked at. */
export const MOVED_KEY = 'yolren.classic.moved'

type Same = { from: string; to: string; value: (classic: string) => string | null }

export const SAME: readonly Same[] = [
  // Code blocks wrap their long lines (classic code-wrap.ts, chat/highlight.ts): 'on' or
  // 'off' in both.
  {
    from: 'harness.codeWrap',
    to: 'yolren.chat.codeWrap',
    value: (classic) => (classic === 'on' || classic === 'off' ? classic : null),
  },
  // System notifications (classic chat-notifications.ts, chat/store.ts): 'off' and
  // 'needs-you' are the same in both. The classic 'needs-you-or-finished' has no exact
  // match ('all' here also tells about failed chats), so it isn't taken over.
  {
    from: 'harness.chatNotifications',
    to: 'yolren.notify',
    value: (classic) => (classic === 'off' || classic === 'needs-you' ? classic : null),
  },
]

export function moveClassicSettings(storage: Storage = localStorage) {
  try {
    if (storage.getItem(MOVED_KEY) !== null) return
    for (const one of SAME) {
      if (storage.getItem(one.to) !== null) continue
      const classic = storage.getItem(one.from)
      const value = classic === null ? null : one.value(classic)
      if (value !== null) storage.setItem(one.to, value)
    }
    storage.setItem(MOVED_KEY, '1')
  } catch {
    // Storage refused: nothing to take over.
  }
}

moveClassicSettings()
