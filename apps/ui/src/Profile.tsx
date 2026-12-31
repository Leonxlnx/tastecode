import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
} from 'react'
import type { Agent, GitHubStatus, ProfileDay, ProfileStats } from '@yolren/contracts'
import { logoFor, nameOf, planName, tightest, useAgents } from './agents'
import { Avatar } from './Avatar'
import { githubStatus, listPullRequests, useGitHubAccount, type PullRequests } from './connect'
import { shortLimit } from './engine/agents/limit-words'
import { showLimit, useLimitDisplay } from './features/usage/limitDisplay'
import { CameraIcon, GitHubIcon, PhotoIcon, TrashIcon } from './icons'
import { keptStats, NAME_MAX, readStats, saveMe, useMe, faceOf } from './me'
import { plainYear, WORDS } from './locale'
import { reducedMotion } from './pages/motion'
import { PullRequestIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { isPicture, PictureCrop } from './PictureCrop'
import { PRODUCT_NAME } from './product'
import { ProviderLogo } from './ProviderLogo'
import type { SettingsSection } from './Settings'
import { Tip } from './Tip'
import { useChats } from './chat/store'
import { projectFolders, useWorkspace } from './workspace'
import './styles/chat.css'

const MAC = navigator.userAgent.includes('Mac')
const WEEKS = 53
const REREAD_MS = 1200

const NUMBER = new Intl.NumberFormat(WORDS)
const COMPACT = new Intl.NumberFormat(WORDS, { notation: 'compact', maximumFractionDigits: 1 })
const DAY_LONG = new Intl.DateTimeFormat(WORDS, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
})
const DAY_SHORT = new Intl.DateTimeFormat(WORDS, { month: 'short', day: 'numeric' })
const MONTH = new Intl.DateTimeFormat(WORDS, { month: 'short' })
const MONTH_YEAR = new Intl.DateTimeFormat(WORDS, { month: 'long', year: 'numeric' })
const WEEKDAY = new Intl.DateTimeFormat(WORDS, { weekday: 'short' })

type WeekInfo = { firstDay: number }

function weekStart(): number {
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => WeekInfo
      weekInfo?: WeekInfo
    }
    return (locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay ?? 7) % 7
  } catch {
    return 0
  }
}

const WEEK_START = weekStart()

const pad = (n: number) => String(n).padStart(2, '0')
const keyOf = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

const plural = (n: number, one: string, many = `${one}s`) =>
  `${NUMBER.format(n)} ${n === 1 ? one : many}`

type Cell = {
  key: string
  at: number
  count: number
  level: number
  future: boolean
  turns: string
  day: string
  label: string
}

type Year = {
  cells: Cell[]
  months: { week: number; label: string }[]
  total: number
  active: number
  current: number
  longest: number
  busiest: Cell | null
}

