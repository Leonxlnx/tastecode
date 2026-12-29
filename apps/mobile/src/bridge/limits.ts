import type { ProviderId } from '@harness/contracts'
import { catalog, limits, pairing } from '../state/app'
import type { Source } from '../state/catalog'
import { limitKey, type LimitTarget } from '../state/limits'
import { flag, required } from '../state/schedules'
import { limitsView } from '../view/automation'
import { providerLook } from '../view/provider-mark'
import type { AreaActions, AreaStart } from './areas'

/** Every offered account once, in the order of the model picker. */
function accounts(): Map<string, { target: LimitTarget; source: Source }> {
  const found = new Map<string, { target: LimitTarget; source: Source }>()
  for (const source of catalog.state.get().sources) {
    // A key or an outside agent has no plan of its own to report on.
    if (source.agent || source.connectionId) continue
    const target = { provider: source.provider, accountId: source.accountId }
    const key = limitKey(target)
    if (!found.has(key)) found.set(key, { target, source })
  }
  return found
}

/** The accounts are known a moment after the link opens; a page can be there before them. */
function offered(): Promise<void> {
  const known = () => catalog.state.get().status === 'ready' || catalog.state.get().sources.length
  if (known()) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = catalog.state.subscribe(() => {
      if (known()) done()
    })
    const timer = setTimeout(() => done(), 15_000)
    const done = () => {
      clearTimeout(timer)
      stop()
      resolve()
    }
  })
}

export function limitRows() {
  const all = accounts()
  const order = [...all.keys()]
  const rows = [...limits.state.get()].map(([key, reading]) => {
    const [provider, account] = key.split('|') as [ProviderId, string]
    const look = providerLook(provider)
    return {
      id: key,
      provider,
      account,
      title: all.get(key)?.source.name ?? look.label,
      mark: look.mark,
      /** In the model picker; an account of an agent that is not shown there is on its own page. */
      offered: all.has(key),
      reading: reading.reading,
      ...limitsView(reading),
    }
  })
  return rows.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
}

export const actions: AreaActions = {
  /** Answers when every account was read; the rows come as each one is. */
  'limits.show': async (a) => {
    const now = a.now !== undefined && flag(a, 'now')
    if (a.provider) {
      const provider = required(a, 'provider') as ProviderId
      const account = a.accountId ? required(a, 'accountId') : undefined
      await limits.show([{ provider, accountId: account }], now)
    } else {
      await offered()
      await limits.show(
        [...accounts().values()].map(({ target }) => target),
        now,
      )
    }
    return null
  },
}

export const start: AreaStart = (update) => {
  let sent = ''
  let key = pairing.get()?.key
  const push = () => {
    const rows = limitRows()
    const text = JSON.stringify(rows)
    if (text === sent) return
    sent = text
    update('limits', rows)
  }
  limits.state.subscribe(push)
  // Names and order come from there.
  catalog.state.subscribe(() => limits.state.get().size && push())
  pairing.subscribe(() => {
    const next = pairing.get()?.key
    if (next === key) return
    key = next
    limits.forget()
    // The screens drop everything of the last computer themselves.
    sent = '[]'
  })
}
