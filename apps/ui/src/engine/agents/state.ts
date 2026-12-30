/**
 * The window's `Agent[]` from what the engine has read: one agent per roster source, its
 * accounts with their sign-in and limits, its models, efforts and permission modes, and what
 * it can do. Pure: the service gathers the reads, this only maps them, so it is tested with
 * plain data.
 */
import type { Agent, AgentAccount, AgentModel, ChatMode, SignInTerminal } from '@yolren/contracts'
import type { Capabilities, Model, ProviderId } from '../core/dev'
import { DEFAULT_ACCOUNT, type ProviderAccount, type SourceDetail } from '../core/roster'
import type { Source } from '../core/types'
import {
  limitsOf,
  live,
  resetsOf,
  rowsOf,
  standingOf,
  windowFull,
  type LimitSource,
} from './limits'
import { givenLabel, PROVIDER_DEFAULT } from './words'

/** What `auth.status` said for one account, or why it could not say. */
export type AuthRead = { signedIn: boolean; email?: string; plan?: string } | { problem: string }

/** A sign-in under way for one account. */
export type SigningIn = {
  phase: 'starting' | 'browser'
  loginId?: string
  cli?: boolean
  /** Given up by the person before its page was known. */
  cancelled?: boolean
  /** The sign-ins that ended while this one's id was not known yet. */
  ended?: string[]
}

/** Why an action on an account did not work, and when it was said. `signIn`: a sign-in did
    not, which a sign-in that holds settles. */
export type Problem = { text: string; at: number; signIn?: boolean }

export type AgentsInput = {
  sources: readonly Source[]
  detail: (id: string) => SourceDetail | undefined
  accounts: (provider: ProviderId) => readonly ProviderAccount[]
  activeAccount: (provider: ProviderId) => string | undefined
  /** By `accountKey(source, account)`. */
  auth: ReadonlyMap<string, AuthRead>
  signing: ReadonlyMap<string, SigningIn>
  /** The accounts that have just signed in and are read again, by `accountKey`. Absent: none. */
  arriving?: ReadonlySet<string>
  /** What each CLI sign-in under way shows, by `accountKey`. Absent: none. */
  terminals?: ReadonlyMap<string, SignInTerminal>
  /** The accounts spending a limit reset now, by `accountKey`. Absent: none. */
  resetting?: ReadonlySet<string>
  /** What each account's open limit-reset dialog shows, by `accountKey`. Absent: none. */
  resetTerminals?: ReadonlyMap<string, SignInTerminal>
  /** What went wrong with an account's sign-in or another action on it, by `accountKey`. */
  problems: ReadonlyMap<string, Problem>
  /** Why a provider's last new account could not be added. Absent: none failed. */
  addProblems?: ReadonlyMap<ProviderId, string>
  /** By `limitKey(provider, account)`, with when they were read. */
  limits: ReadonlyMap<string, { source: LimitSource; readAt: number }>
  now: number
}

export const accountKey = (source: string, account: string) => `${source}@${account}`
export const limitKey = (provider: ProviderId, account: string) => `${provider}@${account}`

/** The permission modes a source can run, most careful first (spec 4.6). Capabilities not
    declared yet count as absent. */
export function modesOf(capabilities: Capabilities | undefined): ChatMode[] {
  const modes: ChatMode[] = []
  if (capabilities?.approvals && capabilities.askFirst !== false) modes.push('ask')
  modes.push('auto')
  if (capabilities?.autoReview === true) modes.push('review')
  modes.push('full')
  return modes
}

/** A model as the window lists it. */
export function modelOf(model: Model): AgentModel {
  const effort =
    model.defaultReasoningEffort && model.reasoningEfforts.includes(model.defaultReasoningEffort)
      ? model.defaultReasoningEffort
      : undefined
  return {
    id: model.id,
    name: model.displayName,
    ...(model.description ? { description: model.description } : {}),
    ...(model.isDefault ? { default: true } : {}),
    efforts: [...model.reasoningEfforts],
    ...(effort ? { effort } : {}),
    ...(model.images !== undefined ? { images: model.images } : {}),
    ...(model.audio ? { audio: true } : {}),
    ...(model.family ? { family: model.family } : {}),
    ...(model.released ? { released: model.released } : {}),
    ...(model.price ? { price: model.price } : {}),
    ...(model.deprecated ? { deprecated: true } : {}),
  }
}