function yearOf(days: ProfileDay[], today: string): Year {
  const counts = new Map(days.map((one) => [one.day, one.turns]))
  const [y, m, d] = today.split('-').map(Number)
  const end = new Date(y!, m! - 1, d!, 12)
  const back = (end.getDay() - WEEK_START + 7) % 7
  const first = new Date(end)
  first.setDate(end.getDate() - back - (WEEKS - 1) * 7)
  const cells: Cell[] = []
  for (let i = 0; i < WEEKS * 7; i++) {
    const date = new Date(first)
    date.setDate(first.getDate() + i)
    const future = date.getTime() > end.getTime()
    const key = keyOf(date)
    cells.push({
      key,
      at: date.getTime(),
      count: future ? 0 : (counts.get(key) ?? 0),
      level: 0,
      future,
      turns: '',
      day: '',
      label: '',
    })
  }
  const lit = cells
    .filter((cell) => cell.count > 0)
    .map((cell) => cell.count)
    .sort((a, b) => a - b)
  const at = (share: number) => lit[Math.min(lit.length - 1, Math.floor(share * lit.length))] ?? 0
  const steps = [at(0.25), at(0.5), at(0.75)]
  let run = 0
  let longest = 0
  let busiest: Cell | null = null
  for (const cell of cells) {
    const step = steps.findIndex((most) => cell.count <= most)
    cell.level = cell.count <= 0 ? 0 : step < 0 ? 4 : step + 1
    cell.turns = `${cell.count === 0 ? 'No' : NUMBER.format(cell.count)} turn${cell.count === 1 ? '' : 's'}`
    cell.day = plainYear(DAY_LONG.format(cell.at))
    cell.label = `${cell.turns} on ${cell.day}`
    if (cell.future) continue
    run = cell.count > 0 ? run + 1 : 0
    longest = Math.max(longest, run)
    if (cell.count > 0 && (!busiest || cell.count > busiest.count)) busiest = cell
  }
  const shown = cells.filter((cell) => !cell.future)
  let current = 0
  let from = shown.length - 1
  if (shown[from]?.count === 0) from -= 1
  while (from >= 0 && shown[from]!.count > 0) {
    current += 1
    from -= 1
  }
  const months: { week: number; label: string }[] = []
  for (let week = 0; week < WEEKS; week++) {
    const date = new Date(cells[week * 7]!.at)
    if (week > WEEKS - 3) break
    if (week > 0 && new Date(cells[(week - 1) * 7]!.at).getMonth() === date.getMonth()) continue
    const one = { week, label: MONTH.format(date) }
    const last = months[months.length - 1]
    if (last && week - last.week < 3) {
      if (last.week === 0) months[months.length - 1] = one
      continue
    }
    months.push(one)
  }
  return {
    cells,
    months,
    total: lit.reduce((sum, n) => sum + n, 0),
    active: lit.length,
    current,
    longest,
    busiest,
  }
}

const ROW_LABELS = Array.from({ length: 7 }, (_, row) => {
  const weekday = (WEEK_START + row) % 7
  const sample = new Date(2026, 0, 4 + weekday)
  return weekday === 1 || weekday === 3 || weekday === 5 ? WEEKDAY.format(sample) : ''
})

/** A model's name and its agent's logo, from the agents' own model lists; else its id. */
function modelLook(agents: Agent[], source: string, raw: string) {
  const owners = [
    ...agents.filter((agent) => agent.id === source),
    ...agents.filter((agent) => agent.id !== source),
  ]
  for (const agent of owners) {
    const found = (agent.models ?? []).find((model) => model.id === raw)
    if (found) return { name: found.name, logo: logoFor(agent) }
  }
  return { name: raw, logo: '' }
}

const HINT_GLIDE = { duration: 260, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }

function Heat({ year, ready }: { year: Year; ready: boolean }) {
  const [lit, setLit] = useState(-1)
  const [hint, setHint] = useState<{ at: number; dir: 1 | -1; still: boolean }>({
    at: -1,
    dir: 1,
    still: true,
  })
  const [seen, setSeen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const tip = useRef<HTMLSpanElement>(null)
  const stood = useRef(-1)
  const glide = useRef<Animation | null>(null)
  const today = year.cells.findLastIndex((cell) => !cell.future)
  const focusAt = lit >= 0 ? lit : today
  const shown = year.cells[hint.at]
  const hinted = hint.at >= 0

  const light = (to: number) => {
    if (to === lit) return
    setLit(to)
    if (to >= 0) setHint({ at: to, dir: to > hint.at ? 1 : -1, still: lit < 0 })
  }

  const go = (to: number) => {
    const cell = year.cells[to]
    if (!cell || cell.future) return
    light(to)
    requestAnimationFrame(() => {
      const el = grid.current?.querySelector<HTMLElement>(`[data-i="${to}"]`)
      el?.focus({ preventScroll: true })
      el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const by: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }
    const step = by[e.key]
    if (step !== undefined) go(focusAt + step)
    else if (e.key === 'Home') go(year.cells.findIndex((cell) => !cell.future))
    else if (e.key === 'End') go(today)
    else return
    e.preventDefault()
  }

  useLayoutEffect(() => {
    const el = tip.current
    if (hinted && el && !el.matches(':popover-open')) el.showPopover()
  }, [hinted])

  useLayoutEffect(() => {
    const was = stood.current
    stood.current = hint.at
    const el = tip.current
    const cells = grid.current
    if (!el || !cells || was < 0 || was === hint.at || reducedMotion()) return
    const look = getComputedStyle(el)
    if (Number(look.opacity) < 0.05) return
    const from = cells.querySelector(`[data-i="${was}"]`)?.getBoundingClientRect()
    const to = cells.querySelector(`[data-i="${hint.at}"]`)?.getBoundingClientRect()
    if (!from || !to) return
    const now = new DOMMatrixReadOnly(look.transform === 'none' ? undefined : look.transform)
    glide.current?.cancel()
    const dx = from.left + from.width / 2 - (to.left + to.width / 2) + now.m41
    const dy = from.top - to.top + now.m42
    glide.current = el.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
      HINT_GLIDE,
    )
  }, [hint.at])

  useEffect(() => {
    const el = root.current
    if (!el || seen) return
    const watch = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        setSeen(true)
        watch.disconnect()
      },
      { threshold: 0.35 },
    )
    watch.observe(el)
    return () => watch.disconnect()
  }, [seen])

  return (
    <div
      ref={root}
      className="yl-heat"
      data-seen={seen || undefined}
      data-filled={(seen && ready) || undefined}
      data-tip={lit >= 0 || undefined}
    >
      <div className="yl-heat__days" aria-hidden>
        {ROW_LABELS.map((label, row) => (
          <span key={row}>{label}</span>
        ))}
      </div>
      <div className="yl-heat__scroll">
        <div className="yl-heat__in">
          <div className="yl-heat__months" aria-hidden>
            {year.months.map((month) => (
              <span key={month.week} style={{ gridColumn: `${month.week + 1} / span 3` }}>
                {month.label}
              </span>
            ))}
          </div>
          <div
            ref={grid}
            className="yl-heat__cells"
            role="list"
            aria-label={`Turns by day, ${plural(year.total, 'turn')} in the last year`}
            onKeyDown={onKeyDown}
            onPointerOver={(e) => {
              const at = Number(
                (e.target as HTMLElement).closest<HTMLElement>('[data-i]')?.dataset['i'],
              )
              if (Number.isFinite(at) && !year.cells[at]?.future) light(at)
            }}
            onPointerLeave={() => {
              if (!grid.current?.contains(document.activeElement)) light(-1)
            }}
          >
            {year.cells.map((cell, i) => (
              <span
                key={cell.key}
                data-i={i}
                role="listitem"
                className="yl-vis__cell yl-heat__cell"
                data-level={cell.level}
                data-lit={i === lit || undefined}
                data-at={i === hint.at || undefined}
                data-future={cell.future || undefined}
                tabIndex={cell.future ? undefined : i === focusAt ? 0 : -1}
                aria-label={cell.future ? undefined : cell.label}
                aria-hidden={cell.future || undefined}
                style={{ '--yl-heat-d': Math.floor(i / 7) + (i % 7) } as CSSProperties}
                onFocus={() => light(i)}
                onBlur={(e) => {
                  if (!grid.current?.contains(e.relatedTarget)) light(-1)
                }}
              />
            ))}
          </div>
        </div>
      </div>
      {shown && (
        <span ref={tip} popover="manual" className="nd-tip nd-tip--above yl-heat__tip" aria-hidden>
          <SwapText text={shown.turns} dir={hint.dir} still={hint.still} />
          <SwapText text={shown.day} dir={hint.dir} still={hint.still} className="yl-heat__date" />
        </span>
      )}
    </div>
  )
}

function Stat({
  value,
  label,
  detail,
  at,
}: {
  value: string
  label: string
  detail?: string | undefined
  at: number
}) {
  return (
    <div className="yl-prof__stat" style={{ '--yl-vis-i': at } as CSSProperties}>
      <span className="yl-prof__big">
        <SwapText text={value} />
      </span>
      <span className="yl-prof__label">{label}</span>
      {/* Its line is kept while it is counted: the cards under it stay where they are. */}
      {detail !== undefined && (
        <span className="yl-prof__detail yl-arrive">{detail || '\u00a0'}</span>
      )}
    </div>
  )
}

