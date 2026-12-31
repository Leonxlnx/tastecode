/**
 * Settings › Usage: how much of each plan is left, then what was used on this computer, read from
 * the agents' own local histories by TasteCode's server and valued at public API list prices (not
 * what a plan bills). The history is one figure at a time (cost or tokens) with its bars over the
 * period; a bar that is pointed at is said in the figure's place. Under it each agent with its
 * models, every bar of the page in one column. Then what the values mean, and a way to count
 * everything again.
 *
 * Without TasteCode's server there's no usage, and Settings leaves the page out. State:
 * features/usage/usage.ts. Styles: styles/features/usage.css.
 */
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import type {
  Agent,
  AgentAccount,
  UsageAgent,
  UsageFigures,
  UsageHistory,
  UsagePeriod,
} from '@yolren/contracts'
import { logoFor, nameOf, planName, useAgents, useNow } from '../agents'
import { limitGroups } from '../engine/agents/limit-words'
import { givenLabel } from '../engine/agents/words'
import { DEFAULT_ACCOUNT } from '../engine/core/roster'
import { parseSourceId, sameSource } from '../engine/core/sources'
import antigravityLogo from '../assets/providers/antigravity-mono.png'
import claudeLogo from '../assets/providers/claude-mono.png'
import cursorLogo from '../assets/providers/cursor.png'
import grokLogo from '../assets/providers/grok.png'
import openaiLogo from '../assets/providers/openai.png'
import opencodeLogo from '../assets/providers/opencode.png'
import { Fold } from '../Fold'
import { RefreshIcon, RunningIcon } from '../icons'
import { usedNames, usedNamesOf } from '../listed-as'
import { ProviderLogo } from '../ProviderLogo'
import { Tip } from '../Tip'
import { ago } from '../when'
import { useFreshLimits } from './limits'
import { Choose, Heading, Nothing, PageTop, SettingRow, Sign } from './parts'
import { AgainIcon } from './RowIcons'
import {
  axisTicks,
  dayKey,
  dayText,
  formatInteger,
  formatTokens,
  formatValue,
  periodOf,
  PERIODS,
  plural,
  rangeText,
} from '../features/usage/format'
import { fitResets } from '../features/usage/fitResets'
import { LimitRing } from '../features/usage/LimitRing'
import { setLimitDisplay, useLimitDisplay, type LimitDisplay } from '../features/usage/limitDisplay'
import {
  UsageChart,
  type ChartAxis,
  type ChartPart,
  type Figure,
} from '../features/usage/UsageChart'
import {
  hasNoPrice,
  nothingPriced,
  onlyTokens,
  sayUse,
  unpricedTokens,
} from '../features/usage/unpriced'
import {
  rebuildUsage,
  refreshUsage,
  unwatchUsage,
  useUsage,
  watchUsage,
} from '../features/usage/usage'
import '../styles/features/usage.css'

/** The agents' logos, by the server's provider ids. */
const LOGO: Record<string, string> = {
  'claude-code': claudeLogo,
  codex: openaiLogo,
  grok: grokLogo,
  cursor: cursorLogo,
  opencode: opencodeLogo,
  antigravity: antigravityLogo,
}

/** An agent's models listed before "N more". */
const MODELS_SHOWN = 4

/** The periods as they stand beside each other. */
const SHORT: Record<UsagePeriod, string> = {
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
  '365d': 'Year',
  all: 'All',
}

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

