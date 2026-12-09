/**
 * Pull requests: a page on the dashboard card (the sidebar's module), yours and the ones
 * waiting for your review, from the GitHub CLI signed in as you (the host's github.ts).
 *
 * The list first, in a column down the middle of the card, and nothing beside it (a detail
 * pane that was always open, and tabs in a segmented well, were both rejected: "we don't
 * use that category style", "the right side panel thingy is always open"). It's organized
 * as the chat list is: a quiet heading that names how and is its menu's button (Status,
 * what needs you first; Repositories; All), then groups that fold, each with its count
 * rolling (Needs your review, Yours, Merged and closed, which starts folded; or a group a
 * repository). A row is one line: the state's mark, the title, a word for where it stands
 * (Draft, Approved, Changes asked in amber), then, in columns that line up down the list,
 * the repository and number, who opened it (their picture; not on yours), the checks as a
 * mark and how long ago it moved. A search over the list narrows it and opens every group.
 * ↑ ↓ from the search or the list move through the rows, Enter opens.
 *
 * Picking a pull request pushes its page in over the list (the list drifting back, as
 * Files' viewer does), a reading column: Back (Escape), where it is in the list with
 * previous and next (K and J) and Open on GitHub; then its sheet (state, title, who wants
 * what merged where, its size, and on the tray Chat about it, Review with agent and Check
 * out), its status as GitHub's merge box has it (checks, reviews, conflicts), its
 * description (Markdown, drawn as text, never HTML) and the files it changes. The detail is
 * read when it's opened and kept until the pull request moves (connect.ts). The list stays
 * as it was underneath, scrolled where you left it.
 *
 * Read when the page comes up, on Refresh, on coming back to the window after a minute, and
 * when who gh is signed in as changes (Settings); kept for the app's life. Without gh, or
 * signed out, it says how to get there, and signs in from here. Settings' GitHub section
 * can hide drafts and pull requests whose repository isn't opened here. How it's organized
 * and what's folded are kept in `yolren.prs.view`. Styles: desktop.css.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { PullRequest, PullRequestCheck, PullRequestDetail } from '@yolren/contracts'
import { Markdown } from './chat/Markdown'
import { openLink, sendMessage } from './chat/store'
import { newSetup } from './chat/outgoing'
import {
  checkoutPullRequest,
  keptDetail,
  listPullRequests,
  pullRequestDetail,
  useGitHubAccount,
  useGitHubPrefs,
  type PullRequests as Answer,
} from './connect'
import { Avatar } from './Avatar'
import { ChoiceMenu, type Choice } from './ChoiceMenu'
import { findAsked, useAskedPullRequest } from './features/commit/ask'
import { GitHubSignIn } from './GitHubSignIn'
import {
  ActivityIcon,
  ArrowIcon,
  BranchIcon,
  ChatIcon,
  CheckDiscIcon,
  ExternalIcon,
  FailedIcon,
  GitHubIcon,
  ListIcon,
  MergedIcon,
  PrClosedIcon,
  RefreshIcon,
  ReviewIcon,
  RunningIcon,
  SearchIcon,
  SkippedIcon,
} from './icons'
import { loadRecent } from './models'
import { ChevronIcon, FolderIcon, PullRequestIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { folderName } from './places'
import { PrActions } from './pr/Actions'
import { PrDetailsSection } from './pr/Details'
import { PrReview } from './pr/Review'
import { Tip } from './Tip'
import { useWorkspace } from './workspace'
import { PRODUCT_NAME } from './product'
import './styles/chat.css'

/** How the list is organized: by where each stands, by repository, or one list. */
type Organize = 'status' | 'repo' | 'all'
type View = { organize: Organize; folded: string[] }

const ORGANIZE: (Choice & { id: Organize })[] = [
  {
    id: 'status',
    label: 'Status',
    detail: 'What needs you comes first',
    icon: <ActivityIcon />,
  },
  {
    id: 'repo',
    label: 'Repositories',
    detail: 'Each repository’s pull requests',
    icon: <FolderIcon />,
  },
  { id: 'all', label: 'All', detail: 'One list, latest first', icon: <ListIcon /> },
]

const VIEW_KEY = 'yolren.prs.view'
/** From the organize button's edge to the middle of the menu's icon column, so its icons
    stand under the list's (the heading's padding, its own, half an icon). */
const HEAD_ICON = 10 + 8 - 4

function loadView(): View {
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as Partial<View>
    return {
      organize: ORGANIZE.some((one) => one.id === saved.organize) ? saved.organize! : 'status',
      // What's merged or closed starts folded away: it's rarely what you came for.
      folded: Array.isArray(saved.folded)
        ? saved.folded.filter((key): key is string => typeof key === 'string')
        : ['closed'],
    }
  } catch {
    return { organize: 'status', folded: ['closed'] }
  }
}

const isOpen = (pr: PullRequest) => pr.state === 'open' || pr.state === 'draft'

type Group = { key: string; name?: string; prs: PullRequest[] }

