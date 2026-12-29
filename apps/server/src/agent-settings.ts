import { randomUUID } from 'node:crypto'
import { spawnOwned } from '@harness/proc/kill'
import { systemProgram } from '@harness/proc/locate'
import {
  methods,
  DEFAULT_ACCOUNT_ID,
  ProviderIdSchema,
  type ProviderId,
  type MethodName,
  type ComposerDefaults,
  type DetectedAccountHome,
  type ParamsOf,
} from '@harness/contracts'

export { agentMethods } from './phone-policy.js'

export function settingsResult(method: MethodName, value: unknown) {
  if (
    /^providers\.(update)?(context|runtime)Settings$/i.test(method) &&
    value &&
    typeof value === 'object'
  ) {
    value = Object.fromEntries(
      Object.entries(value).filter(([key]) => ProviderIdSchema.safeParse(key).success),
    )
  }
  if (method === 'auth.useApiKey') return { signedIn: true }
  if (method === 'auth.startLogin') return { loginId: methods[method].result.parse(value).loginId }
  if (method === 'providers.updates') {
    return {
      updates: methods[method].result
        .parse(value)
        .updates.map(({ error, updateUrl: _updateUrl, ...item }) => ({
          ...item,
          ...(error ? { error: 'Could not check for updates.' } : {}),
        })),
    }
  }
  return methods[method].result.parse(value)
}

export function offeredHome(
  input: ParamsOf<'accounts.create'>,
  detect: () => readonly DetectedAccountHome[],
) {
  const { provider, home } = input
  if (
    home.kind === 'existing' &&
    !detect().some((row) => row.provider === provider && row.home === home.path)
  )
    throw new Error('Choose a folder found on this computer.')
  return home
}

export function onlyProvider(input: unknown, install = false) {
  if (
    !input ||
    typeof input !== 'object' ||
    Object.keys(input).some((k) => k !== 'provider' && !(install && k === 'agent'))
  )
    throw new Error('Choose a provider.')
  return { ...input, columns: 80, rows: 24 }
}

// The app-login callback listens on this computer. Never forward the OAuth
// URL (including its state) to the phone or pass it through a command shell.
export async function openLoginPage(raw: string) {
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password)
    throw new Error('Invalid sign-in page.')
  const [file, ...args] =
    process.platform === 'win32'
      ? [systemProgram('rundll32'), 'url.dll,FileProtocolHandler']
      : [process.platform === 'darwin' ? '/usr/bin/open' : systemProgram('xdg-open')]
  await new Promise<void>((resolve, reject) => {
    const child = spawnOwned(file!, [...args, url.href], { stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error('Could not open the sign-in page.')),
    )
  })
}

// A socket may drop while the browser is open. Keep only a random cancellation
// handle on the phone and scope it to the paired device and exact account.
export class PhoneLogins {
  private entries = new Map<string, { device: string; handle: string; login: string }>()
  take(device: string) {
    const cancelled = []
    for (const [key, row] of this.entries) {
      if (row.device !== device) continue
      this.entries.delete(key)
      const [provider, account] = JSON.parse(key) as [ProviderId, string]
      cancelled.push({ provider, account, login: row.login })
    }
    return cancelled
  }
  private key(provider: string, account = 'default') {
    return JSON.stringify([provider, account])
  }
  remember(device: string, provider: string, account: string | undefined, login: string) {
    const handle = randomUUID()
    this.entries.set(this.key(provider, account), { device, handle, login })
    return handle
  }
  pending(device: string, provider: string, account?: string) {
    const row = this.entries.get(this.key(provider, account))
    return row?.device === device ? row.handle : undefined
  }
  resolve(device: string, provider: string, account: string | undefined, handle: string) {
    const row = this.entries.get(this.key(provider, account))
    if (!row || row.device !== device || row.handle !== handle)
      throw new Error('Sign-in is no longer active.')
    return row.login
  }
  end(provider: string, account: string | undefined, login: string | null) {
    const key = this.key(provider, account)
    if (this.entries.get(key)?.login === login) this.entries.delete(key)
  }
}

export function keepComposerChoices(
  previous: ComposerDefaults | null,
  next: ComposerDefaults,
): ComposerDefaults {
  const { perSource: _ignored, ...choice } = next
  if (!previous) return choice
  const { perSource = [], ...last } = previous
  const same = (a: ComposerDefaults) =>
    a.provider === choice.provider &&
    a.agent === choice.agent &&
    a.connectionId === choice.connectionId &&
    (a.accountId ?? 'default') === (choice.accountId ?? 'default')
  const rest = [last, ...perSource].filter((row) => !same(row)).slice(0, 200)
  return rest.length ? { ...choice, perSource: rest } : choice
}

/**
 * A choice that names no account means the one new chats start on, as `thread.start` has it:
 * the desktop's names none, and a phone lists every account as its own source.
 */
export function onActiveAccount(
  defaults: ComposerDefaults | null,
  active: (provider: ProviderId) => string,
): ComposerDefaults | null {
  if (!defaults || defaults.accountId || defaults.agent || defaults.connectionId) return defaults
  const accountId = active(defaults.provider)
  return accountId === DEFAULT_ACCOUNT_ID ? defaults : { ...defaults, accountId }
}

/** An explicit account change must win over the last chat's account. */
export function activeComposerChoice(
  previous: ComposerDefaults | null,
  input: ParamsOf<'accounts.setActive'>,
) {
  if (
    !previous ||
    previous.provider !== input.provider ||
    previous.agent ||
    previous.connectionId ||
    (previous.accountId ?? 'default') === input.accountId
  )
    return previous
  const kept = previous.perSource?.find(
    (row) =>
      row.provider === input.provider &&
      !row.agent &&
      !row.connectionId &&
      (row.accountId ?? 'default') === input.accountId,
  )
  return keepComposerChoices(
    previous,
    kept ?? { ...previous, accountId: input.accountId, approval: 'ask' },
  )
}