/** The time under the bars. */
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

  return (
    <>
      <PageTop title="Usage">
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
      </PageTop>

      <PlanLimits now={now} />

      <Heading title="History">
        <Choose
          label="Period"
          value={period}
          options={PERIODS.map(({ id, label }) => ({ id, label: SHORT[id], name: label }))}
          onChange={(next) => watchUsage(next)}
        />
      </Heading>
      <Fold>
        {readFailed && history && (
          <p className="yl-set__hint f-usage-failed">
            <span>These numbers are from the last time. Counting again didn’t work.</span>
            <button className="yl-set__btn" onClick={refreshUsage}>
              Try again
            </button>
          </p>
        )}
      </Fold>

      {!history ? (
        <div className="yl-set__sheet">
          {readFailed ? (
            <Nothing of="usage" title="Usage couldn’t be read" about={readFailed}>
              <button className="yl-set__btn" data-ink="" onClick={refreshUsage}>
                Try again
              </button>
            </Nothing>
          ) : (
            <p className="yl-set__loading">
              <RunningIcon kind="chase" />
              Counting your usage…
            </p>
          )}
        </div>
      ) : history.agents.length === 0 ? (
        <div className="yl-set__sheet">
          {indexing ? (
            <p className="yl-set__loading">
              <RunningIcon kind="chase" />
              Counting your usage{progressOf(indexing)}…
            </p>
          ) : (
            <Nothing
              of="usage"
              title={`No chats ${periodOf(history.period).within}`}
              about="What your agents use on this computer shows up here."
            />
          )}
        </div>
      ) : (
        <History history={history} now={now} waiting={period !== history.period} />
      )}

      {history && <Meaning history={history} />}
      <CountAgain now={now} indexing={indexing} />
    </>
  )
}

// ── what is left of the plans ──

/** As many limits stand beside each other; the others go under them, in the same columns. */
const LIMITS_BESIDE = 3

/** Every signed-in account with a plan, and how far into each of its limits it is: one grid, so that
    the names, and the first, second and third limit of every account, stand under each other. */
function PlanLimits({ now }: { now: number }) {
  const { agents, complete } = useAgents()
  const display = useLimitDisplay()
  useFreshLimits(agents, complete, now)
  const plans = agents.flatMap((agent) =>
    agent.accounts
      .filter((account) => account.signedIn && (account.limits?.length ?? 0) > 0)
      .map((account) => ({ agent, account })),
  )
  if (plans.length === 0) return null
  // A plan split by family has the families' names in a column before their rings.
  const most = Math.max(
    ...plans.flatMap(({ account }) =>
      limitGroups(account.limits).map((group) => group.limits.length + (group.family ? 1 : 0)),
    ),
  )
  const columns: CSSProperties & Record<'--limits', number> = {
    '--limits': Math.min(most, LIMITS_BESIDE),
  }
  return (
    <>
      <Heading title="Your plans">
        <Choose<LimitDisplay>
          label="Show plan limits as"
          value={display}
          onChange={setLimitDisplay}
          options={[
            { id: 'used', label: 'Used' },
            { id: 'remaining', label: 'Remaining' },
          ]}
        />
      </Heading>
      <PlanList columns={columns}>
        {plans.map(({ agent, account }) => (
          <Plan
            key={`${agent.id}:${account.id}`}
            agent={agent}
            account={account}
            display={display}
            now={now}
          />
        ))}
      </PlanList>
    </>
  )
}

/** The box of the plans: what stands under its rings is as long as all of them have room for. */
function PlanList({ columns, children }: { columns: CSSProperties; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null)
  // The times and the names change with what is drawn, the room with the window.
  useLayoutEffect(() => {
    if (list.current) fitResets(list.current)
  })
  useLayoutEffect(() => {
    const box = list.current
    if (!box) return
    const sizes = new ResizeObserver(() => fitResets(box))
    sizes.observe(box)
    return () => sizes.disconnect()
  }, [])
  return (
    <div className="yl-set__sheet f-usage-plans" style={columns} ref={list}>
      {children}
    </div>
  )
}