/** The list as it's organized: its groups in order, empty ones left out. */
function grouped(prs: PullRequest[], organize: Organize): Group[] {
  const latest = [...prs].sort((a, b) => b.updated - a.updated)
  if (organize === 'all') return [{ key: 'all', prs: latest }]
  if (organize === 'repo') {
    const repos = [...new Set(latest.map((pr) => pr.repo))]
    return repos.map((repo) => {
      const own = latest.filter((pr) => pr.repo === repo)
      // What's still open first, then what's merged or closed.
      return {
        key: `repo:${repo}`,
        name: repo,
        prs: [...own.filter(isOpen), ...own.filter((pr) => !isOpen(pr))],
      }
    })
  }
  return [
    {
      key: 'review',
      name: 'Needs your review',
      prs: latest.filter((pr) => isOpen(pr) && pr.reviewing),
    },
    { key: 'yours', name: 'Yours', prs: latest.filter((pr) => isOpen(pr) && !pr.reviewing) },
    { key: 'closed', name: 'Merged and closed', prs: latest.filter((pr) => !isOpen(pr)) },
  ].filter((group) => group.prs.length)
}

/** Read again on coming back to the window, if it's older than this. */
const STALE_MS = 60_000
/** Files and checks shown before "Show all". */
const FIRST_FILES = 8
const FIRST_CHECKS = 6
// Kept for the app's life: coming back to the page shows the last answer at once.
let cache: { answer: Answer; at: number } | null = null

