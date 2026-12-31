import type {
  Capabilities,
  LostBackground,
  MethodName,
  ProviderId,
  ProviderRuntimeOption,
  ProviderSetup,
  ProviderSourceShape,
  ProviderStatus,
  ResultOf,
  ThreadBackground,
  ThreadInboxStatus,
  ThreadLifecycle,
} from '@harness/contracts'
import {
  arrayOf,
  enumValidator,
  isBoolean,
  isFiniteNumber,
  isNonnegativeInteger,
  isRecord,
  isString,
  objectValidator,
  optional,
} from './fast-validation.js'

/** Parse startup-critical replies without waiting for the full contract chunk. */
export function parseStartupMethodResult<M extends MethodName>(
  method: M,
  value: unknown,
): ResultOf<M> | undefined {
  if (method === 'projects.list') return parseProjectsListResult(value) as ResultOf<M> | undefined
  if (method === 'providers.list') return parseProvidersListResult(value) as ResultOf<M> | undefined
  return undefined
}

const isProviderId = enumValidator<ProviderId>({
  codex: true,
  'claude-code': true,
  grok: true,
  cursor: true,
  opencode: true,
  antigravity: true,
  pi: true,
  acp: true,
  api: true,
})
const isInboxStatus = enumValidator<ThreadInboxStatus>({
  starting: true,
  working: true,
  queued: true,
  approval: true,
  input: true,
  failed: true,
  ready: true,
  idle: true,
})
const isActive = objectValidator<Extract<ThreadLifecycle, { state: 'active' }>>({
  state: (value) => value === 'active',
  keepActive: isBoolean,
  wokeAt: optional(isNonnegativeInteger),
})
const isSettled = objectValidator<Extract<ThreadLifecycle, { state: 'settled' }>>({
  state: (value) => value === 'settled',
  settledAt: isNonnegativeInteger,
  reason: enumValidator<Extract<ThreadLifecycle, { state: 'settled' }>['reason']>({
    manual: true,
    inactivity: true,
    change_request: true,
  }),
})
const isSnoozed = objectValidator<Extract<ThreadLifecycle, { state: 'snoozed' }>>({
  state: (value) => value === 'snoozed',
  snoozedAt: isNonnegativeInteger,
  wakeAt: isNonnegativeInteger,
})
const lifecycleValidators = {
  active: isActive,
  settled: isSettled,
  snoozed: isSnoozed,
} satisfies Record<ThreadLifecycle['state'], (value: unknown) => boolean>
const isLifecycle = (value: unknown): boolean => {
  if (
    !isRecord(value) ||
    typeof value['state'] !== 'string' ||
    !Object.hasOwn(lifecycleValidators, value['state'])
  )
    return false
  return lifecycleValidators[value['state'] as ThreadLifecycle['state']](value)
}