function Plan({
  agent,
  account,
  display,
  now,
}: {
  agent: Agent
  account: AgentAccount
  display: LimitDisplay
  now: number
}) {
  const name = nameOf(agent, account)
  const plan = account.plan ? planName(account.plan) : ''
  // An account that is known by its plan or its agent alone has no name of its own to say.
  const who = name === agent.name || name === plan ? '' : name
  return (
    <div className="f-set__row f-usage-plan" data-big="">
      <Sign>
        <ProviderLogo src={logoFor(agent)} />
      </Sign>
      <span className="yl-set__words">
        <span className="f-usage-plan__agent">
          <span className="yl-set__label">{agent.name}</span>
          {plan && <span title={plan}>{plan}</span>}
        </span>
        {who && (
          <span className="yl-set__about" title={who}>
            {who}
          </span>
        )}
      </span>
      <div className="f-usage-rings">
        {limitGroups(account.limits).map(({ family, limits }) => (
          <Fragment key={family}>
            {family && <span className="f-usage-family">{family}</span>}
            {limits.map(({ limit, word }) => (
              <LimitRing
                key={limit.id}
                name={name}
                limit={limit}
                word={word}
                display={display}
                now={now}
              />
            ))}
          </Fragment>
        ))}
      </div>
    </div>
  )
}

// ── what was used ──

function History({
  history,
  now,
  waiting,
}: {
  history: UsageHistory
  now: number
  waiting: boolean
}) {
  const [figure, setFigure] = useState<Figure>('value')
  const [read, setRead] = useState<number>()
  const parts: ChartPart[] = history.agents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    mark: LOGO[agent.id] ? <ProviderLogo src={LOGO[agent.id]!} /> : null,
    tokens: agent.tokens,
    value: agent.value,
    slots: agent.slots,
    unpriced: unpricedTokens(agent) > 0,
  }))
  const axis = axisOf(history, now)
  const priceless = nothingPriced(history)

  return (
    <div className="f-usage" data-waiting={waiting || undefined}>
      <div className="yl-set__sheet">
        <div className="f-usage-head">
          <span className="f-usage-head__words" key={`${figure}:${history.period}`}>
            {read !== undefined && read < axis.slots.length ? (
              <OneBar when={axis.slots[read]!} parts={parts} slot={read} figure={figure} />
            ) : (
              <>
                <b>{sayUse(figure, history, priceless)}</b>
                <span className="f-usage-totals">
                  {priceless
                    ? 'No price known'
                    : figure === 'value'
                      ? `${formatTokens(history.tokens)} tokens`
                      : `${formatValue(history.value)} at API prices`}
                  {' · '}
                  {plural(history.sessions, 'chat', 'chats')} on{' '}
                  {plural(history.activeDays, 'day', 'days')}
                </span>
              </>
            )}
          </span>
          <Choose<Figure>
            label="Show"
            value={figure}
            onChange={setFigure}
            options={[
              { id: 'value', label: 'Cost' },
              { id: 'tokens', label: 'Tokens' },
            ]}
          />
        </div>
        <UsageChart
          parts={parts}
          figure={priceless ? 'tokens' : figure}
          axis={axis}
          unit={history.span === 7 ? 'week' : 'day'}
          read={read}
          onRead={setRead}
        />
      </div>

      <Heading title="Agents and models" />
      {history.agents.map((agent) => (
        <AgentUse
          key={`${agent.id}:${history.period}`}
          agent={agent}
          figure={figure}
          whole={history}
        />
      ))}
      <Accounts history={history} figure={figure} />
    </div>
  )
}

/** The figure while a bar is read: that day's, and what each agent had in it. */
function OneBar({
  when,
  parts,
  slot,
  figure,
}: {
  when: string
  parts: readonly ChartPart[]
  slot: number
  figure: Figure
}) {
  const inIt = parts.filter((part) => {
    const own = part.slots[slot]
    return !!own && own.tokens + own.value > 0
  })
  const all = {
    tokens: inIt.reduce((sum, part) => sum + part.slots[slot]!.tokens, 0),
    value: inIt.reduce((sum, part) => sum + part.slots[slot]!.value, 0),
  }
  const unpriced = inIt.some((part) => part.unpriced)
  return (
    <>
      <b>{sayUse(figure, all, unpriced)}</b>
      <span className="f-usage-totals" role="status">
        {[
          when,
          ...(inIt.length > 1
            ? inIt.map((part) => `${part.name} ${sayUse(figure, part.slots[slot]!, part.unpriced)}`)
            : []),
        ].join(' · ')}
      </span>
    </>
  )
}

/** A part of everything, as its bar and in words. Without a price it is a part of the tokens; beside
    others that have one its bar is quiet, as it measures something else. */
