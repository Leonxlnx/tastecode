import { TUNING_LABELS, tuningSearchId } from './settings/provider-tuning-search.js'
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import {
  IconCheck as Check,
  IconChevronDown as ChevronDown,
  IconRotate as RotateCcw,
} from '@tabler/icons-react'
import type {
  AccountContextSettings,
  AccountRuntimeSetting,
  AccountId,
  ApprovalMode,
  ContextControl,
  ProviderContextSettings,
  ProviderContextSettingsMap,
  ProviderId,
  ProviderRuntimeOption,
  ProviderRuntimeSettings,
  ProviderStatus,
} from '@harness/contracts'
import {
  reasoningEffortLadder,
  resolveReasoningEffort,
  type ModelChoice,
} from '../model-catalog.js'
import type { ProviderDefault } from '../provider-defaults.js'
import type { Transport } from '../../../ui/src/engine/lib/transport.js'
import { APPROVAL_MODES } from './approval-modes.js'
import { Menu, MenuItem } from './Menu.js'
import { formatModelName, getFriendlyEffortLabel } from './model-selector-utils.js'
import { Skeleton } from './Skeleton.js'
import { SettingsSegmented } from './settings/SettingsSegmented.js'
import '../styles/switch.css'
import '../styles/provider-tuning.css'

/** The contract's floor: compacting earlier than this leaves no room to work. */
const EARLIEST_COMPACT_AT = 10
const LATEST_COMPACT_AT = 99
/** Close enough to the engine's own point that the user surely meant it. */
const DEFAULT_SNAP = 1
const AUTO_WINDOW = 'auto'

type CompactAt = NonNullable<ProviderContextSettings['compactAt']>
type CompactionDraft = { value: number | undefined }

export type ContextSettingsState =
  | { phase: 'loading' }
  | { phase: 'ready'; settings: ProviderContextSettingsMap }
  | { phase: 'error'; message: string }

/** One provider's or account's context settings as the rows show them. */
export type ProviderContextState =
  | { phase: 'loading' }
  | { phase: 'ready'; settings: ProviderContextSettings | undefined }
  | { phase: 'error'; message: string }

export type AccountContextState =
  | { phase: 'loading' }
  | { phase: 'ready'; accounts: readonly AccountContextSettings[] }
  | { phase: 'error'; message: string }

function accountKey(provider: ProviderId, accountId: AccountId): string {
  return `${provider}@${accountId}`
}

function withAccountSettings(
  accounts: readonly AccountContextSettings[],
  entry: AccountContextSettings,
): AccountContextSettings[] {
  const others = accounts.filter(
    (each) => each.provider !== entry.provider || each.accountId !== entry.accountId,
  )
  const empty = entry.settings.window === undefined && entry.settings.compactAt === undefined
  return empty ? others : [...others, entry]
}

/**
 * The last saved settings each connection answered with. Settings › Providers
 * showed placeholders for these rows on every visit until the server answered;
 * it now opens on the last answer and reads again behind it. An edit made on
 * that answer before the read returns is newer than the read, so the read
 * does not replace it. Kept in memory for the session only.
 */
type KeptSettings = {
  context?: ProviderContextSettingsMap
  runtime?: ProviderRuntimeSettings
  accounts?: readonly AccountContextSettings[]
}
const keptSettings = new WeakMap<Transport, KeptSettings>()

function keptFor(transport: Transport): KeptSettings {
  let kept = keptSettings.get(transport)
  if (!kept) {
    kept = {}
    keptSettings.set(transport, kept)
  }
  return kept
}

/**
 * Further accounts' own context settings, kept by the server beside the
 * providers'. An account without any follows its provider's; edits show at
 * once and fall back to the last saved state when the server refuses them.
 */
