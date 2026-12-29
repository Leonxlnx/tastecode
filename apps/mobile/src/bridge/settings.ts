import type { MethodName, ParamsOf, ResultOf } from '@harness/contracts'
import { catalog, connection, pairing } from '../state/app'
import { flag, required, type Fields } from '../state/schedules'
import type { AreaActions } from './areas'

function ask<M extends MethodName>(method: M, params: ParamsOf<M>): Promise<ResultOf<M>> {
  if (connection.status.get().phase !== 'open') throw new Error('Connect to your computer first.')
  return connection.request(method, params)
}
function scope(a: Fields) {
  const key = required(a, 'source')
  const source = catalog.state.get().sources.find((s) => s.key === key)
  if (!source) throw new Error('Choose an available agent.')
  return {
    provider: source.provider,
    accountId: source.accountId,
    projectPath: required(a, 'projectPath'),
  }
}
function target(a: Fields) {
  return { ...scope(a), serverId: required(a, 'serverId') }
}

// Keep handles scoped to the paired computer, account, project and server.
const signIns = new Map<string, { handle: string; expires: number }>()
function signInKey(a: Fields, id: string) {
  return JSON.stringify([pairing.get()?.key, a.source, a.projectPath, id])
}
export function waitingForSignIn(a: Fields, id: string, authenticated: boolean) {
  const key = signInKey(a, id)
  const pending = signIns.get(key)
  if (!pending) return false
  if (authenticated || pending.expires <= Date.now()) {
    signIns.delete(key)
    return false
  }
  return true
}

export const settingsActions: AreaActions = {
  'automation.computer': () => ask('system.info', {}),
  'automation.github': async (a) => {
    try {
      return { ...(await ask('github.accounts', {})), editable: true }
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !/unknown method|not available from a phone/i.test(error.message)
      )
        throw error
      const { account } = await ask('pullRequests.list', { refresh: a.refresh === true })
      return {
        available: account.available,
        editable: false,
        accounts: account.login
          ? [{ login: account.login, active: true, ok: account.authenticated }]
          : [],
      }
    }
  },
  'automation.githubLogin': () => ask('github.login', {}),
  'automation.githubProgress': () => ask('github.progress', {}),
  'automation.githubCancel': () => ask('github.cancel', {}),
  'automation.githubSwitch': (a) => ask('github.switch', { login: required(a, 'login') }),
  'automation.githubLogout': (a) => ask('github.logout', { login: required(a, 'login') }),
  'automation.rebuild': () => ask('usage.resetHistory', {}),
  'automation.preference': (a) => {
    const field = required(a, 'field')
    const value = a.value
    if (field === 'thinking' || field === 'bullets')
      return ask('preferences.update', { changes: { [field]: flag(a, 'on') } })
    if (field === 'notify' && (value === 'all' || value === 'needs-you' || value === 'off'))
      return ask('preferences.update', { changes: { notify: value } })
    if (field === 'whileWorking' && (value === 'queue' || value === 'now'))
      return ask('preferences.update', { changes: { whileWorking: value } })
    if (field === 'limitDisplay' && (value === 'used' || value === 'remaining'))
      return ask('preferences.update', { changes: { limitDisplay: value } })
    throw new Error('Choose a setting from the list.')
  },
  'automation.sidebar': () => ask('sidebar.settings', {}),
  'automation.archive': (a) => {
    const days = a.days
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > 90)
      throw new Error('Choose up to 90 days.')
    return ask(
      'sidebar.updateSettings',
      days ? { mode: 'inbox', autoSettleDays: days } : { mode: 'classic' },
    )
  },
  'automation.pinProject': (a) =>
    ask('projects.pin', { path: required(a, 'path'), pinned: flag(a, 'on') }),
  'automation.sources': () =>
    catalog.state.get().sources.map((s) => ({ id: s.key, title: s.name })),
  'automation.installSkill': (a) =>
    ask('skills.installFromFolder', { ...scope(a), folderPath: required(a, 'folderPath') }),
  'automation.reloadServers': (a) => ask('mcp.reload', scope(a)),
  'automation.serverLogin': async (a) => {
    const params = target(a)
    const key = signInKey(a, params.serverId)
    if (waitingForSignIn(a, params.serverId, false)) return {}
    const { loginId } = await ask('mcp.startOAuth', params)
    if (!loginId) throw new Error('Try signing in again.')
    signIns.set(key, { handle: loginId, expires: Date.now() + 16 * 60_000 })
    return {}
  },
  'automation.serverCancel': async (a) => {
    const params = target(a)
    const key = signInKey(a, params.serverId)
    const pending = signIns.get(key)
    if (!pending) return {}
    try {
      await ask('mcp.cancelOAuth', { ...params, loginId: pending.handle })
      signIns.delete(key)
    } catch (error) {
      // Keep the handle across a dropped link. An expired handle on a live
      // connection must not keep the sign-in page waiting forever.
      if (connection.status.get().phase === 'open') signIns.delete(key)
      throw error
    }
    return {}
  },
  'automation.serverLogout': (a) => ask('mcp.signOut', target(a)),
  'automation.serverRemove': (a) => ask('mcp.remove', target(a)),
  'automation.serverRemoveAll': (a) => ask('mcp.removeInherited', target(a)),
  'automation.serverHide': (a) =>
    ask('mcp.add', { ...scope(a), server: { id: required(a, 'serverId'), enabled: false } }),
  'automation.serverSave': (a) => {
    const editing = a.serverId !== undefined
    const id = required(a, editing ? 'serverId' : 'name').trim()
    if (!editing && !/^[a-zA-Z0-9._-]{1,128}$/.test(id))
      throw new Error('Use letters, numbers, dots, dashes or underscores.')
    const url = required(a, 'url', 'address').trim()
    if (!/^https:\/\/[^\s@?#]+$/i.test(url))
      throw new Error('Enter an HTTPS address without sign-in details or a query.')
    const headers: Record<string, { source: 'literal'; value: string }> = Object.create(null)
    if (a.header || a.value) {
      const header = required(a, 'header', 'header name').trim()
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(header) || !/^https:\/\//i.test(url))
        throw new Error('Use an HTTPS address and a valid header name.')
      headers[header] = { source: 'literal', value: required(a, 'value', 'header value') }
    }
    return ask(editing ? 'mcp.update' : 'mcp.add', {
      ...scope(a),
      server: { id, enabled: true, transport: { type: 'http', url, headers } },
    })
  },
}
