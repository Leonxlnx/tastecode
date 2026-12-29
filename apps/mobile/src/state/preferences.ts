import type { ResultOf } from '@harness/contracts'
import type { Connection } from '../link/connection'
import { Store } from '../store'

type Values = ResultOf<'preferences.get'>
export const preferences = new Store<Values | null>(null)
export const whileWorking = () => preferences.get()?.whileWorking ?? 'queue'

export function watchPreferences(connection: Connection) {
  let revision = 0
  const received = (values: Values | null) => {
    revision++
    preferences.set(values)
  }
  const read = () => {
    const current = ++revision
    void connection.request('preferences.get', {}).then(
      (values) => {
        if (current === revision) received(values)
      },
      () => {
        if (current === revision) received(null)
      },
    )
  }
  connection.status.subscribe(() => {
    if (connection.status.get().phase !== 'open') received(null)
  })
  connection.onOpen(read)
  connection.onGap(read)
  connection.on('preferences.changed', received)
  if (connection.status.get().phase === 'open') read()
}