export function useAccountContextSettings(transport: Transport, enabled: boolean) {
  const [state, setState] = useState<AccountContextState>(() => {
    const kept = keptSettings.get(transport)?.accounts
    return kept ? { phase: 'ready', accounts: kept } : { phase: 'loading' }
  })
  const [errors, setErrors] = useState<Record<string, string | undefined>>({})
  const confirmed = useRef<readonly AccountContextSettings[]>([])
  const updates = useRef<Record<string, number>>({})
  const edits = useRef(0)

  useEffect(() => {
    if (!enabled) return
    let live = true
    const kept = keptSettings.get(transport)?.accounts
    if (kept) confirmed.current = kept
    const editsBefore = edits.current
    void (async () => {
      try {
        const result = await transport.request('providers.accountContextSettings', {})
        if (!live || (kept && edits.current !== editsBefore)) return
        // An answer without the list, as from a server that only half knows the method, is none.
        const accounts = Array.isArray(result?.accounts) ? result.accounts : []
        keptFor(transport).accounts = accounts
        confirmed.current = accounts
        setState({ phase: 'ready', accounts })
      } catch (cause) {
        // A failed re-read leaves the last answer showing.
        if (live && !kept) setState({ phase: 'error', message: errorMessage(cause) })
      }
    })()
    return () => {
      live = false
    }
  }, [transport, enabled])

  const update = useCallback(
    (provider: ProviderId, accountId: AccountId, settings: ProviderContextSettings) => {
      const key = accountKey(provider, accountId)
      const show = (accounts: readonly AccountContextSettings[]) =>
        setState((current) => (current.phase === 'ready' ? { phase: 'ready', accounts } : current))
      const request = (updates.current[key] ?? 0) + 1
      updates.current[key] = request
      edits.current += 1
      setState((current) =>
        current.phase === 'ready'
          ? {
              phase: 'ready',
              accounts: withAccountSettings(current.accounts, { provider, accountId, settings }),
            }
          : current,
      )
      setErrors((current) => ({ ...current, [key]: undefined }))
      void (async () => {
        try {
          const { accounts } = await transport.request('providers.updateAccountContextSettings', {
            provider,
            accountId,
            settings,
          })
          keptFor(transport).accounts = accounts
          confirmed.current = accounts
          if (updates.current[key] === request) show(accounts)
        } catch (cause) {
          if (updates.current[key] !== request) return
          show(confirmed.current)
          setErrors((current) => ({ ...current, [key]: errorMessage(cause) }))
        }
      })()
    },
    [transport],
  )

  /** The account's own settings, else its provider's, as the rows show them. */
  const resolve = (
    providers: ContextSettingsState,
    provider: ProviderId,
    accountId: AccountId,
  ): ProviderContextState => {
    if (state.phase === 'error') return state
    if (state.phase === 'loading' || providers.phase === 'loading') return { phase: 'loading' }
    const own = state.accounts.find(
      (each) => each.provider === provider && each.accountId === accountId,
    )
    if (own) return { phase: 'ready', settings: own.settings }
    return providers.phase === 'ready'
      ? { phase: 'ready', settings: providers.settings[provider] }
      : providers
  }

  return {
    state,
    errors: (provider: ProviderId, accountId: AccountId) => errors[accountKey(provider, accountId)],
    update,
    resolve,
  }
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function withProviderSettings(
  map: ProviderContextSettingsMap,
  provider: ProviderId,
  settings: ProviderContextSettings,
): ProviderContextSettingsMap {
  const next = { ...map }
  if (settings.window === undefined && settings.compactAt === undefined) delete next[provider]
  else next[provider] = settings
  return next
}

/**
 * Context settings live on the server, because the server applies them at
 * launch. Edits show at once and fall back to the last saved state when the
 * server refuses them.
 */
export function useProviderContextSettings(transport: Transport, enabled: boolean) {
  const [state, setState] = useState<ContextSettingsState>(() => {
    const kept = keptSettings.get(transport)?.context
    return kept ? { phase: 'ready', settings: kept } : { phase: 'loading' }
  })
  const [errors, setErrors] = useState<Partial<Record<ProviderId, string>>>({})
  const confirmed = useRef<ProviderContextSettingsMap>({})
  const loads = useRef(0)
  // Per provider: saving one provider must not drop another's answer.
  const updates = useRef<Partial<Record<ProviderId, number>>>({})
  const edits = useRef(0)

  useEffect(() => {
    if (!enabled) return
    const load = ++loads.current
    const kept = keptSettings.get(transport)?.context
    if (kept) confirmed.current = kept
    setState((current) =>
      kept
        ? current.phase === 'ready' && current.settings === kept
          ? current
          : { phase: 'ready', settings: kept }
        : { phase: 'loading' },
    )
    const editsBefore = edits.current
    void (async () => {
      try {
        const settings = await transport.request('providers.contextSettings', {})
        if (loads.current !== load || (kept && edits.current !== editsBefore)) return
        keptFor(transport).context = settings
        confirmed.current = settings
        setState({ phase: 'ready', settings })
      } catch (cause) {
        // A failed re-read leaves the last answer showing.
        if (loads.current === load && !kept)
          setState({ phase: 'error', message: errorMessage(cause) })
      }
    })()
    return () => {
      loads.current += 1
    }
  }, [transport, enabled])

  const update = useCallback(
    (provider: ProviderId, settings: ProviderContextSettings) => {
      const show = (shown: ProviderContextSettings = {}) =>
        setState((current) =>
          current.phase === 'ready'
            ? { phase: 'ready', settings: withProviderSettings(current.settings, provider, shown) }
            : current,
        )
      const request = (updates.current[provider] ?? 0) + 1
      updates.current[provider] = request
      edits.current += 1
      show(settings)
      setErrors((current) => {
        if (current[provider] === undefined) return current
        const next = { ...current }
        delete next[provider]
        return next
      })
      void (async () => {
        try {
          const saved = await transport.request('providers.updateContextSettings', {
            provider,
            settings,
          })
          keptFor(transport).context = saved
          confirmed.current = saved
          if (updates.current[provider] === request) show(saved[provider])
        } catch (cause) {
          if (updates.current[provider] !== request) return
          show(confirmed.current[provider])
          setErrors((current) => ({ ...current, [provider]: errorMessage(cause) }))
        }
      })()
    },
    [transport],
  )

  return { state, errors, update }
}

type AccountRuntimeState =
  | { phase: 'loading' }
  | { phase: 'ready'; accounts: readonly AccountRuntimeSetting[] }
  | { phase: 'error'; message: string }

export type RuntimeSettingsState =
  | { phase: 'loading' }
  | { phase: 'ready'; settings: ProviderRuntimeSettings }
  | { phase: 'error'; message: string }

function withProviderRuntime(
  settings: ProviderRuntimeSettings,
  provider: ProviderId,
  runtime: string | null | undefined,
): ProviderRuntimeSettings {
  const next = { ...settings }
  if (runtime == null) delete next[provider]
  else next[provider] = runtime
  return next
}

/**
 * The runtime each provider's default account launches through, kept by the
 * server because the server starts every session, the phone's included. A
 * choice shows at once and falls back to the last saved one when the server
 * refuses it.
 */
export function useProviderRuntimeSettings(transport: Transport, enabled: boolean) {
  const [state, setState] = useState<RuntimeSettingsState>(() => {
    const kept = keptSettings.get(transport)?.runtime
    return kept ? { phase: 'ready', settings: kept } : { phase: 'loading' }
  })
  const [errors, setErrors] = useState<Partial<Record<ProviderId, string>>>({})
  const confirmed = useRef<ProviderRuntimeSettings>({})
  const updates = useRef<Partial<Record<ProviderId, number>>>({})
  const edits = useRef(0)

  useEffect(() => {
    if (!enabled) return
    let live = true
    const kept = keptSettings.get(transport)?.runtime
    if (kept) confirmed.current = kept
    const editsBefore = edits.current
    void (async () => {
      try {
        const settings = await transport.request('providers.runtimeSettings', {})
        if (!live || (kept && edits.current !== editsBefore)) return
        keptFor(transport).runtime = settings
        confirmed.current = settings
        setState({ phase: 'ready', settings })
      } catch (cause) {
        // A failed re-read leaves the last answer showing.
        if (live && !kept) setState({ phase: 'error', message: errorMessage(cause) })
      }
    })()
    return () => {
      live = false
    }
  }, [transport, enabled])

  const update = useCallback(
    (provider: ProviderId, runtime: string | null) => {
      const show = (shown: string | null | undefined) =>
        setState((current) =>
          current.phase === 'ready'
            ? { phase: 'ready', settings: withProviderRuntime(current.settings, provider, shown) }
            : current,
        )
      const request = (updates.current[provider] ?? 0) + 1
      updates.current[provider] = request
      edits.current += 1
      show(runtime)
      setErrors((current) => ({ ...current, [provider]: undefined }))
      void (async () => {
        try {
          const saved = await transport.request('providers.updateRuntimeSettings', {
            provider,
            runtime,
          })
          keptFor(transport).runtime = saved
          confirmed.current = saved
          if (updates.current[provider] === request) show(saved[provider])
        } catch (cause) {
          if (updates.current[provider] !== request) return
          show(confirmed.current[provider])
          setErrors((current) => ({ ...current, [provider]: errorMessage(cause) }))
        }
      })()
    },
    [transport],
  )

  return { state, errors, update }
}

function withAccountRuntime(
  accounts: readonly AccountRuntimeSetting[],
  provider: ProviderId,
  accountId: AccountId,
  runtime: string | null,
): AccountRuntimeSetting[] {
  const others = accounts.filter(
    (each) => each.provider !== provider || each.accountId !== accountId,
  )
  return runtime === null ? others : [...others, { provider, accountId, runtime }]
}

/**
 * The runtime each further account launches through. An account without one
 * is on the default runtime, whatever another account chose; edits show at once
 * and fall back to the last saved state when the server refuses them.
 */
export function useAccountRuntimeSettings(transport: Transport, enabled: boolean) {
  const [state, setState] = useState<AccountRuntimeState>({ phase: 'loading' })
  const [errors, setErrors] = useState<Record<string, string | undefined>>({})
  const confirmed = useRef<readonly AccountRuntimeSetting[]>([])
  const updates = useRef<Record<string, number>>({})

  useEffect(() => {
    if (!enabled) return
    let live = true
    void (async () => {
      try {
        const { accounts } = await transport.request('providers.accountRuntimeSettings', {})
        if (!live) return
        confirmed.current = accounts
        setState({ phase: 'ready', accounts })
      } catch (cause) {
        if (live) setState({ phase: 'error', message: errorMessage(cause) })
      }
    })()
    return () => {
      live = false
    }
  }, [transport, enabled])

  const update = useCallback(
    (provider: ProviderId, accountId: AccountId, runtime: string | null) => {
      const key = accountKey(provider, accountId)
      const show = (accounts: readonly AccountRuntimeSetting[]) =>
        setState((current) => (current.phase === 'ready' ? { phase: 'ready', accounts } : current))
      const request = (updates.current[key] ?? 0) + 1
      updates.current[key] = request
      setState((current) =>
        current.phase === 'ready'
          ? {
              phase: 'ready',
              accounts: withAccountRuntime(current.accounts, provider, accountId, runtime),
            }
          : current,
      )
      setErrors((current) => ({ ...current, [key]: undefined }))
      void (async () => {
        try {
          const { accounts } = await transport.request('providers.updateAccountRuntimeSetting', {
            provider,
            accountId,
            runtime,
          })
          confirmed.current = accounts
          if (updates.current[key] === request) show(accounts)
        } catch (cause) {
          if (updates.current[key] !== request) return
          show(confirmed.current)
          setErrors((current) => ({ ...current, [key]: errorMessage(cause) }))
        }
      })()
    },
    [transport],
  )

  /** The account's choice in the shape the rows read. */
  const resolve = (provider: ProviderId, accountId: AccountId): RuntimeSettingsState => {
    if (state.phase !== 'ready') return state
    const own = state.accounts.find(
      (each) => each.provider === provider && each.accountId === accountId,
    )
    return { phase: 'ready', settings: own ? { [provider]: own.runtime } : {} }
  }

  return {
    update,
    resolve,
    errors: (provider: ProviderId, accountId: AccountId) => errors[accountKey(provider, accountId)],
  }
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  return `${Math.round(tokens / 1000)}K`
}

function compactionBounds(control: ContextControl) {
  const latest = Math.min(control.latestCompactAt ?? LATEST_COMPACT_AT, LATEST_COMPACT_AT)
  return { latest, defaultAt: Math.min(control.defaultCompactAt ?? latest, latest) }
}

function contextSummary(window: number | undefined, point: number | 'off'): string {
  if (window === undefined) return point === 'off' ? 'Never compacts' : `Compacts at ${point}%`
  return `${formatTokens(window)} · ${point === 'off' ? 'never compacts' : `compacts at ${point}%`}`
}

/**
 * The few things people change per provider, hung off the provider's mark as
 * one trunk with a branch per setting. Like a table of contents, each line
 * ends in exactly one value; the controls that change it open on demand, so
 * the page reads at a glance and is only as busy as the one thing being
 * edited. Model, reasoning and access shape new chats; context reaches every
 * session the server launches.
 */
export function ProviderTuning(props: {
  provider: ProviderStatus
  /** The provider's own models the user can see in the picker. */
  models: ModelChoice[]
  pinned: ProviderDefault | undefined
  /** Display name for a pinned model the picker no longer lists. */
  pinnedName?: string | undefined
  onPinnedChange: (pin: ProviderDefault | undefined) => void
  access: ApprovalMode
  onAccessChange: (mode: ApprovalMode) => void
  context: ContextSettingsState
  contextError?: string | undefined
  onContextChange: (settings: ProviderContextSettings) => void
  /** The account is still being checked, so the rows hold their place without values. */
  pending?: boolean | undefined
  /** What the rows are named after, as "Claude Code · Personal"; the provider by default. */
  name?: string | undefined
  /** A further account's settings, its own or its provider's, in place of the provider's. */
  accountContext?: ProviderContextState | undefined
  /**
   * The runtime these rows' sessions launch through, for a provider that
   * declares more than one. Each account has its own.
   */
  runtime?:
    | {
        state: RuntimeSettingsState
        error?: string | undefined
        onChange: (runtime: string | null) => void
      }
    | undefined
}) {
  const id = props.provider.id
  const name = props.name ?? props.provider.displayName
  const control = props.provider.capabilities?.context
  const context: ProviderContextState =
    props.accountContext ??
    (props.context.phase === 'ready'
      ? { phase: 'ready', settings: props.context.settings[id] }
      : props.context)
  const pending = props.pending === true
  const runtimes = props.provider.capabilities?.runtimes ?? []
  const runtime = props.runtime && runtimes.length > 1 ? props.runtime : undefined
  const efforts = effortChoices(props.models, props.pinned)

  return (
    <div
      className="provider-tune"
      role="group"
      aria-label={`${name} defaults`}
      aria-busy={pending || (control !== undefined && context.phase === 'loading') || undefined}
    >
      <div className="provider-tune__rows">
        <TuneRow
          searchId={tuningSearchId(id, name, TUNING_LABELS.model)}
          label={TUNING_LABELS.model}
        >
          {pending ? (
            <ValueSkeleton width={VALUE_SKELETON_WIDTHS.model} />
          ) : (
            <ModelDefault
              name={name}
              models={props.models}
              pinned={props.pinned}
              pinnedName={props.pinnedName}
              onPinnedChange={props.onPinnedChange}
            />
          )}
        </TuneRow>
        {efforts.length > 0 ? (
          <TuneRow
            searchId={tuningSearchId(id, name, TUNING_LABELS.effort)}
            label={TUNING_LABELS.effort}
          >
            {pending ? (
              <ValueSkeleton width={VALUE_SKELETON_WIDTHS.effort} />
            ) : (
              <EffortDefault
                name={name}
                models={props.models}
                efforts={efforts}
                pinned={props.pinned}
                onPinnedChange={props.onPinnedChange}
              />
            )}
          </TuneRow>
        ) : null}
        <TuneRow
          searchId={tuningSearchId(id, name, TUNING_LABELS.access)}
          label={TUNING_LABELS.access}
        >
          {pending ? (
            <ValueSkeleton width={VALUE_SKELETON_WIDTHS.access} />
          ) : (
            <AccessDefault
              name={name}
              autoReview={props.provider.capabilities?.autoReview === true}
              value={props.access}
              onChange={props.onAccessChange}
            />
          )}
        </TuneRow>
        {control ? (
          <TuneRow
            searchId={tuningSearchId(id, name, TUNING_LABELS.context)}
            label={TUNING_LABELS.context}
          >
            {pending || context.phase === 'loading' ? (
              <ValueSkeleton width={VALUE_SKELETON_WIDTHS.context} />
            ) : (
              <ContextDefault
                name={name}
                control={control}
                state={context}
                onChange={props.onContextChange}
              />
            )}
          </TuneRow>
        ) : null}
        {runtime ? (
          <TuneRow
            searchId={tuningSearchId(id, name, TUNING_LABELS.runtime)}
            label={TUNING_LABELS.runtime}
          >
            {pending || runtime.state.phase === 'loading' ? (
              <ValueSkeleton width={VALUE_SKELETON_WIDTHS.runtime} />
            ) : (
              <RuntimeDefault
                name={name}
                runtimes={runtimes}
                state={runtime.state}
                selected={runtime.state.phase === 'ready' ? runtime.state.settings[id] : undefined}
                onChange={runtime.onChange}
              />
            )}
          </TuneRow>
        ) : null}
      </div>
      {props.contextError ? (
        <p className="provider-tune__error" role="alert">
          Could not save the context setting. {props.contextError}
        </p>
      ) : null}
      {runtime?.error ? (
        <p className="provider-tune__error" role="alert">
          Could not save the runtime. {runtime.error}
        </p>
      ) : null}
    </div>
  )
}

/**
 * The defaults' frame before any provider is known. The names and wiring are
 * the same for every provider, so only the values are placeholders.
 */
export function ProviderTuningSkeleton() {
  return (
    <div className="provider-tune" aria-hidden>
      <div className="provider-tune__rows">
        <TuneRow label="Model">
          <ValueSkeleton width={VALUE_SKELETON_WIDTHS.model} />
        </TuneRow>
        <TuneRow label="Effort">
          <ValueSkeleton width={VALUE_SKELETON_WIDTHS.effort} />
        </TuneRow>
        <TuneRow label="Access">
          <ValueSkeleton width={VALUE_SKELETON_WIDTHS.access} />
        </TuneRow>
        <TuneRow label="Context">
          <ValueSkeleton width={VALUE_SKELETON_WIDTHS.context} />
        </TuneRow>
      </div>
    </div>
  )
}

/** A settings sub-row; the provider adds only the branch that wires it to the mark. */
function TuneRow(props: { label: string; searchId?: string; children: ReactNode }) {
  return (
    <div className="set-subrow provider-tune__row" data-settings-id={props.searchId}>
      <span className="set-subrow__name">{props.label}</span>
      <span className="set-leader" aria-hidden />
      <div className="set-subrow__value">{props.children}</div>
    </div>
  )
}

/** Close to the widths of the values they stand in for, so the fill-in barely moves. */
const VALUE_SKELETON_WIDTHS = {
  model: 64,
  effort: 58,
  access: 82,
  context: 108,
  runtime: 70,
} as const

function ValueSkeleton(props: { width: number }) {
  return (
    <span className="tune-skeleton">
      <Skeleton width={props.width} />
      <span className="visually-hidden">Loading</span>
    </span>
  )
}

/** A closed row's value, with a quiet chevron so it reads as something to open. */
function TuneValue(props: {
  open: boolean
  quiet?: boolean
  tone?: string | undefined
  children: ReactNode
}) {
  return (
    <span
      className="tune-value"
      data-open={props.open || undefined}
      data-quiet={props.quiet || undefined}
      data-tone={props.tone}
    >
      {props.children}
      <ChevronDown className="tune-value__chevron" size={12} aria-hidden />
    </span>
  )
}

/** A menu row for panels that also hold other controls, so it stays in the tab order. */
function PanelChoice(props: {
  title: string
  detail?: string
  selected: boolean
  disabled?: boolean
  onClick?: () => void
}) {
  const detailId = useId()
  return (
    <button
      type="button"
      className={`menu__item${props.selected ? ' is-active' : ''}`}
      aria-pressed={props.selected}
      aria-label={props.title}
      aria-describedby={props.detail ? detailId : undefined}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <span className="menu__name">
        <span className="menu__label">
          <span>{props.title}</span>
        </span>
        {props.selected ? (
          <span className="menu__meta">
            <Check size={13} aria-hidden />
          </span>
        ) : null}
      </span>
      {props.detail ? (
        <span className="menu__desc" id={detailId}>
          {props.detail}
        </span>
      ) : null}
    </button>
  )
}

function ModelDefault(props: {
  name: string
  models: ModelChoice[]
  pinned: ProviderDefault | undefined
  pinnedName?: string | undefined
  onPinnedChange: (pin: ProviderDefault | undefined) => void
}) {
  const { pinned } = props
  const pinnedChoice = pinnedModel(props.models, pinned)
  const unavailable =
    pinned?.model !== undefined && !pinnedChoice
      ? `${formatModelName(props.pinnedName ?? pinned.model)} (unavailable)`
      : undefined
  const value =
    (pinnedChoice && formatModelName(pinnedChoice.model.displayName)) ?? unavailable ?? 'Last used'

  return (
    <Menu
      align="right"
      drop="down"
      label={`${props.name} default model: ${value}`}
      triggerClassName="provider-tune__trigger set-select--inline"
      panelRole="dialog"
      panelLabel={`${props.name} default model`}
      panelClassName="menu--compact provider-tune__menu"
      trigger={(open) => (
        <TuneValue open={open} quiet={pinned?.model === undefined}>
          <span className="tune-value__text">{value}</span>
        </TuneValue>
      )}
    >
      {(close) => (
        <>
          <PanelChoice
            title="Last used"
            detail="New chats keep the model you used last"
            selected={pinned?.model === undefined}
            onClick={() => {
              if (pinned?.model !== undefined) props.onPinnedChange(withPin(pinned, 'model'))
              close()
            }}
          />
          {unavailable || props.models.length > 0 ? (
            <>
              <div className="menu__rule" />
              <p className="menu__group">Always start with</p>
            </>
          ) : null}
          {unavailable ? <PanelChoice title={unavailable} selected disabled /> : null}
          {props.models.map((choice) => (
            <PanelChoice
              key={choice.key}
              title={formatModelName(choice.model.displayName)}
              selected={choice === pinnedChoice}
              onClick={() => {
                if (choice !== pinnedChoice) {
                  props.onPinnedChange(withPin(pinned, 'model', choice.model.id))
                }
                close()
              }}
            />
          ))}
        </>
      )}
    </Menu>
  )
}

/** The pinned model, when the picker still offers it. */
function pinnedModel(models: ModelChoice[], pinned: ProviderDefault | undefined) {
  return pinned?.model === undefined
    ? undefined
    : models.find((choice) => choice.model.id === pinned.model)
}

/** The pin with one half set or, without a value, cleared; no pin once both are clear. */
function withPin(
  pinned: ProviderDefault | undefined,
  key: keyof ProviderDefault,
  value?: string,
): ProviderDefault | undefined {
  const next: ProviderDefault = { ...pinned }
  if (value === undefined) delete next[key]
  else next[key] = value
  return next.model === undefined && next.effort === undefined ? undefined : next
}

/**
 * The levels the effort row offers: the pinned model's own, else every level
 * the provider's models offer, since the last used model could be any of them.
 */
function effortChoices(models: ModelChoice[], pinned: ProviderDefault | undefined): string[] {
  const pinnedChoice = pinnedModel(models, pinned)
  return pinnedChoice
    ? pinnedChoice.model.reasoningEfforts
    : reasoningEffortLadder(models.map((choice) => choice.model))
}

/**
 * The effort a new chat starts with. A pinned effort the pinned model does not
 * offer is shown as the level it becomes on that model, which is what the chat gets.
 */
function EffortDefault(props: {
  name: string
  models: ModelChoice[]
  efforts: string[]
  pinned: ProviderDefault | undefined
  onPinnedChange: (pin: ProviderDefault | undefined) => void
}) {
  const { pinned, efforts } = props
  const pinnedChoice = pinnedModel(props.models, pinned)
  const effort =
    pinned?.effort === undefined
      ? undefined
      : pinnedChoice && !efforts.includes(pinned.effort)
        ? resolveReasoningEffort({ currentEffort: pinned.effort, nextModel: pinnedChoice.model })
        : pinned.effort
  const value = effort ? getFriendlyEffortLabel(effort) : 'Last used'

  return (
    <Menu
      align="right"
      drop="down"
      label={`${props.name} default effort: ${value}`}
      triggerClassName="provider-tune__trigger set-select--inline"
      panelRole="dialog"
      panelLabel={`${props.name} default effort`}
      panelClassName="menu--compact provider-tune__menu"
      trigger={(open) => (
        <TuneValue open={open} quiet={!effort}>
          <span className="tune-value__text">{value}</span>
          {effort ? <EffortGlyph efforts={efforts} value={effort} /> : null}
        </TuneValue>
      )}
    >
      {(close) => (
        <>
          <PanelChoice
            title="Last used"
            detail="New chats keep the effort you used last"
            selected={!effort}
            onClick={() => {
              if (pinned?.effort !== undefined) props.onPinnedChange(withPin(pinned, 'effort'))
              close()
            }}
          />
          <div className="menu__rule" />
          <p className="menu__group">Always start with</p>
          {efforts.map((level) => (
            <PanelChoice
              key={level}
              title={getFriendlyEffortLabel(level)}
              selected={level === effort}
              onClick={() => {
                if (level !== pinned?.effort) {
                  props.onPinnedChange(withPin(pinned, 'effort', level))
                }
                close()
              }}
            />
          ))}
        </>
      )}
    </Menu>
  )
}

/** The effort ladder in miniature, so a closed row shows the level at a glance. */
function EffortGlyph(props: { efforts: string[]; value: string }) {
  const count = props.efforts.length
  const level = Math.max(0, props.efforts.indexOf(props.value))
  return (
    <span className="effort-glyph" aria-hidden>
      {props.efforts.map((effort, index) => (
        <span
          key={effort}
          data-lit={index <= level || undefined}
          style={{ '--step': count > 1 ? index / (count - 1) : 1 } as CSSProperties}
        />
      ))}
    </span>
  )
}

function AccessDefault(props: {
  name: string
  autoReview: boolean
  value: ApprovalMode
  onChange: (mode: ApprovalMode) => void
}) {
  const modes = APPROVAL_MODES.filter((mode) => mode.id !== 'auto-review' || props.autoReview)
  const current = modes.find((mode) => mode.id === props.value) ?? modes[0]!
  const Icon = current.icon
  return (
    <Menu
      align="right"
      drop="down"
      label={`${props.name} default access: ${current.short}`}
      triggerClassName="provider-tune__trigger set-select--inline"
      panelLabel={`${props.name} default access`}
      panelClassName="menu--compact menu--permissions"
      trigger={(open) => (
        <TuneValue open={open} tone={current.id}>
          <Icon className="tune-value__icon" size={13} aria-hidden />
          <span className="tune-value__text">{current.short}</span>
        </TuneValue>
      )}
    >
      {(close) =>
        modes.map((mode) => {
          const ModeIcon = mode.icon
          return (
            <MenuItem
              key={mode.id}
              title={mode.title}
              detail={
                mode.id === 'auto-review' ? `${props.name} reviews elevated actions` : mode.detail
              }
              icon={<ModeIcon size={14} aria-hidden />}
              className={`composer__permission-option composer__permission-option--${mode.id}`}
              active={mode.id === props.value}
              checked={mode.id === props.value}
              onClick={() => {
                if (mode.id !== props.value) props.onChange(mode.id)
                close()
              }}
            />
          )
        })
      }
    </Menu>
  )
}

/** The first runtime is the provider's default, kept as no setting at all. */
function RuntimeDefault(props: {
  name: string
  runtimes: readonly ProviderRuntimeOption[]
  state: Exclude<RuntimeSettingsState, { phase: 'loading' }>
  selected: string | undefined
  onChange: (runtime: string | null) => void
}) {
  if (props.state.phase === 'error') {
    return (
      <span className="provider-tune__unavailable" title={props.state.message}>
        Unavailable
      </span>
    )
  }
  const defaultRuntime = props.runtimes[0]!
  const current = props.runtimes.find((runtime) => runtime.id === props.selected) ?? defaultRuntime
  return (
    <Menu
      align="right"
      drop="down"
      label={`${props.name} runtime: ${current.label}`}
      triggerClassName="provider-tune__trigger set-select--inline"
      panelLabel={`${props.name} runtime`}
      panelClassName="menu--compact provider-tune__menu"
      trigger={(open) => (
        <TuneValue open={open} quiet={current === defaultRuntime}>
          <span className="tune-value__text">{current.label}</span>
        </TuneValue>
      )}
    >
      {(close) =>
        props.runtimes.map((runtime) => (
          <MenuItem
            key={runtime.id}
            title={runtime.label}
            detail={runtime.description}
            icon={null}
            active={runtime === current}
            checked={runtime === current}
            onClick={() => {
              if (runtime !== current)
                props.onChange(runtime === defaultRuntime ? null : runtime.id)
              close()
            }}
          />
        ))
      }
    </Menu>
  )
}

/** The composer's context ring in miniature, filled to the compaction point. */
function ContextGlyph(props: { at: number }) {
  return (
    <svg
      className="ctx-glyph"
      viewBox="0 0 16 16"
      width={13}
      height={13}
      aria-hidden
      style={{ '--at': props.at } as CSSProperties}
    >
      <circle className="ctx-glyph__track" cx="8" cy="8" r="6" />
      <circle className="ctx-glyph__fill" cx="8" cy="8" r="6" pathLength="100" />
    </svg>
  )
}

function ContextDefault(props: {
  name: string
  control: ContextControl
  state: Exclude<ProviderContextState, { phase: 'loading' }>
  onChange: (settings: ProviderContextSettings) => void
}) {
  const { control } = props
  const settings = props.state.phase === 'ready' ? props.state.settings : undefined
  // Held here rather than in the ruler so the closed row follows a drag live.
  const [draft, setDraft] = useState<CompactionDraft>()

  if (props.state.phase === 'error') {
    return (
      <span className="provider-tune__unavailable" title={props.state.message}>
        Unavailable
      </span>
    )
  }

  const { defaultAt } = compactionBounds(control)
  const saved = settings?.compactAt
  const off = saved === 'off'
  const point = typeof saved === 'number' ? saved : undefined
  const current = draft ? draft.value : point
  const shown = current ?? defaultAt
  const customized = settings?.window !== undefined || saved !== undefined
  const summary = contextSummary(settings?.window, off ? 'off' : shown)

  const save = (next: { window: number | undefined; compactAt: CompactAt | undefined }) => {
    props.onChange({
      ...(next.window !== undefined ? { window: next.window } : {}),
      ...(next.compactAt !== undefined ? { compactAt: next.compactAt } : {}),
    })
  }

  return (
    <Menu
      align="right"
      drop="down"
      label={`${props.name} context: ${summary}`}
      triggerClassName="provider-tune__trigger set-select--inline"
      panelRole="dialog"
      panelLabel={`${props.name} context`}
      panelClassName="menu--compact provider-tune__menu provider-tune__menu--context"
      trigger={(open) => (
        <TuneValue open={open} quiet={!customized && !draft}>
          <ContextGlyph at={off ? 100 : shown} />
          <span className="tune-value__text">{summary}</span>
        </TuneValue>
      )}
    >
      {() => (
        <div className="tune-panel">
          <section className="tune-panel__section">
            <div className="tune-panel__head">
              <span className="tune-panel__title">Window</span>
              {control.windows.length > 1 ? (
                <SettingsSegmented
                  ariaLabel={`${props.name} context window`}
                  value={settings?.window === undefined ? AUTO_WINDOW : String(settings.window)}
                  options={[
                    { value: AUTO_WINDOW, label: 'Auto', title: "The model's own window" },
                    ...control.windows.map((window) => ({
                      value: String(window),
                      label: formatTokens(window),
                    })),
                  ]}
                  onChange={(value) =>
                    save({
                      window: value === AUTO_WINDOW ? undefined : Number(value),
                      compactAt: saved,
                    })
                  }
                />
              ) : (
                <span className="tune-panel__readout">{formatTokens(control.windows[0] ?? 0)}</span>
              )}
            </div>
          </section>
          <section className="tune-panel__section">
            <div className="tune-panel__head">
              <span className="tune-panel__title">Compact at</span>
              <span className="tune-panel__readout">
                {off ? 'Off' : `${shown}%`}
                {!off && current === undefined ? (
                  <span className="tune-panel__quiet"> · default</span>
                ) : null}
              </span>
            </div>
            <ContextRuler
              name={props.name}
              control={control}
              compactAt={point}
              off={off}
              draft={draft}
              onDraft={setDraft}
              onCommit={(compactAt) => save({ window: settings?.window, compactAt })}
            />
          </section>
          {control.compactionOff ? (
            <div className="tune-panel__switch">
              <span>Compact automatically</span>
              <button
                className={`switch${off ? '' : ' is-on'}`}
                type="button"
                role="switch"
                aria-label={`Compact ${props.name} chats automatically`}
                aria-checked={!off}
                onClick={() =>
                  save({ window: settings?.window, compactAt: off ? undefined : 'off' })
                }
              >
                <span className="switch__thumb" />
              </button>
            </div>
          ) : null}
          {customized ? (
            <button
              className="tune-panel__reset"
              type="button"
              aria-label={`Reset ${props.name} context to its defaults`}
              onClick={() => props.onChange({})}
            >
              <RotateCcw size={12} aria-hidden />
              Reset to defaults
            </button>
          ) : null}
        </div>
      )}
    </Menu>
  )
}

/**
 * The context window drawn to scale. The solid line is what a session fills
 * before it compacts, the dotted rest is the headroom the engine keeps, and
 * the notch between them is the compaction point. With compaction off the
 * line runs solid to the end and holds still.
 */
function ContextRuler(props: {
  name: string
  control: ContextControl
  /** The saved point; undefined is the engine's own. */
  compactAt: number | undefined
  off: boolean
  draft: CompactionDraft | undefined
  onDraft: (draft: CompactionDraft | undefined) => void
  onCommit: (compactAt: number | undefined) => void
}) {
  const { control, draft, onDraft } = props
  const { latest, defaultAt } = compactionBounds(control)
  const movable = control.compaction && !props.off
  const [dragging, setDragging] = useState(false)
  const track = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)

  const current = draft ? draft.value : props.compactAt
  const value = current ?? defaultAt
  const at = props.off ? 100 : value
  const state = props.off ? 'off' : current === undefined ? 'default' : 'custom'

  /** The engine's own point is stored as no setting at all. */
  const settle = (next: number): number | undefined => {
    const clamped = Math.min(latest, Math.max(EARLIEST_COMPACT_AT, Math.round(next)))
    return clamped === defaultAt ? undefined : clamped
  }

  const fromPointer = (clientX: number): number | undefined => {
    const bounds = track.current?.getBoundingClientRect()
    if (!bounds || bounds.width <= 0) return current
    const percent = ((clientX - bounds.left) / bounds.width) * 100
    if (Math.abs(percent - defaultAt) <= DEFAULT_SNAP) return undefined
    return settle(percent)
  }

  const finish = (next: number | undefined) => {
    onDraft(undefined)
    if (next !== props.compactAt) props.onCommit(next)
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!movable || event.button !== 0) return
    event.preventDefault()
    track.current?.setPointerCapture?.(event.pointerId)
    thumb.current?.focus({ preventScroll: true })
    setDragging(true)
    onDraft({ value: fromPointer(event.clientX) })
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (dragging) onDraft({ value: fromPointer(event.clientX) })
  }
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    setDragging(false)
    finish(fromPointer(event.clientX))
  }
  const onPointerCancel = () => {
    setDragging(false)
    onDraft(undefined)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (!movable) return
    let next: number
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        next = value + 1
        break
      case 'ArrowLeft':
      case 'ArrowDown':
        next = value - 1
        break
      case 'PageUp':
        next = value + 10
        break
      case 'PageDown':
        next = value - 10
        break
      case 'Home':
        next = EARLIEST_COMPACT_AT
        break
      case 'End':
        next = latest
        break
      case 'Delete':
      case 'Backspace':
        event.preventDefault()
        onDraft({ value: undefined })
        return
      default:
        return
    }
    event.preventDefault()
    onDraft({ value: settle(next) })
  }

  const valueText = props.off
    ? 'Never compacts on its own'
    : `Compacts at ${value}% of the window${current === undefined ? ', the default' : ''}`

  return (
    <div
      className="ctx-ruler"
      data-state={state}
      data-dragging={dragging || undefined}
      data-disabled={!movable || undefined}
      style={{ '--at': `${at}%`, '--default-at': `${defaultAt}%` } as CSSProperties}
    >
      <div
        ref={track}
        className="ctx-ruler__track"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        <span className="ctx-ruler__rest" aria-hidden />
        <span className="ctx-ruler__fill" aria-hidden />
        <span className="ctx-ruler__tick" style={{ left: '25%' }} aria-hidden />
        <span className="ctx-ruler__tick" style={{ left: '50%' }} aria-hidden />
        <span className="ctx-ruler__tick" style={{ left: '75%' }} aria-hidden />
        {state === 'custom' ? <span className="ctx-ruler__default" aria-hidden /> : null}
        <span
          ref={thumb}
          className="ctx-ruler__thumb"
          role="slider"
          tabIndex={movable ? 0 : -1}
          aria-label={`${props.name} compaction point`}
          aria-valuemin={EARLIEST_COMPACT_AT}
          aria-valuemax={latest}
          aria-valuenow={at}
          aria-valuetext={valueText}
          aria-disabled={!movable || undefined}
          onKeyDown={onKeyDown}
          onKeyUp={() => {
            if (draft && !dragging) finish(draft.value)
          }}
          onBlur={() => {
            if (draft && !dragging) finish(draft.value)
          }}
        />
      </div>
    </div>
  )
}