function Totals({ stats, activeDays }: { stats: ProfileStats | null; activeDays: number }) {
  const dash = '–'
  const tiles = [
    { label: 'Chats', value: stats ? NUMBER.format(stats.chats) : dash },
    {
      label: 'Turns',
      value: stats ? NUMBER.format(stats.turns) : dash,
      detail: stats ? plural(stats.messages, 'message') : '',
    },
    {
      label: 'Tokens',
      value: stats ? COMPACT.format(stats.tokens.in + stats.tokens.out) : dash,
      detail: stats
        ? `${COMPACT.format(stats.tokens.in)} in · ${COMPACT.format(stats.tokens.out)} out`
        : '',
    },
    {
      label: 'Active days',
      value: stats ? NUMBER.format(activeDays) : dash,
      detail: stats ? 'in the last year' : '',
    },
  ]
  return (
    <div className="yl-set__sheet">
      <div className="yl-set__card yl-prof__stats">
        {tiles.map((tile, i) => (
          <Stat
            key={tile.label}
            at={i}
            value={tile.value}
            label={tile.label}
            detail={tile.detail}
          />
        ))}
      </div>
      <p className="yl-prof__note">Every chat in {PRODUCT_NAME}, side chats included.</p>
    </div>
  )
}

function Activity({ year, ready }: { year: Year; ready: boolean }) {
  return (
    <div className="yl-set__sheet">
      <div className="yl-set__card yl-prof__heat">
        <Heat year={year} ready={ready} />
      </div>
      <div className="yl-prof__facts">
        <span>
          Current streak{' '}
          <b>
            <SwapText text={plural(year.current, 'day')} />
          </b>
        </span>
        <span>
          Longest{' '}
          <b>
            <SwapText text={plural(year.longest, 'day')} />
          </b>
        </span>
        {year.busiest && (
          <span className="yl-prof__fact-in">
            Busiest <b>{DAY_SHORT.format(year.busiest.at)}</b>, {plural(year.busiest.count, 'turn')}
          </span>
        )}
        <span className="yl-vis__scale yl-prof__scale" aria-hidden>
          Less
          {[0, 1, 2, 3, 4].map((n) => (
            <span key={n} className="yl-vis__cell" data-level={n} />
          ))}
          More
        </span>
      </div>
    </div>
  )
}

