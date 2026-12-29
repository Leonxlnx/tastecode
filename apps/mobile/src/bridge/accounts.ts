import { providerLook } from '../view/provider-mark'
import type { MethodName, ParamsOf, ProviderId, ResultOf } from '@harness/contracts'
import { IndeterminateError } from '../link/errors'
import { connection, catalog, pairing } from '../state/app'
import { required, flag } from '../state/schedules'
import type { AreaAction, AreaActions, AreaStart } from './areas'

export function ask<M extends MethodName>(method: M, params: ParamsOf<M>) {
  if (connection.status.get().phase !== 'open') throw new Error('Connect to your computer first.')
  return connection.request(method, params)
}

// Writes, especially credentials, never enter the link's offline queue.
export async function write<M extends MethodName>(
  method: M,
  params: ParamsOf<M> | { provider: ProviderId; agent?: string },
): Promise<ResultOf<M>> {
  try {
    // The link keeps the original route alive until this write answers. Only reads can wait.
    return await ask(method, params as ParamsOf<M>)
  } catch (error) {
    if (error instanceof IndeterminateError)
      throw new Error('The computer did not confirm the change. Check before you try again.')
    throw error
  } finally {
    // It can have signed someone in or out.
    recheck()
  }
}
const provider = (a: AreaAction) => required(a, 'provider') as ProviderId
const target = (a: AreaAction) => ({
  provider: provider(a),
  ...(a.agent ? { agent: required(a, 'agent') } : {}),
  ...(a.accountId ? { accountId: required(a, 'accountId') } : {}),
})

function modelService() {
  if (!connection.modelConnections || connection.status.get().phase !== 'open')
    throw Error('This computer does not offer API connections.')
  return connection.modelConnections
}

/**
 * What takes seconds to learn: a sign-in check starts the agent's own tool, and an update check
 * goes to the internet. The pages show what was last known, and hear when the answer differs.
 */
const slow = {
  computer: undefined as string | undefined,
  signedIn: new Map<string, { value: boolean | undefined; at: number }>(),
  updates: undefined as ResultOf<'providers.updates'> | undefined,
  updatesAt: 0,
  running: new Set<string>(),
  waiting: [] as (() => void)[],
  changed: () => {},
}
/** Each check is a process on the computer, and a person can have many accounts. */
const AT_ONCE = 3
/** A page is read again after every change on it; that is no reason to start the tools again. */
const SLOW_AGAIN_MS = 30_000

function slowOf() {
  const computer = pairing.get()?.key
  if (slow.computer !== computer) {
    slow.computer = computer
    slow.signedIn.clear()
    slow.updates = undefined
    slow.updatesAt = 0
    slow.running.clear()
    slow.waiting = []
  }
  return slow
}

/** What was known about sign-ins is still shown, but asked again at the next look. */
function recheck() {
  for (const known of slow.signedIn.values()) known.at = 0
}

/** Runs one slow check beside the page, and tells the pages when it found something new. */
function behind(key: string, check: () => Promise<boolean>) {
  const state = slowOf()
  const computer = state.computer
  if (state.running.has(key)) return
  state.running.add(key)
  const run = () =>
    void check()
      .catch(() => false)
      .then((differs) => {
        if (computer !== pairing.get()?.key) return
        state.running.delete(key)
        state.waiting.shift()?.()
        if (differs) state.changed()
      })
  if (state.running.size > AT_ONCE) state.waiting.push(run)
  else run()
}

const signInKey = (params: ParamsOf<'auth.status'>) =>
  JSON.stringify([params.provider, params.agent ?? '', params.accountId ?? 'default'])

/** Whether an account is signed in, as last known; `undefined` as long as nobody said. */
function signIn(params: ParamsOf<'auth.status'>) {
  const state = slowOf()
  const key = signInKey(params)
  const known = state.signedIn.get(key)
  if (!known || Date.now() - known.at > SLOW_AGAIN_MS)
    behind(key, async () => {
      const value = await ask('auth.status', params).then(
        (auth) => auth.signedIn,
        () => undefined,
      )
      if (state.computer !== pairing.get()?.key) return false
      state.signedIn.set(key, { value, at: Date.now() })
      return !known || known.value !== value
    })
  return { value: known?.value, checking: !known }
}

