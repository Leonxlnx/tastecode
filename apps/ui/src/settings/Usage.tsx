/**
 * Settings › Usage: what the agents used on this computer, read from their own local
 * histories by TasteCode's server and valued at public API list prices (not what a plan
 * bills). The classic client's usage page (apps/web `ui/UsageSettings.tsx`) in this window's
 * look: the period's totals under the heading, then a sheet per agent with its tokens a day
 * (a week on long periods), its sign-ins when there are several, and its models; then what
 * caching saved, what the values mean and when the index was built. The period is a chip
 * that opens a menu; the refresh tool looks for new usage. Under that, the index can be
 * rebuilt from scratch, asked in place first.
 *
 * Plan limits stay where they already are in this window (Settings › Agents, the profile
 * menu), so they aren't repeated here. Without TasteCode's server there's no usage, and
 * Settings leaves the section out. State: features/usage/usage.ts. Styles:
 * styles/features/usage.css.
 */
import { Fold } from '../Fold'
import { useEffect, useRef, useState } from 'react'
import type { UsageAgent, UsageHistory, UsageModel } from '@yolren/contracts'
import { nameOf, useAgents, useNow } from '../agents'
import { sameSource } from '../engine/core/sources'
import antigravityLogo from '../assets/providers/antigravity-mono.png'
import claudeLogo from '../assets/providers/claude-mono.png'
import cursorLogo from '../assets/providers/cursor.png'
import grokLogo from '../assets/providers/grok.png'
import openaiLogo from '../assets/providers/openai.png'
import opencodeLogo from '../assets/providers/opencode.png'
import { ChoiceMenu } from '../ChoiceMenu'
import { RefreshIcon, RunningIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { ProviderLogo } from '../ProviderLogo'
import { Tip } from '../Tip'
import {
  ago,
  axisTicks,
  dayKey,
  dayText,
  formatInteger,
  formatTokens,
  formatValue,
  listText,
  periodOf,
  PERIODS,
  plural,
  rangeText,
} from '../features/usage/format'
import { UsageChart, type ChartAxis } from '../features/usage/UsageChart'
import {
  rebuildUsage,
  refreshUsage,
  unwatchUsage,
  useUsage,
  watchUsage,
} from '../features/usage/usage'
import '../styles/features/usage.css'

/** Each agent's mark, painted in ink (an agent without one keeps an empty icon column). */
const LOGO: Record<string, string> = {
  'claude-code': claudeLogo,
  codex: openaiLogo,
  grok: grokLogo,
  cursor: cursorLogo,
  opencode: opencodeLogo,
  antigravity: antigravityLogo,
}

/** Models listed before "N more models". */
const MODELS_SHOWN = 3

/** Usage: three bars of a chart, rising, solid. */
export function UsageNavIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="nd-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <rect x="1.75" y="8.5" width="3.5" height="5.75" rx="1.25" />
      <rect x="6.25" y="5" width="3.5" height="9.25" rx="1.25" />
      <rect x="10.75" y="1.75" width="3.5" height="12.5" rx="1.25" />
    </svg>
  )
}

/** " · 3 of 12 files", once the server knows how many there are. */
const progressOf = ({ done, total }: { done: number; total: number }) =>
  total > 0 ? ` · ${formatInteger(done)} of ${formatInteger(total)} files` : ''

/** The period's axis, shared by every agent's chart. */
function axisOf(history: UsageHistory, now: number): ChartAxis {
  const year = Number(history.endDate.slice(0, 4))
  return {
    slots: history.slots.map((slot) =>
      history.span === 1 ? dayText(slot.start, year, true) : rangeText(slot.start, slot.end, year),
    ),
    ticks: axisTicks(history.slots, history.span),
    start: dayText(history.startDate, year),
    end: history.endDate === dayKey(now) ? 'Today' : dayText(history.endDate, year),
  }
}