/** How long ago, short: now, 12m, 5h, 3d, then the date. */
function ago(at: number, now: number) {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** How long ago, in words, for the detail: "5 hours ago", "on Mar 4". */
function agoWords(at: number, now: number) {
  const short = ago(at, now)
  if (short === 'now') return 'just now'
  const unit = short.at(-1)
  const n = Number(short.slice(0, -1))
  if (!Number.isFinite(n)) return `on ${short}`
  const word = unit === 'm' ? 'minute' : unit === 'h' ? 'hour' : 'day'
  return `${n} ${word}${n === 1 ? '' : 's'} ago`
}

/** A run's length: 45s, 3m 12s. */
function took(ms: number) {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const STATE_NAME: Record<PullRequest['state'], string> = {
  open: 'Open',
  draft: 'Draft',
  merged: 'Merged',
  closed: 'Closed',
}

function StateIcon({ pr, size = 16 }: { pr: PullRequest; size?: number }) {
  return pr.state === 'merged' ? (
    <MergedIcon size={size} />
  ) : pr.state === 'closed' ? (
    <PrClosedIcon size={size} />
  ) : (
    <PullRequestIcon size={size} />
  )
}

function ChecksMark({ checks }: { checks: PullRequest['checks'] }) {
  if (checks === 'failing')
    return (
      <span className="yl-pr__check" data-high="" title="Checks failing">
        <FailedIcon />
      </span>
    )
  if (checks === 'pending')
    return (
      <span className="yl-pr__check" title="Checks running">
        <RunningIcon kind="chase" />
      </span>
    )
  if (checks === 'passing')
    return (
      <span className="yl-pr__check" title="Checks pass">
        <CheckDiscIcon />
      </span>
    )
  // Its room all the same, so the columns line up.
  return <span className="yl-pr__check" aria-hidden />
}

function Count({ n }: { n: number }) {
  const [last, setLast] = useState(n)
  const [dir, setDir] = useState<1 | -1>(1)
  if (n !== last) {
    setLast(n)
    setDir(n < last ? -1 : 1)
  }
  return (
    <span className="yl-cgroup__count">
      <SwapText text={String(n)} dir={dir} />
    </span>
  )
}

/** Grey bars that stand in for lines while the detail is read. */
function Ghost({ lines }: { lines: number[] }) {
  return (
    <div className="yl-prd__ghost" aria-hidden>
      {lines.map((width, at) => (
        <span key={at} style={{ width: `${width}%`, animationDelay: `${at * 70}ms` }} />
      ))}
    </div>
  )
}

/* ---------- The list's rows ---------- */

/** One line: the mark, the title, where it stands, then the columns (repository, who,
    checks, when), each a fixed room so they line up down the list. */
function Row({
  pr,
  now,
  on,
  bare,
  onPick,
}: {
  pr: PullRequest
  now: number
  on: boolean
  /** Under its repository's name already: only its number. */
  bare: boolean
  onPick: () => void
}) {
  const open = isOpen(pr)
  return (
    <button
      className="yl-pr yl-hov"
      data-url={pr.url}
      data-on={on || undefined}
      data-shut={!open || undefined}
      onClick={onPick}
    >
      <span className="yl-pr__state" data-state={pr.state} title={STATE_NAME[pr.state]}>
        <StateIcon pr={pr} />
      </span>
      <span className="yl-pr__title">{pr.title}</span>
      {pr.state === 'draft' && <span className="yl-pr__word">Draft</span>}
      {open && pr.review === 'approved' && <span className="yl-pr__word">Approved</span>}
      {open && pr.review === 'changes' && (
        <span className="yl-pr__word" data-high="">
          Changes asked
        </span>
      )}
      <span className="yl-pr__repo">
        {!bare && `${pr.repo.split('/')[1]} `}
        <span>#{pr.number}</span>
      </span>
      <span className="yl-pr__who" title={pr.mine ? undefined : pr.author}>
        {!pr.mine && pr.author && <Avatar who={pr.author} src={pr.avatar} size={16} />}
      </span>
      <ChecksMark checks={open ? pr.checks : pr.checks === 'failing' ? 'failing' : ''} />
      <span className="yl-pr__time">{ago(pr.updated, now)}</span>
    </button>
  )
}

/* ---------- The detail ---------- */

function checkIcon(state: PullRequestCheck['state']) {
  return state === 'passing' ? (
    <CheckDiscIcon />
  ) : state === 'failing' ? (
    <FailedIcon />
  ) : state === 'pending' ? (
    <RunningIcon kind="chase" />
  ) : (
    <SkippedIcon />
  )
}

/** A line of the merge box: its mark, what it says, a quieter line, and what it opens to. */
function StatusRow({
  mark,
  high,
  title,
  detail,
  children,
  start = false,
}: {
  mark: ReactNode
  high?: boolean
  title: string
  detail?: string
  children?: ReactNode
  start?: boolean
}) {
  const [open, setOpen] = useState(start)
  const opens = children != null
  const inside = (
    <>
      <span className="yl-prd__mark" data-high={high || undefined}>
        {mark}
      </span>
      <span className="yl-prd__words">
        <span className="yl-prd__what">{title}</span>
        {detail && <span className="yl-prd__about">{detail}</span>}
      </span>
      {opens && <ChevronIcon className="yl-prd__chevron" />}
    </>
  )
  return (
    <div className="yl-prd__status" data-open={(opens && open) || undefined}>
      {opens ? (
        <button
          className="yl-prd__statusrow yl-hov"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {inside}
        </button>
      ) : (
        <div className="yl-prd__statusrow">{inside}</div>
      )}
      {opens && (
        <div className="yl-acc" data-open={open || undefined} inert={!open}>
          <div className="yl-acc__inner">
            <div className="yl-prd__inside">{children}</div>
          </div>
        </div>
      )}
    </div>
  )
}

function Checks({ checks, url }: { checks: PullRequestCheck[]; url: string }) {
  const [all, setAll] = useState(false)
  const shown = all ? checks : checks.slice(0, FIRST_CHECKS)
  return (
    <>
      {shown.map((check, at) => (
        <button
          key={`${check.name}${at}`}
          className="yl-prd__item yl-hov"
          disabled={!check.url}
          onClick={() => check.url && openLink(check.url)}
        >
          <span className="yl-prd__itemmark" data-state={check.state}>
            {checkIcon(check.state)}
          </span>
          <span className="yl-prd__itemname">{check.name}</span>
          {check.workflow && <span className="yl-prd__itemquiet">{check.workflow}</span>}
          <span className="yl-prd__itemend">
            {check.state === 'pending'
              ? 'Running'
              : check.state === 'skipped'
                ? 'Skipped'
                : check.took != null
                  ? took(check.took)
                  : ''}
          </span>
          {check.url && <ExternalIcon size={12} />}
        </button>
      ))}
      {checks.length > FIRST_CHECKS && !all && (
        <button className="yl-prd__more yl-hov" onClick={() => setAll(true)}>
          Show all {checks.length}
        </button>
      )}
      {checks.length === 0 && (
        <button className="yl-prd__more yl-hov" onClick={() => openLink(`${url}/checks`)}>
          See them on GitHub
        </button>
      )}
    </>
  )
}

const REVIEW_WORD: Record<PullRequestDetail['reviews'][number]['state'], string> = {
  approved: 'Approved',
  changes: 'Asked for changes',
  commented: 'Commented',
  requested: 'Asked to review',
  dismissed: 'Dismissed',
}

function FileRows({ detail, url }: { detail: PullRequestDetail; url: string }) {
  const [all, setAll] = useState(false)
  const files = all ? detail.files : detail.files.slice(0, FIRST_FILES)
  const most = Math.max(1, ...detail.files.map((file) => file.added + file.removed))
  return (
    <div className="yl-prd__box">
      {files.map((file) => {
        const slash = file.path.lastIndexOf('/')
        const total = file.added + file.removed
        // Five blocks, as the panel's Changes: lit by how much changed, inked by the share added.
        const lit = Math.max(1, Math.round((total / most) * 5))
        const added = total ? Math.round((file.added / total) * lit) : 0
        return (
          <button
            key={file.path}
            className="yl-prd__item yl-prd__file yl-hov"
            onClick={() => openLink(`${url}/files`)}
          >
            <span className="yl-prd__itemname">{file.path.slice(slash + 1)}</span>
            {file.kind !== 'changed' && (
              <span className="yl-prd__kind">
                {file.kind === 'added' ? 'New' : file.kind === 'removed' ? 'Deleted' : 'Moved'}
              </span>
            )}
            <span className="yl-prd__itemquiet">{slash > 0 ? file.path.slice(0, slash) : ''}</span>
            <span className="yl-prd__size">
              <span>+{file.added}</span>
              <span>−{file.removed}</span>
            </span>
            <span className="yl-prd__blocks" aria-hidden>
              {[0, 1, 2, 3, 4].map((at) => (
                <i key={at} data-on={at < added ? 'add' : at < lit ? 'del' : undefined} />
              ))}
            </span>
          </button>
        )
      })}
      {(detail.files.length > FIRST_FILES && !all) || detail.changed > detail.files.length ? (
        <button
          className="yl-prd__more yl-hov"
          onClick={() =>
            detail.files.length > FIRST_FILES && !all ? setAll(true) : openLink(`${url}/files`)
          }
        >
          {detail.files.length > FIRST_FILES && !all
            ? `Show all ${detail.files.length}`
            : `${detail.changed - detail.files.length} more on GitHub`}
        </button>
      ) : null}
    </div>
  )
}

function Detail({
  pr,
  now,
  busy,
  place,
  onBack,
  onStep,
  onChat,
  onCheckout,
  onSay,
  onChanged,
}: {
  pr: PullRequest
  now: number
  busy: boolean
  /** Where it is in the list as it's shown: "2 of 7". */
  place: { at: number; of: number }
  onBack: () => void
  /** The one before or after it in the list. */
  onStep: (by: 1 | -1) => void
  onChat: (review: boolean) => void
  onCheckout: () => void
  onSay: (text: string) => void
  /** Changed on GitHub from here (TasteCode's merge and review): read the list again. */
  onChanged?: () => void
}) {
  const [detail, setDetail] = useState<PullRequestDetail | null>(() => keptDetail(pr))
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    void pullRequestDetail(pr).then((answer) => {
      if (!live) return
      if (answer.detail) {
        setDetail(answer.detail)
        setError(null)
      } else setError(answer.error ?? 'GitHub didn’t answer.')
    })
    return () => {
      live = false
    }
  }, [pr])

  const open = isOpen(pr)
  const failing = detail?.checks.filter((check) => check.state === 'failing').length ?? 0
  const pending = detail?.checks.filter((check) => check.state === 'pending').length ?? 0
  const passing = detail?.checks.filter((check) => check.state === 'passing').length ?? 0
  const ran = detail?.checks.filter((check) => check.state !== 'skipped').length ?? 0

  const checksRow = () => {
    if (!detail) return null
    if (detail.checks.length === 0 && pr.checks === '') return null
    const [mark, high, title] =
      failing > 0
        ? [<FailedIcon key="m" size={14} />, true, `${plural(failing, 'check')} failing`]
        : pending > 0
          ? [<RunningIcon key="m" kind="chase" />, false, 'Checks are running']
          : [<CheckDiscIcon key="m" size={14} />, false, 'All checks passed']
    const detailLine =
      pending > 0 && failing === 0
        ? `${passing} of ${ran} done`
        : failing > 0
          ? `${passing} passed, ${failing} failed`
          : plural(passing, 'check')
    return (
      <StatusRow mark={mark} high={high} title={title} detail={detailLine} start={failing > 0}>
        <Checks checks={detail.checks} url={pr.url} />
      </StatusRow>
    )
  }

  const reviewsRow = () => {
    if (!detail || !open) return null
    const changes = detail.reviews.filter((one) => one.state === 'changes')
    const approved = detail.reviews.filter((one) => one.state === 'approved')
    const asked = detail.reviews.filter((one) => one.state === 'requested')
    const names = (list: typeof detail.reviews) =>
      list.map((one) => (one.who === 'you' ? 'you' : one.who)).join(', ')
    const [mark, high, title, line] =
      changes.length > 0
        ? [<FailedIcon key="m" size={14} />, true, 'Changes asked', `By ${names(changes)}`]
        : approved.length > 0
          ? [<CheckDiscIcon key="m" size={14} />, false, 'Approved', `By ${names(approved)}`]
          : pr.review === 'required' || asked.length > 0
            ? [
                <ReviewIcon key="m" size={14} />,
                false,
                'Waiting for a review',
                asked.length ? `${names(asked)} asked` : 'A review is required to merge',
              ]
            : [<ReviewIcon key="m" size={14} />, false, 'No reviews yet', 'None asked for']
    return (
      <StatusRow
        mark={mark}
        high={high}
        title={title}
        detail={line}
        {...(detail.reviews.length ? { children: <Reviewers detail={detail} /> } : {})}
      />
    )
  }

  const mergeRow = () => {
    if (!detail || !open) return null
    return detail.mergeable === 'conflicts' ? (
      <StatusRow
        mark={<FailedIcon size={14} />}
        high
        title="Has conflicts"
        detail={`With ${pr.base}: resolve them before it can merge`}
      />
    ) : detail.mergeable === 'yes' ? (
      <StatusRow
        mark={<CheckDiscIcon size={14} />}
        title="No conflicts"
        detail={`Can merge into ${pr.base}`}
      />
    ) : (
      <StatusRow
        mark={<RunningIcon kind="chase" />}
        title="Checking for conflicts"
        detail="GitHub is working it out"
      />
    )
  }

  return (
    <article className="yl-prd">
      <div className="yl-prd__nav">
        <button className="yl-prd__back yl-hov yl-tipped" onClick={onBack}>
          <ArrowIcon />
          Pull requests
          <Tip label="Back" keys="esc" />
        </button>
        <span className="yl-prd__place">
          {place.at + 1} of {place.of}
        </span>
        <button
          className="yl-tool yl-prd__step"
          aria-label="Previous pull request"
          disabled={place.at <= 0}
          onClick={() => onStep(-1)}
        >
          <ChevronIcon className="yl-prd__up" />
          <Tip label="Previous" keys="K" />
        </button>
        <button
          className="yl-tool yl-prd__step"
          aria-label="Next pull request"
          disabled={place.at >= place.of - 1}
          onClick={() => onStep(1)}
        >
          <ChevronIcon />
          <Tip label="Next" keys="J" />
        </button>
        <button
          className="yl-tool yl-prd__step"
          aria-label="Open on GitHub"
          onClick={() => openLink(pr.url)}
        >
          <ExternalIcon />
          <Tip label="Open on GitHub" end />
        </button>
      </div>

      <div className="yl-prd__sheet">
        <div className="yl-prd__card">
          <div className="yl-prd__kicker">
            <span className="yl-prd__chip" data-state={pr.state}>
              <StateIcon pr={pr} size={14} />
              {STATE_NAME[pr.state]}
            </span>
            <span className="yl-prd__repo">
              {pr.repo}
              <span>#{pr.number}</span>
            </span>
          </div>
          <h2 className="yl-prd__title">{pr.title}</h2>
          <div className="yl-prd__by">
            <Avatar who={pr.author || '?'} src={pr.avatar} />
            <span className="yl-prd__author">{pr.mine ? 'You' : pr.author}</span>
            <span className="yl-prd__quiet">
              {pr.state === 'merged' ? 'merged' : pr.state === 'closed' ? 'closed' : 'into'}
            </span>
            <span className="yl-prd__branch">{pr.base}</span>
            <span className="yl-prd__quiet">from</span>
            <button
              className="yl-prd__branch yl-tipped"
              onClick={() => {
                void navigator.clipboard?.writeText(pr.branch).then(
                  () => onSay(`Copied ${pr.branch}`),
                  () => {},
                )
              }}
            >
              <BranchIcon size={12} />
              {pr.branch}
              <Tip label="Copy the branch’s name" />
            </button>
          </div>
          <div className="yl-prd__facts">
            <span className="yl-prd__size">
              <span>+{pr.added}</span>
              <span>−{pr.removed}</span>
            </span>
            {detail ? (
              <>
                <span>{plural(detail.changed, 'file')}</span>
                <span>{plural(detail.commits, 'commit')}</span>
                {detail.comments > 0 && <span>{plural(detail.comments, 'comment')}</span>}
                <span>Opened {agoWords(detail.created, now)}</span>
              </>
            ) : (
              <span>Updated {agoWords(pr.updated, now)}</span>
            )}
            {detail?.labels.map((label) => (
              <span key={label} className="yl-prd__label">
                {label}
              </span>
            ))}
          </div>
        </div>
        <div className="yl-prd__tray">
          <button className="yl-np__btn yl-tipped" data-ink="" onClick={() => onChat(false)}>
            <ChatIcon size={14} />
            Chat about it
            <Tip
              label={
                pr.folder ? `A new chat in ${folderName(pr.folder)}` : 'A new chat, with no folder'
              }
            />
          </button>
          {open && (
            <button
              className="yl-np__btn yl-prd__btn yl-hov yl-tipped"
              onClick={() => onChat(true)}
            >
              <ReviewIcon size={14} />
              Review with agent
              <Tip label="The agent reads the diff and says what it would change" />
            </button>
          )}
          {pr.folder && open && (
            <button
              className="yl-np__btn yl-prd__btn yl-hov yl-tipped"
              disabled={busy}
              onClick={onCheckout}
            >
              {busy ? <RunningIcon kind="chase" /> : <BranchIcon size={14} />}
              Check out
              <Tip label={`gh pr checkout in ${folderName(pr.folder)}`} />
            </button>
          )}
          <span className="yl-prd__where">
            {pr.folder ? (
              <>
                <FolderIcon size={14} />
                {folderName(pr.folder)}
              </>
            ) : (
              'Not opened here'
            )}
          </span>
        </div>
      </div>

      {error && !detail ? (
        <p className="yl-prd__error">
          {error}{' '}
          <button className="yl-prd__link" onClick={() => openLink(pr.url)}>
            Open on GitHub
          </button>
        </p>
      ) : !detail ? (
        <div className="yl-prd__loading">
          <Ghost lines={[46, 38, 52]} />
          <Ghost lines={[92, 84, 88, 60]} />
        </div>
      ) : (
        <div className="yl-prd__more-in">
          {(checksRow() || reviewsRow() || mergeRow()) && (
            <section className="yl-prd__section">
              <h3 className="yl-prd__heading">Status</h3>
              <div className="yl-prd__box">
                {checksRow()}
                {reviewsRow()}
                {mergeRow()}
              </div>
            </section>
          )}

          <PrActions key={`merge:${pr.url}`} pr={pr} onSay={onSay} onChanged={onChanged} />

          <section className="yl-prd__section">
            <h3 className="yl-prd__heading">Description</h3>
            {detail.body ? (
              <div className="yl-prd__body">
                <Markdown text={detail.body} />
              </div>
            ) : (
              <p className="yl-prd__none">No description.</p>
            )}
          </section>

          {detail.files.length > 0 && (
            <section className="yl-prd__section">
              <h3 className="yl-prd__heading">
                Files changed
                <span className="yl-prd__count">{detail.changed}</span>
              </h3>
              <FileRows detail={detail} url={pr.url} />
            </section>
          )}

          <PrDetailsSection key={`details:${pr.url}`} pr={pr} onSay={onSay} onChanged={onChanged} />

          <PrReview key={`review:${pr.url}`} pr={pr} onSay={onSay} onChanged={onChanged} />
        </div>
      )}
    </article>
  )
}