async function readUpdates(refresh: boolean) {
  const state = slowOf()
  const computer = state.computer
  const next = await ask('providers.updates', { refresh })
  if (computer !== pairing.get()?.key) return false
  const differs = JSON.stringify(next.updates) !== JSON.stringify(state.updates?.updates ?? [])
  state.updates = next
  state.updatesAt = Date.now()
  return differs
}

async function directory(refresh = false) {
  const { updatesAt } = slowOf()
  if (!refresh && Date.now() - updatesAt > SLOW_AGAIN_MS)
    behind('updates', () => readUpdates(false))
  const [list, roster, accounts, found, , connections, acp] = await Promise.all([
    ask('providers.list', {}),
    ask('providers.roster', {}),
    ask('accounts.list', {}),
    ask('accounts.detect', {}).catch(() => undefined),
    // Asked for by hand, the page waits for it.
    refresh ? readUpdates(true).catch(() => false) : false,
    connection.modelConnections?.list({}).catch(() => undefined),
    ask('acp.agents', {}).catch(() => undefined),
  ])
  const direct = list.providers.filter((p) =>
    p.source ? p.source.direct && !p.source.connection : !['acp', 'api'].includes(p.id),
  )
  const keys = roster.keys ?? direct.map((p) => p.id)
  const pools = new Map<ProviderId, ResultOf<'accounts.pool'>>()
  if (found)
    await Promise.all(
      direct
        .filter((p) => p.installed && keys.includes(p.id))
        .map(async (p) => {
          const pool = await ask('accounts.pool', { provider: p.id }).catch(() => undefined)
          if (pool) pools.set(p.id, pool)
        }),
    )
  // Some agents say who is signed in only when their account is asked, as the desktop does.
  // Plan limits read for the account already prove it.
  const signedIn = new Map<string, boolean | undefined>()
  const checking = new Set<string>()
  for (const p of direct) {
    if (!p.installed || !keys.includes(p.id) || p.auth !== 'unknown') continue
    const accountId = accounts.active[p.id] ?? 'default'
    const row = pools.get(p.id)?.accounts.find((item) => item.accountId === accountId)
    if (row?.status === 'ready' && row.windows.length > 0) signedIn.set(p.id, true)
    else {
      const known = signIn({
        provider: p.id,
        ...(accounts.accounts.some((item) => item.provider === p.id) ? { accountId } : {}),
      })
      signedIn.set(p.id, known.value)
      if (known.checking) checking.add(p.id)
    }
  }
  const updates = slowOf().updates
  const agents = direct.map((p) => {
    const pool = pools.get(p.id)
    const active = accounts.active[p.id] ?? 'default'
    const main = pool?.accounts.find((row) => row.accountId === active)
    const meter = main?.windows
      .filter((w) => !w.resetsAt || w.resetsAt > Date.now())
      .sort((a, b) => b.usedPercent - a.usedPercent)[0]
    const update = updates?.updates.find((item) => item.provider === p.id)
    return {
      id: p.id,
      mark: providerLook(p.id).mark,
      meter,
      apiKey: p.apiKey,
      signOut: p.signOut,
      provider: p.id,
      title: p.displayName,
      installed: p.installed,
      on: keys.includes(p.id),
      state: !p.installed
        ? 'Not installed'
        : p.auth === 'authenticated' || signedIn.get(p.id)
          ? 'Signed in'
          : p.auth === 'unauthenticated' || signedIn.get(p.id) === false
            ? 'Signed out'
            : checking.has(p.id)
              ? 'Checking sign-in…'
              : 'Installed',
      version: p.version,
      problem: p.problem,
      login: p.setup?.login,
      browser: p.setup?.loginOpensBrowser,
      install: !!p.setup?.installCommand,
      multiple: p.capabilities?.multipleAccounts === true,
      runtimes: p.capabilities?.runtimes,
      context: p.capabilities?.context,
      update: update?.updateAvailable ? (update.latestVersion ?? 'Available') : undefined,
      canUpdate: update?.canUpdate,
      active: accounts.active[p.id] ?? 'default',
      accounts: accounts.accounts
        .filter((row) => row.provider === p.id)
        .map(({ id, label, plan, managed, email }) => ({ id, label, plan, managed, email })),
      found: found?.found.filter((row) => row.provider === p.id).map(({ label }) => label) ?? [],
    }
  })
  const others = (acp?.agents ?? []).map((p) => ({
    id: 'acp:' + p.id,
    mark: providerLook('acp', p.id).mark,
    provider: 'acp',
    agent: p.id,
    title: p.name,
    installed: p.installed,
    on: keys.includes('acp:' + p.id),
    state: p.installed ? 'Installed' : 'Not installed',
    problem: p.problem,
    login: p.setup.login,
    browser: p.setup.loginOpensBrowser,
    signOut: p.signOut === true,
    multiple: false,
    install: !!p.setup.installCommand,
    accounts: [],
    found: [],
    active: 'default',
  }))
  return {
    agents: [...agents, ...others],
    connections: connections?.connections.map(
      ({
        id,
        displayName,
        preset,
        transport,
        baseUrl,
        defaultModel,
        enabled,
        credentialConfigured,
      }) => ({
        id,
        displayName,
        preset,
        transport,
        baseUrl,
        defaultModel,
        enabled,
        credentialConfigured,
      }),
    ),
    editable: !!found,
  }
}