export function Usage() {
  const usage = useUsage()
  const now = useNow()
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const chip = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    watchUsage()
    return () => void unwatchUsage()
  }, [])

  const { history, period } = usage
  const busy = usage.reading || !!history?.scanning
  const readFailed = usage.failed?.action === 'read' ? usage.failed.error : undefined
  // A first index, or one being rebuilt, says how far it is; a routine look for new usage
  // only turns the refresh tool.
  const indexing =
    history?.scanning && (history.indexedAt === 0 || usage.rebuilt) ? history.scanning : undefined
  const axis = history && axisOf(history, now)

  return (
    <>
      <div className="yl-set__heading">
        <h2>Usage</h2>
        <span className="f-usage-tools">
          <button
            ref={chip}
            className="yl-chip"
            aria-haspopup="menu"
            aria-expanded={!!menu}
            onClick={(e) => setMenu(menu ? null : { fromKeys: e.detail === 0 })}
          >
            {periodOf(period).label}
            <ChevronIcon size={12} className="yl-chip__chevron" />
          </button>
          <button
            className="yl-tool f-usage-refresh"
            aria-label="Look for new usage"
            data-spinning={busy || undefined}
            disabled={busy}
            onClick={refreshUsage}
          >
            <RefreshIcon />
            <Tip label="Look for new usage" end />
          </button>
        </span>
      </div>

      {history && history.sessions + history.tokens > 0 && (
        <p className="yl-set__hint f-usage-totals">
          <span>
            <b>{formatTokens(history.tokens)}</b> tokens
          </span>
          <span>
            <b>{formatValue(history.value)}</b> at API prices
          </span>
          <span>
            <b>{formatInteger(history.sessions)}</b>{' '}
            {history.sessions === 1 ? 'session' : 'sessions'} on {formatInteger(history.activeDays)}{' '}
            of {plural(history.days, 'day', 'days')}
          </span>
        </p>
      )}
      {indexing && history?.agents.length ? (
        <p className="yl-set__hint">
          Reading your agents’ histories{progressOf(indexing)}. The figures fill in as it goes.
        </p>
      ) : null}
      {readFailed && history && (
        <p className="yl-set__hint f-usage-failed">
          <span>The last read didn’t work, so these figures are from the one before.</span>
          <button className="yl-set__btn" onClick={refreshUsage}>
            Try again
          </button>
        </p>
      )}

      {!history ? (
        <div className="yl-set__sheet">
          <div className="yl-set__card">
            {readFailed ? (
              <div className="f-usage-none">
                <p className="yl-set__note yl-set__note--error">
                  Usage couldn’t be read. {readFailed}
                </p>
                <button className="yl-set__btn" data-ink="" onClick={refreshUsage}>
                  Try again
                </button>
              </div>
            ) : (
              <p className="yl-set__loading">
                <RunningIcon kind="chase" />
                Reading your agents’ histories…
              </p>
            )}
          </div>
        </div>
      ) : history.agents.length === 0 ? (
        <div className="yl-set__sheet">
          <div className="yl-set__card">
            {indexing ? (
              <p className="yl-set__loading">
                <RunningIcon kind="chase" />
                Reading your agents’ histories{progressOf(indexing)}…
              </p>
            ) : (
              <p className="yl-set__loading">No sessions {periodOf(history.period).within}.</p>
            )}
          </div>
        </div>
      ) : (
        history.agents.map((agent) => (
          <AgentSheet
            key={`${history.period}:${agent.id}`}
            agent={agent}
            axis={axis!}
            unit={history.span === 7 ? 'week' : 'day'}
          />
        ))
      )}

      {history && <Notes history={history} now={now} indexing={!!indexing} />}

      <Rebuild />

      <ChoiceMenu
        open={!!menu}
        fromKeys={menu?.fromKeys ?? false}
        anchor={chip}
        label="Period"
        width={216}
        choices={PERIODS.map((one) => ({ id: one.id, label: one.label, icon: null }))}
        value={period}
        onPick={(id) => watchUsage(PERIODS.find((one) => one.id === id)?.id)}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) chip.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}

/** One agent: its name and totals, its tokens over the period, its sign-ins, its models. */
function AgentSheet({ agent, axis, unit }: { agent: UsageAgent; axis: ChartAxis; unit: string }) {
  const logo = LOGO[agent.id]
  // Each sign-in by the name Settings › Agents gives it (its address), not "Default" or "Account 2".
  const { agents } = useAgents()
  const known = agents.find((one) => sameSource(one.id, agent.id))
  const accountName = (id: string, label: string) => {
    const account = known?.accounts.find((one) => one.id === id)
    return known && account ? nameOf(known, account) : label
  }
  return (
    <div className="yl-set__sheet">
      <div className="yl-set__card">
        <div className="yl-set__agent">
          <span className="yl-set__icon">{logo && <ProviderLogo src={logo} />}</span>
          <span className="yl-set__agent-name">{agent.name}</span>
          <span className="yl-set__version">
            {plural(agent.sessions, 'session', 'sessions')} · {formatTokens(agent.tokens)} tokens ·{' '}
            {formatValue(agent.value)}
          </span>
        </div>
        <div className="f-usage-body">
          <UsageChart name={agent.name} slots={agent.slots} axis={axis} unit={unit} />
          {agent.accounts && (
            <div className="f-usage-table" role="table" aria-label={`${agent.name} accounts`}>
              <div className="f-usage-table__row f-usage-table__head" role="row">
                <span role="columnheader">Accounts</span>
                <span role="columnheader">Tokens</span>
                <span role="columnheader">At API prices</span>
              </div>
              {agent.accounts.map((account) => (
                <div key={account.id} className="f-usage-table__row" role="row">
                  <span role="cell" className="f-usage-table__name">
                    {accountName(account.id, account.label)}
                  </span>
                  <span role="cell">{formatTokens(account.tokens)}</span>
                  <span role="cell">{formatValue(account.value)}</span>
                </div>
              ))}
            </div>
          )}
          <Models agent={agent.name} models={agent.models} />
        </div>
      </div>
    </div>
  )
}

