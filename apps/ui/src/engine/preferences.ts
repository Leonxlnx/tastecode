import type { Connection } from './core/types'
import type { ResultOf } from './core/dev'

type Preferences = ResultOf<'preferences.get'>
const keys = {
  whileWorking: 'yolren.chat.whileWorking',
  limitDisplay: 'yolren.usage.limitDisplay',
  bullets: 'yolren.chat.bullets',
  thinking: 'yolren.chat.thinking',
  notify: 'yolren.notify',
} as const
let save: ((changes: Preferences) => void) | undefined
export function savePreference(changes: Preferences) {
  save?.(changes)
}

function local(): Preferences {
  const notify = localStorage.getItem(keys.notify)
  return {
    whileWorking: localStorage.getItem(keys.whileWorking) === 'now' ? 'now' : 'queue',
    limitDisplay: localStorage.getItem(keys.limitDisplay) === 'remaining' ? 'remaining' : 'used',
    bullets: localStorage.getItem(keys.bullets) !== 'off',
    thinking: localStorage.getItem(keys.thinking) !== 'off',
    notify: notify === 'needs-you' || notify === 'off' ? notify : 'all',
  }
}

// The existing stores still own the window's copy. Dispatch the same event they
// receive from a second window so a server push cannot echo a write back.
export function followPreferences(connection: Connection) {
  let supported = false
  let generation = 0
  const pending = new Map<string, number>()
  const apply = (values: Preferences) => {
    for (const field of Object.keys(keys) as (keyof Preferences)[]) {
      const value = values[field]
      if (value === undefined || pending.has(field)) continue
      const next = typeof value === 'boolean' ? (value ? 'on' : 'off') : value
      const key = keys[field]
      try {
        if (localStorage.getItem(key) === next) continue
        localStorage.setItem(key, next)
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: next }))
      } catch {
        /* The window can still use its own in-memory settings. */
      }
    }
  }
  async function read() {
    try {
      const values = await connection.request('preferences.get', {})
      supported = true
      apply(values)
      if (Object.keys(values).length < Object.keys(keys).length) {
        apply(
          await connection.request('preferences.update', { changes: local(), initialize: true }),
        )
      }
    } catch {
      /* A desktop with an older server keeps local settings. */
    }
  }
  save = (changes) => {
    if (!supported) return
    const id = ++generation
    for (const key of Object.keys(changes)) pending.set(key, id)
    void connection.request('preferences.update', { changes }).then(
      (result) => {
        for (const [key, owner] of pending) if (owner === id) pending.delete(key)
        apply(result)
      },
      () => {
        for (const [key, owner] of pending) if (owner === id) pending.delete(key)
        void read()
      },
    )
  }
  connection.on('preferences.changed', apply)
  connection.onResync(() => void read())
  void read()
}