function accountOf(
  input: AgentsInput,
  source: Source,
  detail: SourceDetail,
  id: string,
  listed: ProviderAccount | undefined,
): AgentAccount {
  const key = accountKey(source.id, id)
  const read = input.auth.get(key)
  const signing = input.signing.get(key)
  const terminal = input.terminals?.get(key)
  const problem =
    input.problems.get(key)?.text ?? (read && 'problem' in read ? read.problem : undefined)
  const metered = detail.kind === 'connection'
  // Until its own check answers, the default account goes by what the provider list said.
  const known =
    read && 'signedIn' in read
      ? read.signedIn
      : metered || id === DEFAULT_ACCOUNT
        ? source.auth === 'authenticated'
          ? true
          : source.auth === 'unauthenticated'
            ? false
            : null
        : null
  // A sign-in that has just ended well: that it was signed out before says nothing any more.
  const signedIn = known === false && input.arriving?.has(key) ? null : known
  const email = (read && 'email' in read ? read.email : undefined) ?? listed?.email
  const plan = (read && 'plan' in read ? read.plan : undefined) ?? listed?.plan
  const label = givenLabel(id, listed?.label)
  const held =
    detail.kind === 'provider' ? input.limits.get(limitKey(source.ref.provider, id)) : undefined
  // As they stand now: a window whose reset has passed shows as started over, not as it was read.
  const limits =
    signedIn && !metered
      ? limitsOf(rowsOf(held?.source)).map((limit) => live(limit, input.now))
      : []
  const resets = signedIn && !metered ? resetsOf(rowsOf(held?.source)) : undefined
  // Offered only where the agent declares a reset dialog of its own and a window is full now.
  const resetInAgent =
    signedIn === true &&
    !metered &&
    !!source.capabilities?.limitResetCommand &&
    windowFull(rowsOf(held?.source), input.now)
  const resetTerminal = input.resetTerminals?.get(key)
  const account: AgentAccount = {
    id,
    builtIn: id === DEFAULT_ACCOUNT,
    signedIn,
    ...(label ? { label } : {}),
    ...(email ? { email } : {}),
    ...(plan ? { plan } : {}),
    ...(metered ? { metered: true } : {}),
    limits,
    ...(held ? { readAt: held.readAt } : {}),
    standing: 'unknown',
    ...(signing ? { signingIn: signing.phase } : {}),
    ...(signing && terminal ? { signInTerminal: terminal } : {}),
    ...(problem ? { problem } : {}),
    ...(resets ? { resets } : {}),
    ...(input.resetting?.has(key) ? { resetting: true } : {}),
    ...(resetInAgent ? { resetInAgent: true } : {}),
    ...(resetTerminal ? { resetTerminal } : {}),
  }
  const { standing, until } = standingOf(account, input.now)
  account.standing = standing
  if (until !== undefined) account.until = until
  return account
}

/** Whether a source's plan limits can be read: only a provider's own accounts have them
    (`usage.summary`), and not when the provider said it reports none. */
function reportsLimits(input: AgentsInput, detail: SourceDetail, provider: ProviderId) {
  if (detail.kind !== 'provider') return false
  for (const [key, held] of input.limits)
    if (
      key.startsWith(`${provider}@`) &&
      held.source.status === 'unavailable' &&
      held.source.reason === 'unsupported'
    )
      return false
  return true
}

/** How long an install command may be to be shown for typing: a longer one (a script's
    encoded payload) is something to run, not to read, and its page says how instead. */
const TYPABLE = 100
const typable = (command: string | undefined): command is string =>
  !!command && command.length <= TYPABLE && !/[\r\n]/.test(command)

export function agentsOf(input: AgentsInput): Agent[] {
  const out: Agent[] = []
  for (const source of input.sources) {
    const detail = input.detail(source.id)
    if (!detail) continue
    const provider = source.ref.provider
    const multiple = detail.kind === 'provider' && source.capabilities?.multipleAccounts === true
    const listed = multiple ? input.accounts(provider) : []
    const ids = listed.length ? listed.map((account) => account.id) : [DEFAULT_ACCOUNT]
    const active = (multiple ? input.activeAccount(provider) : undefined) ?? DEFAULT_ACCOUNT
    const capabilities = source.capabilities
    const setup = detail.setup
    const usable = source.models.filter((model) => !model.deprecated)
    const own = (usable.length ? usable : source.models).map(modelOf)
    const accounts = ids.map((id) =>
      accountOf(
        input,
        source,
        detail,
        id,
        listed.find((account) => account.id === id),
      ),
    )
    // A custom harness that lists no models still runs whatever it's set up to (as in the
    // classic client), and so does an agent that is signed in: signed out it lists none either,
    // and there it's the sign-in that is missing. A provider without models has nothing to pick.
    const unnamed =
      detail.kind === 'harness'
        ? source.modelsState !== 'loading'
        : detail.kind === 'agent' &&
          source.modelsState === 'ready' &&
          accounts.some((account) => account.signedIn === true)
    const models =
      own.length === 0 && unnamed
        ? [{ id: '', ...PROVIDER_DEFAULT, default: true, efforts: [] }]
        : own
    out.push({
      id: source.id,
      name: source.name,
      installed: source.installed,
      ...(source.version ? { version: source.version } : {}),
      active: ids.includes(active) ? active : DEFAULT_ACCOUNT,
      chosen: ids.includes(active) ? active : DEFAULT_ACCOUNT,
      accounts,
      logo: detail.mark,
      models,
      modelsState: source.modelsState,
      modes: modesOf(capabilities),
      can: {
        accounts: multiple,
        images: capabilities?.images === true || capabilities?.imageFiles === true,
        // Only an agent that asks has questions to turn off.
        questions: capabilities?.userInput === true,
        stop: capabilities?.interrupt === true,
        plan: capabilities?.plan !== undefined,
        ...(capabilities?.askFirst === false ? { ask: false } : {}),
        ...(reportsLimits(input, detail, provider) ? {} : { limits: false }),
      },
      ...(setup && (setup.installCommand || setup.installUrl)
        ? {
            install: {
              ...(typable(setup.installCommand) ? { command: setup.installCommand } : {}),
              url: setup.installUrl,
            },
          }
        : {}),
      ...(setup ? { login: setup.login === 'app' ? ('browser' as const) : ('cli' as const) } : {}),
      // Whichever way it opens (by itself, or its link through the app).
      ...(setup?.loginOpensBrowser !== undefined ? { loginOpensPage: true } : {}),
      ...(detail.problem ? { problem: detail.problem } : {}),
      ...(multiple && input.addProblems?.has(provider)
        ? { addProblem: input.addProblems.get(provider)! }
        : {}),
    })
  }
  return out
}