function Providers({ stats }: { stats: ProfileStats | null }) {
  const { agents } = useAgents()
  const display = useLimitDisplay()
  const shown = agents.filter(
    (agent) => agent.installed !== false || stats?.accounts.some((one) => one.agent === agent.id),
  )
  const models = new Map<string, { name: string; logo: string; tokens: number; chats: number }>()
  for (const one of stats?.models ?? []) {
    const look = modelLook(agents, one.agent, one.model)
    const was = models.get(look.name) ?? { ...look, tokens: 0, chats: 0 }
    was.tokens += one.tokens
    was.chats += one.chats
    models.set(look.name, was)
  }
  const ranked = [...models.values()].sort((a, b) => b.tokens - a.tokens)
  const top = ranked[0]?.tokens || 1

  return (
    <>
      {shown.map((agent) => {
        const ran = stats?.accounts.filter((one) => one.agent === agent.id) ?? []
        const accounts = agent.accounts.filter(
          (account) => account.signedIn || ran.some((one) => one.account === account.id),
        )
        const gone = ran.filter(
          (one) => !agent.accounts.some((account) => account.id === one.account),
        )
        const goneChats = gone.reduce((sum, one) => sum + one.chats, 0)
        return (
          <div key={agent.id} className="yl-set__sheet">
            <div className="yl-set__card">
              <div className="yl-set__agent">
                <span className="yl-set__icon">
                  <ProviderLogo src={logoFor(agent)} />
                </span>
                <span className="yl-set__agent-name">{agent.name}</span>
                <span className="yl-set__version">
                  {agent.installed === false
                    ? 'Not installed'
                    : agent.installed === null
                      ? 'Looking for it'
                      : (agent.version ?? '')}
                </span>
              </div>
              {accounts.map((account) => {
                const used = ran.find((one) => one.account === account.id)
                const limit = tightest(account)
                const state = limit && showLimit(limit, display)
                const name = nameOf(agent, account)
                // One without a name or an address goes by its plan: that is said once.
                const plan = (account.label || account.email) && planName(account.plan)
                return (
                  <div key={account.id} className="yl-prof__acct">
                    <span
                      className="yl-set__mark"
                      data-on={account.id === agent.active || undefined}
                      aria-label={account.id === agent.active ? 'In use' : undefined}
                    />
                    <span className="yl-prof__acct-words">
                      <span className="yl-prof__acct-top">
                        <span className="yl-set__name">{name}</span>
                        {plan && <span className="yl-set__plan">{plan}</span>}
                      </span>
                      <span className="yl-prof__acct-sub">
                        {used
                          ? `${plural(used.chats, 'chat')} · ${plural(used.turns, 'turn')} · ${COMPACT.format(used.tokens)} tokens`
                          : account.signedIn
                            ? 'Nothing run on it yet'
                            : 'Signed out'}
                      </span>
                    </span>
                    {limit && state && (
                      <span className="yl-set__state" data-high={state.high ? '' : undefined}>
                        {state.text} · {shortLimit(limit.label)}
                      </span>
                    )}
                  </div>
                )
              })}
              {accounts.length === 0 && (
                <p className="yl-prof__quiet">
                  {agent.installed === false ? 'Not on this computer.' : 'No account signed in.'}
                </p>
              )}
            </div>
            {goneChats > 0 && (
              <p className="yl-prof__note">
                And {plural(goneChats, 'chat')} on accounts no longer in {PRODUCT_NAME}.
              </p>
            )}
          </div>
        )
      })}
      {ranked.length > 0 && (
        <div className="yl-set__sheet">
          <div className="yl-set__card yl-prof__models">
            {ranked.map((model, i) => (
              <div
                key={model.name}
                className="yl-prof__model"
                style={{ '--yl-vis-i': i, '--yl-vis-step': '60ms' } as CSSProperties}
              >
                <span className="yl-set__icon">
                  {model.logo ? <ProviderLogo src={model.logo} /> : null}
                </span>
                <span className="yl-prof__model-name">{model.name}</span>
                <span className="yl-vis__track yl-prof__track">
                  <span
                    className="yl-vis__fill"
                    style={{ width: `${Math.max(1, (model.tokens / top) * 100)}%` }}
                  />
                </span>
                <span className="yl-prof__model-value">
                  {COMPACT.format(model.tokens)} <span>· {plural(model.chats, 'chat')}</span>
                </span>
              </div>
            ))}
          </div>
          <p className="yl-prof__note">Tokens by the model each chat ran on.</p>
        </div>
      )}
    </>
  )
}

type GitHub = { status: GitHubStatus; prs: PullRequests | null }
let githubKept: GitHub | null = null

function GitHubSheet({
  gh,
  onSettings,
  onPullRequests,
}: {
  gh: GitHub | null
  onSettings: () => void
  onPullRequests: () => void
}) {
  const status = gh?.status
  const list = gh?.prs?.state === 'ok' ? gh.prs.prs : null
  const open = list?.filter((pr) => pr.mine && (pr.state === 'open' || pr.state === 'draft'))
  const merged = list?.filter((pr) => pr.mine && pr.state === 'merged')
  const review = list?.filter(
    (pr) => pr.reviewing && !pr.mine && (pr.state === 'open' || pr.state === 'draft'),
  )
  const login = status?.accounts.find((one) => one.active)?.login ?? gh?.prs?.login
  const dash = '–'

  return (
    <div className="yl-set__sheet">
      <div className="yl-set__card">
        {status?.state === 'ok' && login ? (
          <>
            <div className="yl-prof__gh">
              <Avatar who={login} src={status.avatar} size={36} />
              <span className="yl-prof__gh-words">
                <span className="yl-prof__gh-name">{status.name || login}</span>
                <span className="yl-prof__gh-login">@{login}</span>
              </span>
              <span className="yl-set__version">gh {status.version ?? ''}</span>
            </div>
            <div className="yl-prof__stats yl-prof__stats--three">
              <Stat at={0} label="Open" value={open ? NUMBER.format(open.length) : dash} />
              <Stat at={1} label="Merged" value={merged ? NUMBER.format(merged.length) : dash} />
              <Stat at={2} label="To review" value={review ? NUMBER.format(review.length) : dash} />
            </div>
          </>
        ) : (
          <div className="yl-set__agent">
            <span className="yl-set__icon">
              <GitHubIcon />
            </span>
            <span className="yl-set__agent-name">GitHub</span>
            <span className="yl-set__version">
              {!status
                ? 'Asking the GitHub CLI…'
                : status.state === 'no-gh'
                  ? 'The GitHub CLI isn’t installed'
                  : status.state === 'signed-out'
                    ? 'Not signed in'
                    : (status.error ?? 'The GitHub CLI didn’t answer')}
            </span>
          </div>
        )}
      </div>
      <div className="yl-prd__tray">
        {status?.state === 'ok' ? (
          <button type="button" className="yl-np__btn yl-prd__btn" onClick={onPullRequests}>
            <PullRequestIcon size={14} />
            Pull requests
          </button>
        ) : null}
        <button type="button" className="yl-np__btn yl-prd__btn" onClick={onSettings}>
          <GitHubIcon size={14} />
          {status && status.state !== 'ok' && status.state !== 'no-gh'
            ? 'Sign in'
            : 'GitHub settings'}
        </button>
        {status?.state === 'no-gh' && (
          <span className="yl-prd__where">
            <code className="yl-prof__code">
              {MAC ? 'brew install gh' : 'winget install GitHub.cli'}
            </code>
          </span>
        )}
      </div>
    </div>
  )
}