export const actions: AreaActions = {
  'accounts.directory': (a) => directory(a.refresh === true),
  'accounts.roster': async (a) => {
    const owner = pairing.get()?.key
    const data = await directory()
    const id = required(a, 'id')
    if (!data.agents.some((row) => row.id === id)) throw new Error('Choose an agent.')
    const current =
      (await ask('providers.roster', {})).keys ?? data.agents.filter((p) => p.on).map((p) => p.id)
    const keys = new Set(current)
    if (flag(a, 'on')) keys.add(id)
    else keys.delete(id)
    if (owner !== pairing.get()?.key) throw new Error('The computer changed.')
    return write('providers.setRoster', { keys: [...keys] })
  },
  'accounts.members': async (a) => {
    const p = target(a)
    const listed = (await ask('accounts.list', { provider: p.provider })).accounts.filter(
      (row) => row.provider === p.provider,
    )
    const members = listed.length
      ? listed
      : [
          {
            id: 'default',
            label: required(a, 'title'),
            managed: false,
            email: undefined,
            plan: undefined,
          },
        ]
    const pool = await ask('accounts.pool', { provider: p.provider }).catch(() => undefined)
    return members.map((row) => {
      const active = pool?.accounts.find((m) => m.accountId === row.id)
      return {
        id: row.id,
        label: row.label,
        managed: row.managed,
        plan: active?.plan ?? row.plan,
        email: row.email,
        signedIn: signIn({ ...p, ...(listed.length ? { accountId: row.id } : {}) }).value,
        windows: active?.windows ?? [],
        recommended: pool?.recommended === row.id,
        stale: active?.stale,
      }
    })
  },
  'accounts.status': async (a) => {
    const p = target(a)
    const [auth, pool] = await Promise.all([
      ask('auth.status', p).catch(() => undefined),
      ask('accounts.pool', { provider: p.provider }).catch(() => undefined),
    ])
    const item = pool?.accounts.find((row) => row.accountId === (p.accountId ?? 'default'))
    if (auth) slowOf().signedIn.set(signInKey(p), { value: auth.signedIn, at: Date.now() })
    return {
      signedIn: auth?.signedIn,
      pendingLoginId: auth?.pendingLoginId,
      plan: item?.plan,
      stale: item?.stale,
      windows: item?.windows ?? [],
      recommended: pool?.recommended === (p.accountId ?? 'default'),
    }
  },
  'accounts.create': async (a) => {
    const owner = pairing.get()?.key
    const p = provider(a),
      label = required(a, 'label')
    const found = a.found
      ? (await ask('accounts.detect', {})).found.find(
          (row) => row.provider === p && row.label === a.found,
        )
      : undefined
    if (owner !== pairing.get()?.key) throw new Error('The computer changed.')
    if (a.found && !found) throw new Error('The computer no longer offers this folder.')
    return write('accounts.create', {
      provider: p,
      label,
      home: found ? { kind: 'existing', path: found.home } : { kind: 'managed' },
    })
  },
  'accounts.rename': (a) =>
    write('accounts.rename', {
      provider: provider(a),
      accountId: required(a, 'accountId'),
      label: required(a, 'label'),
    }),
  'accounts.remove': (a) =>
    write('accounts.remove', {
      provider: provider(a),
      accountId: required(a, 'accountId'),
      deleteHome: flag(a, 'deleteHome'),
    }),
  'accounts.active': (a) =>
    write('accounts.setActive', { provider: provider(a), accountId: required(a, 'accountId') }),
  'accounts.signOut': (a) => write('auth.signOut', target(a)),
  'accounts.key': (a) => write('auth.useApiKey', { ...target(a), apiKey: required(a, 'key') }),
  'accounts.login': (a) => write('auth.startLogin', target(a)),
  'accounts.cancel': (a) =>
    write('auth.cancelLogin', { ...target(a), loginId: required(a, 'loginId') }),
  'accounts.terminal': (a) =>
    a.job === 'install'
      ? write('providers.install', {
          provider: provider(a),
          ...(a.agent ? { agent: required(a, 'agent') } : {}),
        })
      : a.job === 'update'
        ? write('providers.update', { provider: provider(a) })
        : write('providers.launch', { ...target(a), columns: 80, rows: 24 }),
  'accounts.connection': async (a) => {
    const owner = pairing.get()?.key
    const id = required(a, 'id')
    const draft = {
      id,
      displayName: required(a, 'name'),
      baseUrl: required(a, 'address').trim(),
      preset: required(a, 'preset') as ParamsOf<'connections.upsert'>['preset'],
      transport: required(a, 'transport') as ParamsOf<'connections.upsert'>['transport'],
      enabled: flag(a, 'enabled'),
      ...(a.model ? { defaultModel: required(a, 'model') } : {}),
    }
    let url: URL
    try {
      url = new URL(draft.baseUrl)
    } catch {
      throw new Error('Enter a valid address.')
    }
    if (
      (url.protocol !== 'https:' && !(url.hostname === '127.0.0.1' && url.protocol === 'http:')) ||
      url.password ||
      url.username ||
      url.search ||
      url.hash
    )
      throw new Error(
        'Use HTTPS or local HTTP on 127.0.0.1, without credentials or query parameters.',
      )
    const previous = (await modelService().list({})).connections.find((row) => row.id === id)
    if (
      previous?.credentialConfigured &&
      (previous.baseUrl !== draft.baseUrl || previous.transport !== draft.transport) &&
      !a.key
    )
      throw new Error('Enter a new key for this address.')
    if (owner !== pairing.get()?.key) throw new Error('The computer changed.')
    const saved = await modelService().upsert(draft)
    if (
      saved.connection.id !== id ||
      saved.connection.baseUrl !== draft.baseUrl ||
      saved.connection.transport !== draft.transport
    )
      throw new Error('Review the saved address before adding the key.')
    if (owner !== pairing.get()?.key)
      throw new Error('The computer changed. Check whether the key was saved.')
    if (a.key)
      try {
        await modelService().setCredential({
          connectionId: id,
          apiKey: required(a, 'key'),
        })
      } catch {
        throw new Error('The computer did not confirm the key. Check the connection.')
      }
    return {}
  },
  'accounts.test': async (a) => {
    try {
      const { models } = await modelService().models({ connectionId: required(a, 'id') })
      return { models: models.map(({ id }) => ({ id })) }
    } catch {
      throw new Error('Check the saved address and key.')
    }
  },
  'accounts.delete': (a) => modelService().remove({ connectionId: required(a, 'id') }),
}
export const start: AreaStart = (update) => {
  let revision = 0
  const changed = () => update('accounts', ++revision)
  slow.changed = changed
  connection.on('agentSettings.changed', () => {
    changed()
    void catalog.load()
  })
  connection.on('composer.defaults', changed)
  connection.on('providers.roster', changed)
  connection.on('accounts.changed', () => {
    recheck()
    changed()
  })
}
