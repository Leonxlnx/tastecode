import { connection, pairing } from '../state/app'
import type { AreaAction, AreaActions, AreaStart } from './areas'

function check(action: AreaAction) {
  const current = pairing.get()
  if (
    !current ||
    current.secret ||
    connection.status.get().phase !== 'open' ||
    current.key !== action.owner
  )
    throw new Error('Reconnect to this computer first.')
}

export const actions: AreaActions = {
  'push.status': (action) => {
    check(action)
    if (typeof action.foreground !== 'boolean') throw new Error('Missing app state.')
    return connection.request('alerts.status', { foreground: action.foreground }, 5000)
  },
  'push.register': (action) => {
    check(action)
    const { grant, publicKey, binding, needs, finished, deviceId } = action
    if (
      typeof deviceId !== 'string' ||
      pairing.get()?.deviceId !== deviceId ||
      typeof grant !== 'string' ||
      !/^[A-Za-z0-9_-]{80,768}$/.test(grant) ||
      typeof publicKey !== 'string' ||
      typeof binding !== 'string' ||
      ![binding, publicKey].every((key) => /^[A-Za-z0-9_-]{43}$/.test(key)) ||
      typeof needs !== 'boolean' ||
      typeof finished !== 'boolean'
    )
      throw new Error('Invalid alert settings.')
    return connection.request(
      'alerts.register',
      { grant, publicKey, binding, needs, finished },
      5000,
    )
  },
  'push.local': (action) => {
    check(action)
    const { chat, kind } = action
    if (
      typeof chat !== 'string' ||
      (kind !== 'input' && kind !== 'approval' && kind !== 'finished' && kind !== 'failed')
    )
      throw new Error('Invalid alert.')
    return connection.request('alerts.local', { chat, kind }, 3000)
  },
  'push.unregister': (action) => {
    check(action)
    const { proof } = action
    if (proof !== undefined && (typeof proof !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(proof)))
      throw new Error('Invalid removal receipt.')
    return connection.request('alerts.unregister', proof ? { proof } : {}, 3000)
  },
}

export const start: AreaStart = () => undefined