export function Profile({
  onSettings,
  onPullRequests,
}: {
  onSettings: (section?: SettingsSection) => void
  onPullRequests: () => void
}) {
  const me = useMe()
  const chats = useChats()
  const [stats, setStats] = useState<ProfileStats | null>(keptStats)
  const [draft, setDraft] = useState(me.name)
  const [seen, setSeen] = useState(me.name)
  const [editing, setEditing] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [over, setOver] = useState(false)
  const [notice, setNotice] = useState<{ text: string; run: number } | null>(null)
  const [today, setToday] = useState(() => keyOf(new Date()))
  const picker = useRef<HTMLInputElement>(null)
  const nameField = useRef<HTMLInputElement>(null)
  const account = useGitHubAccount()
  const workspace = useWorkspace()
  const folders = projectFolders(workspace).join('\n')
  const [gh, setGh] = useState<GitHub | null>(githubKept)

  useEffect(() => {
    let live = true
    const read = async () => {
      const status = await githubStatus()
      if (!live) return
      setGh((was) => ({ status, prs: status.state === 'ok' ? (was?.prs ?? null) : null }))
      if (status.state !== 'ok') return
      const prs = await listPullRequests(folders ? folders.split('\n') : [])
      if (!live) return
      githubKept = { status, prs }
      setGh(githubKept)
    }
    void read()
    return () => {
      live = false
    }
  }, [account, folders])

  if (me.name !== seen) {
    setSeen(me.name)
    if (!editing) setDraft(me.name)
  }

  /** The totals could not be read, and how often they were asked for by hand since. */
  const [unread, setUnread] = useState(false)
  const [tries, setTries] = useState(0)
  const readAgain = () => {
    setUnread(false)
    setTries((was) => was + 1)
  }
  const latest = chats.reduce((most, chat) => Math.max(most, chat.updated), 0)
  const mark = `${chats.length}:${latest}`

  useEffect(() => {
    let live = true
    const timer = setTimeout(
      () =>
        void readStats().then((next) => {
          if (!live) return
          setStats(next.stats)
          setUnread(next.failed === true)
        }),
      keptStats() ? REREAD_MS : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [mark, tries])

  useEffect(() => {
    const tick = setInterval(() => setToday(keyOf(new Date())), 60_000)
    return () => clearInterval(tick)
  }, [])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 3600)
    return () => clearTimeout(timer)
  }, [notice])

  const say = (text: string) => setNotice((was) => ({ text, run: (was?.run ?? 0) + 1 }))

  const year = yearOf(stats?.days ?? [], today)

  const take = (picked: File | undefined) => {
    if (!picked) return
    if (!isPicture(picked)) return say(`That isn’t a picture ${PRODUCT_NAME} can use.`)
    setFile(picked)
  }

  const onDrop = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault()
    setOver(false)
    take(e.dataTransfer.files[0])
  }

  const commit = () => {
    setEditing(false)
    saveMe({ name: draft })
  }

  const since = stats?.first ? `On ${PRODUCT_NAME} since ${MONTH_YEAR.format(stats.first)}` : ''

  return (
    <div className="yl-prof">
      <div className="yl-prof__scroll">
        <div className="yl-edge" aria-hidden />
        <div className="yl-prof__col">
          <header className="yl-prof__head">
            <h1 className="yl-prof__title">Profile</h1>
          </header>

          <div className="yl-set__sheet">
            <div className="yl-set__card yl-prof__me">
              <button
                type="button"
                className="yl-prof__face yl-tipped"
                data-drop={over || undefined}
                aria-label={me.picture ? 'Change picture' : 'Add a picture'}
                onClick={() => picker.current?.click()}
                onDragOver={(e) => {
                  if (![...e.dataTransfer.types].includes('Files')) return
                  e.preventDefault()
                  setOver(true)
                }}
                onDragLeave={() => setOver(false)}
                onDrop={onDrop}
              >
                <span
                  key={me.picture ?? ''}
                  className="yl-prof__pic"
                  style={{ backgroundImage: `url(${faceOf(me)})` }}
                />
                <span className="yl-prof__pic-over" aria-hidden>
                  <CameraIcon size={18} />
                </span>
                <Tip label={me.picture ? 'Change picture' : 'Add a picture'} />
              </button>
              <div className="yl-prof__who">
                <input
                  ref={nameField}
                  className="yl-prof__name"
                  value={draft}
                  maxLength={NAME_MAX}
                  placeholder="Your name"
                  aria-label="Your name"
                  spellCheck={false}
                  autoComplete="off"
                  onFocus={() => setEditing(true)}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={commit}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return
                    if (e.key === 'Enter') nameField.current?.blur()
                    else if (e.key === 'Escape') {
                      e.preventDefault()
                      setDraft(me.name)
                      setEditing(false)
                      requestAnimationFrame(() => nameField.current?.blur())
                    }
                  }}
                />
                <p className="yl-prof__since">
                  {stats
                    ? since || 'Your first chat starts the count.'
                    : unread
                      ? 'Your totals could not be read.'
                      : 'Reading your chats…'}
                </p>
              </div>
            </div>
            <div className="yl-prd__tray">
              <button
                type="button"
                className="yl-np__btn yl-prd__btn"
                onClick={() => picker.current?.click()}
              >
                <PhotoIcon size={14} />
                {me.picture ? 'Change picture' : 'Add a picture'}
              </button>
              {me.picture && (
                <button
                  type="button"
                  className="yl-np__btn yl-prd__btn"
                  onClick={() => saveMe({ picture: null })}
                >
                  <TrashIcon size={14} />
                  Remove
                </button>
              )}
              <span className="yl-prd__where">Kept on this computer</span>
            </div>
          </div>

          <section className="yl-prof__section">
            <div className="yl-prof__heading">
              <h2>Totals</h2>
              {unread && (
                <button type="button" className="yl-set__btn" onClick={readAgain}>
                  Try again
                </button>
              )}
            </div>
            <Totals stats={stats} activeDays={year.active} />
          </section>

          <section className="yl-prof__section">
            <div className="yl-prof__heading">
              <h2>Activity</h2>
              <span>{stats ? `${plural(year.total, 'turn')} in the last year` : ''}</span>
            </div>
            <Activity year={year} ready={stats !== null} />
          </section>

          <section className="yl-prof__section">
            <div className="yl-prof__heading">
              <h2>Agents</h2>
              <button type="button" className="yl-set__btn" onClick={() => onSettings('accounts')}>
                Accounts
              </button>
            </div>
            <Providers stats={stats} />
          </section>

          <section className="yl-prof__section">
            <div className="yl-prof__heading">
              <h2>GitHub</h2>
            </div>
            <GitHubSheet
              gh={gh}
              onSettings={() => onSettings('github')}
              onPullRequests={onPullRequests}
            />
          </section>
        </div>
      </div>
      <input
        ref={picker}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        hidden
        onChange={(e) => {
          take(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      {notice && (
        <div key={notice.run} className="yl-prs__notice" role="status">
          {notice.text}
        </div>
      )}
      {file && (
        <PictureCrop
          file={file}
          onUse={(picture) => saveMe({ picture })}
          onClose={() => setFile(null)}
        />
      )}
    </div>
  )
}