function shareOf(
  part: UsageFigures,
  whole: UsageHistory,
  figure: Figure,
  unpriced: boolean,
): { share: number; amount: string; quiet: boolean } {
  const inTokens = figure === 'tokens' || unpriced
  const of = inTokens ? whole.tokens : whole.value
  return {
    share: of > 0 ? (inTokens ? part.tokens : part.value) / of : 0,
    amount: sayUse(figure, part, unpriced),
    quiet: figure === 'value' && unpriced && whole.value > 0,
  }
}

/** A part of the whole: who, how much of it as a bar, and the amount. */
function Share({
  mark,
  name,
  id,
  share,
  amount,
  quiet = false,
}: {
  mark?: string | undefined
  name: string
  /** What it is called where it was read, said on hover. */
  id?: string
  share: number
  amount: ReactNode
  /** Its bar is measured in tokens beside others in dollars. */
  quiet?: boolean
}) {
  return (
    <div className="f-set__row f-usage-share" role="row" data-marked={mark ? '' : undefined}>
      <span role="cell" className="f-usage-table__name" title={id ?? name}>
        {mark && <ProviderLogo src={mark} />}
        {name}
      </span>
      <span
        role="cell"
        className="f-usage-share__bar"
        aria-label={`${Math.round(share * 100)}%${quiet ? ' of the tokens' : ''}`}
        data-quiet={quiet || undefined}
      >
        <i style={{ width: `${share > 0 ? Math.max(1.5, share * 100) : 0}%` }} />
      </span>
      <span role="cell" className="f-usage-share__amount" data-quiet={quiet || undefined}>
        {amount}
      </span>
    </div>
  )
}

/** An agent's tokens without a price are said beside its cost from this part of its tokens on. */
const WORTH_SAYING = 0.05

/** What one agent used, and under it each of its models with its share of everything: the first few,
    then the rest. */
function AgentUse({
  agent,
  figure,
  whole,
}: {
  agent: UsageAgent
  figure: Figure
  whole: UsageHistory
}) {
  const [all, setAll] = useState(false)
  const { agents } = useAgents()
  // The histories know a model by its id: here it goes by the name the model menu gives it.
  const listed = agents.find((one) => sameSource(one.id, agent.id))
  const names = listed
    ? usedNames(listed.models ?? [], agent.models)
    : // Agents that run through one provider are counted together (Kiro, Devin, …).
      usedNamesOf(
        agents.filter((one) => parseSourceId(one.id)?.provider === agent.id),
        agent.models,
      )
  const models = agent.models
    .map((model, at) => ({
      model,
      name: names[at] ?? model.name,
      ...shareOf(model, whole, figure, hasNoPrice(model)),
    }))
    .sort((a, b) => b.share - a.share || b.model.tokens - a.model.tokens)
  const unpriced = unpricedTokens(agent)
  const beside =
    figure === 'value' && agent.value > 0 && unpriced >= agent.tokens * WORTH_SAYING
      ? ` · ${formatTokens(unpriced)} tokens without a price`
      : ''
  // One more is no longer than the row that would say so.
  const first = models.length <= MODELS_SHOWN + 1 ? models.length : MODELS_SHOWN
  const rest = models.length - first
  const row = ({ model, name, share, amount, quiet }: (typeof models)[number]) => (
    <Share
      key={model.name}
      name={name}
      id={model.name}
      share={share}
      quiet={quiet}
      amount={`${figure === 'value' && model.pricing === 'family' ? '≈ ' : ''}${amount}`}
    />
  )
  return (
    <div className="yl-set__sheet f-usage-agent" role="table" aria-label={agent.name}>
      <div className="f-set__row" data-big="" role="row">
        <Sign>{LOGO[agent.id] && <ProviderLogo src={LOGO[agent.id]!} />}</Sign>
        <span className="yl-set__words" role="cell">
          <span className="yl-set__label">{agent.name}</span>
          <span className="yl-set__about">
            {plural(agent.sessions, 'chat', 'chats')}
            {beside}
          </span>
        </span>
        <span className="f-usage-agent__amount" role="cell">
          {sayUse(figure, agent, unpriced > 0)}
        </span>
      </div>
      {models.slice(0, first).map(row)}
      <Fold>{all && rest > 0 && models.slice(first).map(row)}</Fold>
      {rest > 0 && (
        <button
          className="yl-set__add f-usage-more"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? 'Fewer models' : `${rest} more models`}
        </button>
      )}
    </div>
  )
}