/** The period's models: name, tokens and value at API prices, the first few, then the rest. */
function Models({ agent, models }: { agent: string; models: UsageModel[] }) {
  const [all, setAll] = useState(false)
  if (models.length === 0) return null
  const shown = all ? models : models.slice(0, MODELS_SHOWN)
  const rest = models.length - MODELS_SHOWN
  return (
    <div className="f-usage-table" role="table" aria-label={`${agent} models`}>
      <div className="f-usage-table__row f-usage-table__head" role="row">
        <span role="columnheader">Models</span>
        <span role="columnheader">Tokens</span>
        <span role="columnheader">At API prices</span>
      </div>
      {shown.map((model) => (
        <div key={model.name} className="f-usage-table__row" role="row">
          <span role="cell" className="f-usage-table__name">
            {model.name}
          </span>
          <span role="cell">{formatTokens(model.tokens)}</span>
          <span role="cell" data-quiet={model.pricing === 'unpriced' || undefined}>
            {model.pricing === 'unpriced'
              ? 'Not priced'
              : `${model.pricing === 'family' ? '≈ ' : ''}${formatValue(model.value)}`}
          </span>
        </div>
      ))}
      {rest > 0 && (
        <button
          className="yl-set__btn f-usage-more"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? 'Fewer models' : `${rest} more ${rest === 1 ? 'model' : 'models'}`}
        </button>
      )}
    </div>
  )
}

/** What caching saved, what the values mean, and where they come from. */
function Notes({
  history,
  now,
  indexing,
}: {
  history: UsageHistory
  now: number
  indexing: boolean
}) {
  const histories = history.sources.length
    ? `the ${listText(history.sources)} histories`
    : 'the histories'
  const partial = history.priced !== undefined && history.priced < 0.95
  const sibling = history.agents.some((agent) => agent.models.some((m) => m.pricing === 'family'))
  const meaning = [
    ...(history.tokens > 0
      ? [
          'Values are what the tokens would cost at public API list prices, not what your plans bill.',
        ]
      : []),
    ...(partial
      ? [
          `Public prices cover ${Math.floor((history.priced ?? 0) * 100)}% of these tokens, so the total is a partial estimate.`,
        ]
      : []),
    ...history.warnings,
    ...(sibling ? ['≈ marks a model priced from a sibling.'] : []),
  ]
  return (
    <div className="f-usage-notes">
      {history.tokens > 0 && (
        <p className="yl-set__hint">
          Caching saved {formatValue(history.cacheSavings)}. Without it, these tokens would come to{' '}
          {formatValue(history.value + history.cacheSavings)}.
        </p>
      )}
      {meaning.length > 0 && <p className="yl-set__hint">{meaning.join(' ')}</p>}
      {/* While a first index runs, the line above the sheets says how far it is. */}
      {!indexing && (
        <p className="yl-set__hint">
          {history.indexedAt > 0
            ? `Indexed ${ago(history.indexedAt, now)} from ${plural(history.files, 'file', 'files')} in ${histories}.`
            : 'Not indexed yet.'}
        </p>
      )}
    </div>
  )
}

/** The index, built again from scratch: asked in place, then followed until it's read. */
function Rebuild() {
  const { rebuilding, rebuilt, failed, history } = useUsage()
  const [asking, setAsking] = useState(false)
  const reading = rebuilt ? history?.scanning : undefined
  const error = failed?.action === 'rebuild' ? failed.error : undefined

  return (
    <>
      <div className="yl-set__heading">
        <h2>Usage index</h2>
      </div>
      <p className="yl-set__hint">
        The figures come from an index of the agents’ own histories on this computer, kept up to
        date as they grow.
      </p>
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <div className="f-usage-index">
            <span className="yl-set__words">
              <span className="yl-set__label">Rebuild the index</span>
              <span className="yl-set__about">
                Reads every agent’s history again from the start
              </span>
            </span>
            {rebuilding || reading ? (
              <span className="yl-set__state">
                <RunningIcon kind="chase" />
                {!reading
                  ? 'Clearing'
                  : reading.total > 0
                    ? `Reading · ${formatInteger(reading.done)} of ${formatInteger(reading.total)} files`
                    : 'Reading'}
              </span>
            ) : (
              !asking && (
                <button className="yl-set__btn" onClick={() => setAsking(true)}>
                  Rebuild…
                </button>
              )
            )}
          </div>
          <div className="yl-acc" data-open={asking || undefined} inert={!asking}>
            <div className="yl-acc__inner">
              <div className="f-usage-ask">
                <div className="yl-set__ask">
                  <span>
                    Clear the index and read every history again? Your chats and the agents’ own
                    histories stay as they are.
                  </span>
                  <button className="yl-set__btn" onClick={() => setAsking(false)}>
                    Cancel
                  </button>
                  <button
                    className="yl-set__btn"
                    data-ink=""
                    onClick={() => {
                      setAsking(false)
                      rebuildUsage()
                    }}
                  >
                    Rebuild
                  </button>
                </div>
              </div>
            </div>
          </div>
          <Fold>
            {error && (
              <p className="yl-set__note yl-set__note--error f-usage-error">
                The index couldn’t be cleared. {error}
              </p>
            )}
          </Fold>
        </div>
      </div>
    </>
  )
}

export { usageAvailable } from '../features/usage/usage'