function Reviewers({ detail }: { detail: PullRequestDetail }) {
  return (
    <>
      {detail.reviews.map((review) => (
        <div key={review.who} className="yl-prd__item" data-still="">
          <Avatar who={review.who} src={review.avatar} size={18} />
          <span className="yl-prd__itemname">{review.who}</span>
          <span className="yl-prd__itemend" data-high={review.state === 'changes' || undefined}>
            {REVIEW_WORD[review.state]}
          </span>
        </div>
      ))}
    </>
  )
}

/* ---------- The page ---------- */

export function PullRequests({
  onChat,
  onSettings,
}: {
  /** A chat was started from a pull request: this tab turns to it. */
  onChat: (chat: string) => void
  /** Opens Settings' GitHub section. */
  onSettings: () => void
}) {
  const workspace = useWorkspace()
  const prefs = useGitHubPrefs()
  const account = useGitHubAccount()
  const [answer, setAnswer] = useState<Answer | null>(cache?.answer ?? null)
  const [loading, setLoading] = useState(!cache)
  const [view, setView] = useState(loadView)
  const [query, setQuery] = useState('')
  // The row the keys are on, and the pull request whose page is (or was last) up.
  const [cursor, setCursor] = useState<string | null>(null)
  const [byKeys, setByKeys] = useState(false)
  const [picked, setPicked] = useState<string | null>(null)
  const [opened, setOpened] = useState(false)
  const [menu, setMenu] = useState(false)
  const [menuKeys, setMenuKeys] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; high?: boolean; run: number } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const organize = useRef<HTMLButtonElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const firstAccount = useRef(account)

  const folders = workspace.opened.map((one) => one.id)

  const read = async () => {
    setLoading(true)
    const next = await listPullRequests(folders)
    cache = { answer: next, at: Date.now() }
    setAnswer(next)
    setLoading(false)
    setNow(Date.now())
  }

  useEffect(() => {
    if (!cache || Date.now() - cache.at > STALE_MS) void read()
    const onFocus = () => {
      if (!cache || Date.now() - cache.at > STALE_MS) void read()
    }
    window.addEventListener('focus', onFocus)
    const clock = setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      window.removeEventListener('focus', onFocus)
      clearInterval(clock)
    }
    // Read once as the page comes up; Refresh reads again.
  }, [])

  // Signed in, out or as someone else (Settings, or the ask here): read again.
  useEffect(() => {
    if (account === firstAccount.current) return
    firstAccount.current = account
    void read()
    // Only when the account changes.
  }, [account])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 3600)
    return () => clearTimeout(timer)
  }, [notice])

  const keep = (next: View) => {
    setView(next)
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(next))
    } catch {
      // Private mode: it lasts until the window closes.
    }
  }
  const fold = (key: string) =>
    keep({
      ...view,
      folded: view.folded.includes(key)
        ? view.folded.filter((one) => one !== key)
        : [...view.folded, key],
    })

  const allowed = (pr: PullRequest) =>
    (prefs.drafts || pr.state !== 'draft') && (!prefs.onlyOpened || Boolean(pr.folder))
  const prs = (answer?.prs ?? []).filter(allowed)
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = (pr: PullRequest) => {
    const all = `${pr.title} ${pr.repo} #${pr.number} ${pr.branch} ${pr.author}`.toLowerCase()
    return terms.every((term) => all.includes(term))
  }
  const searching = terms.length > 0
  const groups = grouped(prs.filter(found), view.organize)
  // A search opens every group: what it found is never folded away.
  const unfolded = (group: Group) => searching || !group.name || !view.folded.includes(group.key)
  // The rows the keys move through: those that show, in the order drawn.
  const reachable = groups.flatMap((group) => (unfolded(group) ? group.prs : []))
  // The page's place among them all, folded or not, so next and previous reach every one.
  const everything = groups.flatMap((group) => group.prs)
  const current = prs.find((pr) => pr.url === picked) ?? null
  const label = ORGANIZE.find((one) => one.id === view.organize)!.label

  const say = (text: string, high?: boolean) =>
    setNotice({ text, ...(high ? { high } : {}), run: Date.now() })

  const open = (pr: PullRequest) => {
    setPicked(pr.url)
    setCursor(pr.url)
    setOpened(true)
    pane.current?.scrollTo({ top: 0 })
  }

  // One opened from Changes (features/commit/ask.ts): read again until GitHub's list has it,
  // then open it.
  useAskedPullRequest((asked) => {
    setLoading(true)
    void findAsked(() => listPullRequests(folders), asked).then(({ list, row }) => {
      cache = { answer: list, at: Date.now() }
      setAnswer(list)
      setLoading(false)
      setNow(Date.now())
      if (row) open(row)
    })
  })

  /** Back to the list, the row it came from under the keys again. */
  const back = () => {
    setOpened(false)
    requestAnimationFrame(() => {
      const row = picked
        ? list.current?.querySelector<HTMLElement>(`[data-url="${CSS.escape(picked)}"]`)
        : null
      ;(row ?? search.current)?.focus({ preventScroll: true })
    })
  }

  /** ↑ ↓ from the list or the search: the next row, kept in view. */
  const move = (by: 1 | -1) => {
    if (!reachable.length) return
    const at = reachable.findIndex((pr) => pr.url === cursor)
    const next = reachable[Math.min(reachable.length - 1, Math.max(0, at + by))]!
    setCursor(next.url)
    setByKeys(true)
    requestAnimationFrame(() => {
      const row = list.current?.querySelector<HTMLElement>(`[data-url="${CSS.escape(next.url)}"]`)
      row?.scrollIntoView({ block: 'nearest' })
      if (document.activeElement?.closest('.yl-prs__list')) row?.focus({ preventScroll: true })
    })
  }

  /** The page's previous or next pull request, in the list's order. */
  const step = (by: 1 | -1) => {
    const at = everything.findIndex((pr) => pr.url === picked)
    const next = everything[at + by]
    if (at >= 0 && next) open(next)
  }

  /** A new chat about it, in its checkout here if there is one. */
  const chatAbout = (pr: PullRequest, review: boolean) => {
    const text = review
      ? `Review the pull request ${pr.url} ("${pr.title}"). Read its diff with gh, look for bugs, risky changes and anything missing, and tell me what you'd change. Don't post anything on GitHub.`
      : `I want to work on the pull request ${pr.url} ("${pr.title}", ${pr.branch} into ${pr.base}). Read it with gh first.`
    const id = sendMessage(null, [{ text }], newSetup(loadRecent()[0]), pr.folder ?? '')
    onChat(id)
  }

  const checkout = async (pr: PullRequest) => {
    if (!pr.folder || busy) return
    setBusy(pr.url)
    const done = await checkoutPullRequest(pr.folder, pr.repo, pr.number)
    setBusy(null)
    if (done.ok) say(`${pr.branch} is checked out in ${folderName(pr.folder)}`)
    else say(done.error ?? 'It couldn’t be checked out.', true)
  }

  const state = answer?.state
  const problem =
    state === 'no-gh'
      ? {
          title: 'Connect GitHub',
          detail:
            'Pull requests come from GitHub through its command-line tool, gh. Install it, then check again:',
          code: navigator.userAgent.includes('Mac') ? 'brew install gh' : 'cli.github.com',
        }
      : state === 'signed-out'
        ? {
            title: 'Sign in to GitHub',
            detail: `${PRODUCT_NAME} reads your pull requests through gh, signed in as you. It never sees your token: gh keeps it.`,
          }
        : state === 'failed'
          ? {
              title: 'Pull requests couldn’t be read',
              detail: answer?.error || 'GitHub didn’t answer.',
            }
          : null

  // On a pull request's page: Escape goes back, J and K step (not while typing, nor with
  // a modifier: ⌘K is search).
  const onKey = (e: KeyboardEvent) => {
    if (!opened || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return
    if ((e.target as HTMLElement).closest('input, textarea, [contenteditable]')) return
    if (e.key === 'Escape') {
      e.preventDefault()
      back()
    } else if (e.key === 'j' || e.key === 'k') {
      e.preventDefault()
      step(e.key === 'j' ? 1 : -1)
    }
  }

  const arrows = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    move(e.key === 'ArrowDown' ? 1 : -1)
  }

  return (
    <div className="yl-prs" data-detail={opened || undefined} onKeyDown={onKey}>
      {problem ? (
        <div className="yl-prs__ask" key={state}>
          <div className="yl-prs__asksheet">
            <div className="yl-prs__askcard">
              <span className="yl-prs__askmark">
                <GitHubIcon size={22} />
              </span>
              <h2>{problem.title}</h2>
              <p>{problem.detail}</p>
              {'code' in problem && problem.code && <code>{problem.code}</code>}
            </div>
            <div className="yl-prs__asktray">
              {state === 'signed-out' ? (
                <GitHubSignIn look="button" />
              ) : (
                <button
                  className="yl-np__btn"
                  data-ink=""
                  disabled={loading}
                  onClick={() => void read()}
                >
                  {loading && <RunningIcon kind="chase" />}
                  {state === 'no-gh' ? 'Check again' : 'Try again'}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="yl-prs__side" inert={opened}>
            <div className="yl-prs__top">
              <header className="yl-prs__head">
                <h1 className="yl-prs__title">Pull requests</h1>
                {answer?.login && (
                  <button className="yl-prs__account yl-hov yl-tipped" onClick={onSettings}>
                    <GitHubIcon size={14} />
                    <span>{answer.login}</span>
                    <Tip label="GitHub settings" />
                  </button>
                )}
                <button
                  className="yl-tool yl-prs__refresh"
                  aria-label="Refresh"
                  data-spinning={loading || undefined}
                  disabled={loading}
                  onClick={() => void read()}
                >
                  <RefreshIcon />
                  <Tip label="Refresh" end />
                </button>
              </header>

              <label className="yl-prs__search">
                <SearchIcon />
                <input
                  ref={search}
                  value={query}
                  placeholder="Search by title, repository, branch or person"
                  aria-label="Search pull requests"
                  spellCheck={false}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setCursor(null)
                  }}
                  onKeyDown={(e) => {
                    arrows(e)
                    const on = reachable.find((pr) => pr.url === cursor) ?? reachable[0]
                    if (e.key === 'Enter' && on) {
                      e.preventDefault()
                      open(on)
                    } else if (e.key === 'Escape' && query) {
                      e.preventDefault()
                      setQuery('')
                    }
                  }}
                />
              </label>
            </div>

            <div
              className="yl-prs__list"
              ref={list}
              onKeyDown={arrows}
              onPointerMove={() => byKeys && setByKeys(false)}
            >
              <div className="yl-edge" aria-hidden />
              <div className="yl-prs__rows">
                {answer && prs.length > 0 && (
                  <h2 className="yl-chats__head yl-prs__organize">
                    <button
                      ref={organize}
                      className="yl-chats__organize"
                      aria-label={`Organize pull requests: ${label}`}
                      aria-haspopup="dialog"
                      aria-expanded={menu}
                      onClick={(e) => {
                        setMenuKeys(e.detail === 0)
                        setMenu(!menu)
                      }}
                    >
                      <SwapText text={label} />
                      <ChevronIcon size={12} className="yl-chats__chevron" />
                    </button>
                  </h2>
                )}
                {!answer &&
                  loading &&
                  [0, 1, 2, 3, 4, 5].map((at) => (
                    <div
                      key={at}
                      className="yl-pr__ghost"
                      style={{ animationDelay: `${at * 60}ms` }}
                    >
                      <span />
                      <span />
                    </div>
                  ))}
                {answer && everything.length === 0 && (
                  <div className="yl-prs__empty">
                    <PullRequestIcon />
                    <p>
                      {searching
                        ? 'Nothing matches your search.'
                        : 'Nothing of yours is open, and nothing waits for your review.'}
                    </p>
                  </div>
                )}
                {groups.map((group) => {
                  const shown = unfolded(group)
                  const rows = group.prs.map((pr) => (
                    <Row
                      key={pr.url}
                      pr={pr}
                      now={now}
                      on={byKeys && pr.url === cursor}
                      bare={view.organize === 'repo'}
                      onPick={() => open(pr)}
                    />
                  ))
                  if (!group.name)
                    return (
                      <section key={group.key} className="yl-prs__group">
                        {rows}
                      </section>
                    )
                  return (
                    <section key={group.key} className="yl-prs__group">
                      <button
                        className="yl-cgroup"
                        aria-expanded={shown}
                        disabled={searching}
                        onClick={() => fold(group.key)}
                      >
                        <span className="yl-cgroup__icon">
                          <ChevronIcon className="yl-cgroup__chevron" />
                        </span>
                        <span className="yl-cgroup__name">{group.name}</span>
                        <Count n={group.prs.length} />
                      </button>
                      <div className="yl-acc" data-open={shown || undefined} inert={!shown}>
                        <div className="yl-acc__inner">{rows}</div>
                      </div>
                    </section>
                  )
                })}
              </div>
            </div>
          </div>

          <div className="yl-prs__pane" ref={pane} inert={!opened}>
            {current && (
              <div className="yl-prs__paper" key={current.url}>
                <Detail
                  pr={current}
                  now={now}
                  busy={busy === current.url}
                  place={{
                    at: Math.max(0, everything.indexOf(current)),
                    of: Math.max(1, everything.length),
                  }}
                  onBack={back}
                  onStep={step}
                  onChat={(review) => chatAbout(current, review)}
                  onCheckout={() => void checkout(current)}
                  onSay={say}
                  onChanged={() => void read()}
                />
              </div>
            )}
          </div>

          <ChoiceMenu
            open={menu}
            fromKeys={menuKeys}
            anchor={organize}
            label="Organize pull requests"
            width={248}
            twoLine
            iconMid={HEAD_ICON}
            choices={ORGANIZE}
            value={view.organize}
            onPick={(id) => {
              setMenu(false)
              keep({ ...view, organize: id as Organize })
            }}
            onClose={(returnFocus) => {
              setMenu(false)
              if (returnFocus) organize.current?.focus()
            }}
          />
        </>
      )}

      {notice && (
        <div className="yl-prs__notice" key={notice.run} data-high={notice.high || undefined}>
          {notice.text}
        </div>
      )}
    </div>
  )
}