/** The sign-ins of the agents that were used with more than one, by the names Settings gives them. */
function Accounts({ history, figure }: { history: UsageHistory; figure: Figure }) {
  const { agents } = useAgents()
  const rows = history.agents.flatMap((agent) =>
    (agent.accounts ?? []).map((account) => {
      const known = agents.find((one) => sameSource(one.id, agent.id))
      const own = known?.accounts.find((one) => one.id === account.id)
      return {
        agent,
        account,
        name:
          known && own
            ? nameOf(known, own)
            : // Its agent is off, or it was removed: a name it was given, never a made-up number.
              (givenLabel(account.id, account.label) ??
              (account.id === DEFAULT_ACCOUNT ? agent.name : `Removed ${agent.name} account`)),
      }
    }),
  )
  if (rows.length === 0) return null
  return (
    <>
      <Heading title="By account" />
      <div className="yl-set__sheet" role="table" aria-label="By account">
        {rows.map(({ agent, account, name }) => (
          <Share
            key={`${agent.id}:${account.id}`}
            mark={LOGO[agent.id]}
            name={name}
            {...shareOf(account, history, figure, onlyTokens(account, unpricedTokens(agent) > 0))}
          />
        ))}
      </div>
    </>
  )
}

// ── what the figures mean ──

function Meaning({ history }: { history: UsageHistory }) {
  // With no price at all there is no cost on the page to explain.
  const priceless = nothingPriced(history)
  const partial = !priceless && history.priced !== undefined && history.priced < 0.95
  const sibling = history.agents.some((agent) => agent.models.some((m) => m.pricing === 'family'))
  const words = [
    ...(history.tokens > 0 && !priceless
      ? ['Cost is at API prices, not what your plan bills.']
      : []),
    ...(partial
      ? [
          `Prices are known for ${Math.floor((history.priced ?? 0) * 100)}% of these tokens, so the real total is higher.`,
        ]
      : []),
    ...history.warnings,
    ...(sibling ? ['≈ is an estimate from a similar model.'] : []),
  ]
  return words.length > 0 ? (
    <p className="yl-set__hint yl-set__hint--after">{words.join(' ')}</p>
  ) : null
}

/** Counts everything again from scratch, then says how far it is until it's read. The chats and
    the agents' own histories are only read, so it starts at once, with nothing to confirm. */
function CountAgain({
  now,
  indexing,
}: {
  now: number
  indexing: { done: number; total: number } | undefined
}) {
  const { rebuilding, rebuilt, failed, history } = useUsage()
  const reading = rebuilt ? history?.scanning : indexing
  const error = failed?.action === 'rebuild' ? failed.error : undefined
  return (
    <div className="yl-set__sheet f-usage-again">
      <SettingRow
        icon={<AgainIcon />}
        label="Numbers look wrong?"
        info={
          history && history.indexedAt > 0 && !reading
            ? `Counted ${ago(history.indexedAt, now)}`
            : undefined
        }
        detail={
          error && (
            <span className="yl-set__note--error" role="alert">
              It didn’t start. {error}
            </span>
          )
        }
      >
        {rebuilding || reading ? (
          <span className="yl-set__state" role="status">
            <RunningIcon kind="chase" />
            {!reading
              ? 'Starting'
              : reading.total > 0
                ? `${formatInteger(reading.done)} of ${formatInteger(reading.total)} files`
                : 'Counting'}
          </span>
        ) : (
          <button className="yl-set__btn" onClick={rebuildUsage}>
            Count again
          </button>
        )}
      </SettingRow>
    </div>
  )
}

export { usageAvailable } from '../features/usage/usage'