const isContextControl = objectValidator<NonNullable<Capabilities['context']>>({
  windows: (value) =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((window) => Number.isSafeInteger(window) && window > 0),
  compaction: isBoolean,
  compactionOff: isBoolean,
  defaultCompactAt: optional(
    (value) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100,
  ),
  latestCompactAt: optional(
    (value) => typeof value === 'number' && Number.isInteger(value) && value >= 10 && value <= 99,
  ),
})
const isRuntimeOption = objectValidator<ProviderRuntimeOption>({
  id: isNonEmptyString,
  label: isNonEmptyString,
  description: optional(isString),
})
const isCapabilities = objectValidator<Capabilities>({
  steer: isBoolean,
  fork: isBoolean,
  interrupt: isBoolean,
  reasoningItems: isBoolean,
  approvals: isBoolean,
  askFirst: optional(isBoolean),
  limitResetCommand: optional(
    objectValidator<NonNullable<Capabilities['limitResetCommand']>>({
      args: (value) =>
        Array.isArray(value) &&
        value.length > 0 &&
        value.length <= 4 &&
        value.every((arg) => typeof arg === 'string' && arg.length > 0 && arg.length <= 40),
    }),
  ),
  userInput: optional(isBoolean),
  autoReview: optional(isBoolean),
  images: isBoolean,
  imageFiles: optional(isBoolean),
  context: optional(isContextControl),
  subagents: optional(
    enumValidator<NonNullable<Capabilities['subagents']>>({ summary: true, progress: true }),
  ),
  subagentTranscript: optional(isBoolean),
  subagentStop: optional(isBoolean),
  multipleAccounts: optional(isBoolean),
  runtimes: optional(
    (value) => Array.isArray(value) && value.length > 0 && value.every(isRuntimeOption),
  ),
  plan: optional(
    enumValidator<NonNullable<Capabilities['plan']>>({ native: true, instructed: true }),
  ),
})
const isSetup = objectValidator<ProviderSetup>({
  installUrl: isUrl,
  installCommand: optional(isString),
  installLine: optional(isString),
  installNeeds: optional(isString),
  login: enumValidator<ProviderSetup['login']>({ app: true, provider: true }),
  loginOpensBrowser: optional(isBoolean),
})
const isSourceShape = objectValidator<ProviderSourceShape>({
  agent: enumValidator<ProviderSourceShape['agent']>({
    none: true,
    optional: true,
    required: true,
  }),
  connection: isBoolean,
  direct: isBoolean,
})
const isProvider = objectValidator<ProviderStatus>({
  id: isProviderId,
  displayName: isString,
  installed: isBoolean,
  version: optional(isString),
  auth: enumValidator<ProviderStatus['auth']>({
    authenticated: true,
    unauthenticated: true,
    unknown: true,
  }),
  capabilities: optional(isCapabilities),
  setup: optional(isSetup),
  problem: optional(isString),
  source: optional(isSourceShape),
})
type Project = ResultOf<'projects.list'>['projects'][number]
const isBackground = objectValidator<ThreadBackground>({
  agents: isNonnegativeInteger,
  workflows: optional(isNonnegativeInteger),
  commands: isNonnegativeInteger,
  since: isFiniteNumber,
  newestCommandAt: optional(isFiniteNumber),
})
const isLostBackground = objectValidator<LostBackground>({
  count: (value) => isNonnegativeInteger(value) && value > 0,
  names: (value) =>
    Array.isArray(value) &&
    value.length <= 5 &&
    value.every((name) => isString(name) && name.length <= 200),
})
const isSession = objectValidator<Project['sessions'][number]>({
  id: isString,
  title: isString,
  provider: isProviderId,
  agent: optional(isString),
  connectionId: optional(isString),
  accountId: optional(isNonEmptyString),
  continuedFrom: optional(isNonEmptyString),
  createdAt: isFiniteNumber,
  running: isBoolean,
  runningElsewhere: optional(isBoolean),
  pinned: optional(isBoolean),
  pinOrder: optional(isString),
  status: optional(isInboxStatus),
  unread: optional(isBoolean),
  stopped: optional(isBoolean),
  goesOnSoon: optional(isBoolean),
  background: optional(isBackground),
  lostBackground: optional(isLostBackground),
  writingBeside: optional(arrayOf(isNonEmptyString)),
  lifecycle: optional(isLifecycle),
  closedAt: optional(isFiniteNumber),
  worktreeBranch: optional(isString),
  worktreePath: optional(isNonEmptyString),
  model: optional(isNonEmptyString),
  lastActiveAt: optional(isFiniteNumber),
  lastSaid: optional((value) => typeof value === 'string' && value.length <= 200),
})
const isProject = objectValidator<Project>({
  path: isString,
  name: isString,
  pinned: isBoolean,
  createdAt: isFiniteNumber,
  chat: optional(isBoolean),
  missing: optional(isBoolean),
  sessions: arrayOf(isSession),
})
const isProjectsList = objectValidator<ResultOf<'projects.list'>>({
  projects: arrayOf(isProject),
  revision: optional(isNonnegativeInteger),
})
const isProvidersList = objectValidator<ResultOf<'providers.list'>>({
  providers: arrayOf(isProvider),
})

/** Validate the largest common response without making a second 10,000-row object graph. */
export function parseProjectsListResult(value: unknown): ResultOf<'projects.list'> | undefined {
  return isProjectsList(value) ? value : undefined
}
export function parseProvidersListResult(value: unknown): ResultOf<'providers.list'> | undefined {
  return isProvidersList(value) ? value : undefined
}
function isNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0
}
function isUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false
  try {
    new URL(value)
    return true
  } catch {
    return false
  }
}
