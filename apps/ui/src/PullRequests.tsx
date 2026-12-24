import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { PullRequest, PullRequestCheck, PullRequestDetail } from '@yolren/contracts'
import { Markdown } from './chat/Markdown'
import { openLink, sendMessage } from './chat/store'
import { newSetup } from './chat/outgoing'
import {
  listPullRequests,
  pullRequestDetail,
  useGitHubAccount,
  useGitHubPrefs,
  type PullRequests as Answer,
} from './connect'
import { Avatar } from './Avatar'
import { ChoiceMenu, type Choice } from './ChoiceMenu'
import { useAskedPullRequest, type AskedPullRequest } from './features/commit/ask'
import { needsFix, tellNeeds, wantsReview } from './features/commit/needs'
import { useReadAgain } from './features/commit/status'
import { checkOutPr } from './features/git/prs'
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
  PrDraftIcon,
  PrOpenIcon,
  RefreshIcon,
  ReviewIcon,
  RunningIcon,
  SearchIcon,
  SkippedIcon,
} from './icons'
import { lastChatModel } from './models'
import { ChevronIcon, FolderIcon, PullRequestIcon } from './pages/NavIcons'
import { SwapText } from './pages/SwapText'
import { folderName } from './places'
import { PrActions } from './pr/Actions'
import { checksOf, unread } from './pr/checks'
import { PrDetailsSection } from './pr/Details'
import { forget, isOpen, joined, remember, withKnown } from './pr/known'
import { listAgainIn, retryIn } from './pr/pace'
import { PrReview } from './pr/Review'
import { useDetail } from './pr/useDetail'
import { Tip } from './Tip'
import { projectFolders, useWorkspace } from './workspace'
import { PRODUCT_NAME } from './product'
import './styles/chat.css'
import './styles/features/strip.css'
import { copyText } from './clipboard'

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
const HEAD_ICON = 10 + 8 - 4

function loadView(): View {
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as Partial<View>
    return {
      organize: ORGANIZE.some((one) => one.id === saved.organize) ? saved.organize! : 'status',
      folded: Array.isArray(saved.folded)
        ? saved.folded.filter((key): key is string => typeof key === 'string')
        : ['closed'],
    }
  } catch {
    return { organize: 'status', folded: ['closed'] }
  }
}

type Group = { key: string; name?: string; prs: PullRequest[] }

function grouped(prs: PullRequest[], organize: Organize): Group[] {
  const latest = [...prs].sort((a, b) => b.updated - a.updated)
  if (organize === 'all') return [{ key: 'all', prs: latest }]
  if (organize === 'repo') {
    const repos = [...new Set(latest.map((pr) => pr.repo))]
    return repos.map((repo) => {
      const own = latest.filter((pr) => pr.repo === repo)
      return {
        key: `repo:${repo}`,
        name: repo,
        prs: [...own.filter(isOpen), ...own.filter((pr) => !isOpen(pr))],
      }
    })
  }
  return [
    { key: 'review', name: 'Needs your review', prs: latest.filter(wantsReview) },
    {
      key: 'yours',
      name: 'Yours',
      prs: latest.filter((pr) => isOpen(pr) && !pr.reviewing && pr.mine),
    },
    {
      key: 'reviewed',
      name: 'Reviewed by you',
      prs: latest.filter((pr) => isOpen(pr) && !pr.reviewing && !pr.mine),
    },
    // You asked for changes: it is their turn.
    {
      key: 'author',
      name: 'Waiting for the author',
      prs: latest.filter((pr) => isOpen(pr) && pr.reviewing && !wantsReview(pr)),
    },
    { key: 'closed', name: 'Merged and closed', prs: latest.filter((pr) => !isOpen(pr)) },
  ].filter((group) => group.prs.length)
}

const STALE_MS = 60_000
const UNREAD = 'Pull requests couldn’t be read'
const FIRST_FILES = 8
const FIRST_CHECKS = 6
/** The last list GitHub gave, whose it is, and the folders it was matched with. */
let cache: { answer: Answer; at: number; account: number; folders: string } | null = null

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

function agoWords(at: number, now: number) {
  const short = ago(at, now)
  if (short === 'now') return 'just now'
  const unit = short.at(-1)
  const n = Number(short.slice(0, -1))
  if (!Number.isFinite(n)) return `on ${short}`
  const word = unit === 'm' ? 'minute' : unit === 'h' ? 'hour' : 'day'
  return `${n} ${word}${n === 1 ? '' : 's'} ago`
}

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

function StateIcon({ pr, size: sizeIn }: { pr: PullRequest; size?: number }) {
  const size = sizeIn ?? 16
  return pr.state === 'merged' ? (
    <MergedIcon size={size} />
  ) : pr.state === 'closed' ? (
    <PrClosedIcon size={size} />
  ) : pr.state === 'draft' ? (
    <PrDraftIcon size={size} />
  ) : (
    <PrOpenIcon size={size} />
  )
}

/** What its checks say, in a word beside their sign. */
function CheckWord({ checks }: { checks: PullRequest['checks'] }) {
  if (!checks) return null
  return (
    <span className="yl-pr__check" data-checks={checks}>
      {checks === 'failing' ? (
        <FailedIcon />
      ) : checks === 'pending' ? (
        <RunningIcon />
      ) : (
        <CheckDiscIcon />
      )}
      <span className="yl-sr">Checks </span>
      {checks === 'failing' ? 'Failed' : checks === 'pending' ? 'Running' : 'Passed'}
    </span>
  )
}

/** Where the review of an open one stands. */
function reviewWord(pr: PullRequest): string {
  if (pr.state === 'draft') return 'Draft'
  if (!isOpen(pr)) return STATE_NAME[pr.state]
  return pr.review === 'approved' ? 'Approved' : pr.review === 'changes' ? 'Changes asked' : ''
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

function Ghost({ lines }: { lines: number[] }) {
  return (
    <div className="yl-prd__ghost" aria-hidden>
      {lines.map((width, at) => (
        <span key={at} style={{ width: `${width}%`, animationDelay: `${at * 70}ms` }} />
      ))}
    </div>
  )
}

/** The review that is asked of you next, on a band of its own over the calm list, as a chat that
    waits has one on New chat: what it is in large letters, where it comes from, and Review. */
function Lead({
  pr,
  now,
  on,
  onPick,
}: {
  pr: PullRequest
  now: number
  on: boolean
  onPick: () => void
}) {
  return (
    <button className="yl-prlead" data-url={pr.url} data-on={on || undefined} onClick={onPick}>
      <span className="yl-prlead__words">
        <span className="yl-prlead__title">{pr.title}</span>
        <span className="yl-prlead__from">
          <span>
            {pr.repo.split('/')[1]} #{pr.number}
          </span>
          {!pr.mine && pr.author && <span>{pr.author}</span>}
          {pr.checks && <CheckWord checks={pr.checks} />}
          <span>
            +{pr.added} −{pr.removed}
          </span>
          <span>{ago(pr.updated, now)}</span>
        </span>
      </span>
      <span className="yl-prlead__act" aria-hidden>
        Review
      </span>
    </button>
  )
}

function Row({
  pr,
  now,
  on,
  bare,
  onPick,
  onFix,
}: {
  pr: PullRequest
  now: number
  on: boolean
  bare: boolean
  onPick: () => void
  onFix: () => void
}) {
  const open = isOpen(pr)
  const word = reviewWord(pr)
  const act = needsFix(pr)
    ? { label: 'Fix with agent', go: onFix }
    : wantsReview(pr)
      ? { label: 'Review', go: onPick }
      : null
  const row = (
    <button
      className="yl-pr yl-pr--two yl-hov"
      data-url={pr.url}
      data-on={on || undefined}
      data-shut={!open || undefined}
      onClick={onPick}
    >
      <span className="yl-pr__state" data-state={pr.state} title={STATE_NAME[pr.state]}>
        <StateIcon pr={pr} />
      </span>
      <span className="yl-pr__name">
        <span className="yl-pr__title">{pr.title}</span>
        <span className="yl-pr__from">
          <span className="yl-pr__repo">
            {!bare && `${pr.repo.split('/')[1]} `}#{pr.number}
          </span>
          {!pr.mine && pr.author && (
            <span className="yl-pr__who">
              <Avatar who={pr.author} src={pr.avatar} size={14} />
              {pr.author}
            </span>
          )}
          <span className="yl-pr__branch">{pr.branch}</span>
        </span>
      </span>
      {/* Two columns at the same place in every row: how it stands, and how much it is. */}
      <span className="yl-pr__stand">
        <CheckWord checks={open ? pr.checks : pr.checks === 'failing' ? 'failing' : ''} />
        {word && (
          <span className="yl-pr__word" data-high={word === 'Changes asked' || undefined}>
            {word}
          </span>
        )}
      </span>
      <span className="yl-pr__size">
        <span className="yl-th__counts">
          {pr.added > 0 && <span className="yl-plus">+{pr.added}</span>}
          {pr.removed > 0 && <span className="yl-minus">−{pr.removed}</span>}
        </span>
        <span className="yl-pr__time">{ago(pr.updated, now)}</span>
      </span>
    </button>
  )
  // What it needs of you comes up in place of its size while the row is pointed at or has the focus.
  return (
    <div className="yl-prow" data-acts={act ? '' : undefined}>
      {row}
      {act && (
        <button className="yl-prow__act" onClick={act.go}>
          {act.label}
        </button>
      )}
    </div>
  )
}

function checkIcon(state: PullRequestCheck['state']) {
  return state === 'passing' ? (
    <CheckDiscIcon />
  ) : state === 'failing' ? (
    <FailedIcon />
  ) : state === 'pending' ? (
    <RunningIcon />
  ) : (
    <SkippedIcon />
  )
}

function StatusRow({
  mark,
  high,
  title,
  detail,
  children,
  start: startIn,
}: {
  mark: ReactNode
  high?: boolean
  title: string
  detail?: string
  children?: ReactNode
  start?: boolean
}) {
  const start = startIn ?? false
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

function Checks({
  checks,
  more,
  url,
}: {
  checks: PullRequestCheck[]
  /** How many more GitHub has. */
  more: number
  url: string
}) {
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
      {(checks.length === 0 || (more > 0 && (all || checks.length <= FIRST_CHECKS))) && (
        <button className="yl-prd__more yl-hov" onClick={() => openLink(`${url}/checks`)}>
          {checks.length === 0 ? 'See them on GitHub' : `${more} more on GitHub`}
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

/** The head of a pull request's page: back to the list, its place there, and GitHub's page. */
function PageNav({
  url,
  place,
  onBack,
  onStep,
}: {
  url: string
  /** Where it is in the list; null when the list doesn't have it. */
  place: { at: number; of: number } | null
  onBack: () => void
  onStep: (by: 1 | -1) => void
}) {
  return (
    <div className="yl-prd__nav">
      <button className="yl-prd__back yl-hov yl-tipped" onClick={onBack}>
        <ArrowIcon />
        Pull requests
        <Tip label="Back" keys="esc" />
      </button>
      <span className="yl-prd__place">{place && `${place.at + 1} of ${place.of}`}</span>
      <button
        className="yl-tool yl-prd__step"
        aria-label="Previous pull request"
        disabled={!place || place.at <= 0}
        onClick={() => onStep(-1)}
      >
        <ChevronIcon className="yl-prd__up" />
        <Tip label="Previous" keys="K" />
      </button>
      <button
        className="yl-tool yl-prd__step"
        aria-label="Next pull request"
        disabled={!place || place.at >= place.of - 1}
        onClick={() => onStep(1)}
      >
        <ChevronIcon />
        <Tip label="Next" keys="J" />
      </button>
      <button
        className="yl-tool yl-prd__step"
        aria-label="Open on GitHub"
        onClick={() => openLink(url)}
      >
        <ExternalIcon />
        <Tip label="Open on GitHub" end />
      </button>
    </div>
  )
}

/** Why there is nothing more to show, and the way to it on GitHub. */
function Unread({ error, url }: { error: string; url: string }) {
  return (
    <p className="yl-prd__error">
      {error}{' '}
      <button className="yl-prd__link" onClick={() => openLink(url)}>
        Open on GitHub
      </button>
    </p>
  )
}

function Reading() {
  return (
    <div className="yl-prd__loading">
      <Ghost lines={[46, 38, 52]} />
      <Ghost lines={[92, 84, 88, 60]} />
    </div>
  )
}

/** The page of one asked for from Changes, until GitHub has answered: what the one asking
    knows of it, and nothing made up. It needn't be in the list, which holds only yours and
    those that concern you, and is behind on one just opened. */
function Opening({
  asked,
  active,
  onBack,
  onRow,
}: {
  asked: AskedPullRequest
  /** The page is up: tried again by itself. */
  active: boolean
  onBack: () => void
  onRow: (row: PullRequest) => void
}) {
  const [failed, setFailed] = useState<{ error: string; times: number } | null>(null)
  const [asks, setAsks] = useState(0)
  const tell = useRef(onRow)
  useEffect(() => {
    tell.current = onRow
  })
  useEffect(() => {
    let live = true
    void pullRequestDetail(asked).then(({ row, error }) => {
      if (!live) return
      if (row) return tell.current(row)
      setFailed((was) => ({
        error: error ?? 'GitHub didn’t answer.',
        times: (was?.times ?? 0) + 1,
      }))
    })
    return () => {
      live = false
    }
  }, [asked, asks])
  useReadAgain(active && failed ? retryIn(failed.times) : null, failed?.times ?? 0, () =>
    setAsks((n) => n + 1),
  )
  return (
    <article className="yl-prd">
      <PageNav url={asked.url} place={null} onBack={onBack} onStep={() => {}} />
      <div className="yl-prd__sheet">
        <div className="yl-prd__card">
          <div className="yl-prd__kicker">
            <span className="yl-prd__repo">
              {asked.repo}
              <span>#{asked.number}</span>
            </span>
          </div>
          <h2 className="yl-prd__title">{asked.title}</h2>
        </div>
      </div>
      {failed ? <Unread error={failed.error} url={asked.url} /> : <Reading />}
    </article>
  )
}

function Detail({
  pr,
  active,
  now,
  busy,
  place,
  onBack,
  onStep,
  onChat,
  onCheckout,
  onSay,
  onRow,
  onChanged,
}: {
  pr: PullRequest
  /** The page is up: read again by itself. */
  active: boolean
  now: number
  busy: boolean
  place: { at: number; of: number } | null
  onBack: () => void
  onStep: (by: 1 | -1) => void
  onChat: (review: boolean) => void
  onCheckout: () => void
  onSay: (text: string) => void
  /** The pull request as GitHub has it now. */
  onRow: (row: PullRequest) => void
  /** Changed on GitHub from here (TasteCode's merge and review): read the list again. */
  onChanged: () => void
}) {
  const { detail, error, reads, again } = useDetail(pr, active, onRow)
  const acted = () => {
    again()
    onChanged()
  }

  const open = isOpen(pr)

  const checksRow = () => {
    const checks = detail && checksOf(detail)
    if (!checks) return null
    const failing = checks.state === 'failing'
    const mark = failing ? (
      <FailedIcon size={14} />
    ) : checks.state === 'pending' ? (
      <RunningIcon />
    ) : (
      <CheckDiscIcon size={14} />
    )
    return (
      <StatusRow
        mark={mark}
        high={failing}
        title={checks.title}
        detail={checks.about}
        start={failing}
      >
        <Checks checks={detail.checks} more={unread(detail)} url={pr.url} />
      </StatusRow>
    )
  }

  const reviewsRow = () => {
    if (!detail || !open) return null
    const changes = detail.reviews.filter((one) => one.state === 'changes')
    const approved = detail.reviews.filter((one) => one.state === 'approved')
    const asked = detail.reviews.filter((one) => one.state === 'requested')
    const commented = detail.reviews.filter((one) => one.state === 'commented')
    const dismissed = detail.reviews.filter((one) => one.state === 'dismissed')
    const names = (list: typeof detail.reviews) =>
      list.map((one) => (one.who === 'you' ? 'you' : one.who)).join(', ')
    const [mark, high, title, line] =
      changes.length > 0 || pr.review === 'changes'
        ? [
            <FailedIcon key="m" size={14} />,
            true,
            'Changes asked',
            changes.length > 0 ? `By ${names(changes)}` : 'Changes requested before merging',
          ]
        : approved.length > 0 || pr.review === 'approved'
          ? [
              <CheckDiscIcon key="m" size={14} />,
              false,
              'Approved',
              approved.length > 0 ? `By ${names(approved)}` : 'Approved to merge',
            ]
          : pr.review === 'required' || asked.length > 0
            ? [
                <ReviewIcon key="m" size={14} />,
                false,
                'Waiting for a review',
                asked.length ? `${names(asked)} asked` : 'A review is required to merge',
              ]
            : commented.length > 0
              ? [<ReviewIcon key="m" size={14} />, false, 'Commented', `By ${names(commented)}`]
              : dismissed.length > 0
                ? [
                    <ReviewIcon key="m" size={14} />,
                    false,
                    'Review dismissed',
                    `By ${names(dismissed)}`,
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
        mark={<RunningIcon />}
        title="Checking for conflicts"
        detail="GitHub is working it out"
      />
    )
  }

  return (
    <article className="yl-prd">
      <PageNav url={pr.url} place={place} onBack={onBack} onStep={onStep} />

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
            {/* The same words in every state: the chip above says merged or closed, and who did it
                isn't known here. */}
            <span className="yl-prd__quiet">into</span>
            <span className="yl-prd__branch" title={pr.base}>
              <span className="yl-prd__name">{pr.base}</span>
            </span>
            <span className="yl-prd__quiet">from</span>
            <button
              className="yl-prd__branch yl-tipped"
              onClick={() => {
                void copyText(pr.branch).then(
                  () => onSay(`Copied ${pr.branch}`),
                  () => {},
                )
              }}
            >
              <BranchIcon size={12} />
              <span className="yl-prd__name">{pr.branch}</span>
              {/* All of the name: the chip shows only its start when it is long. */}
              <Tip label={`Copy ${pr.branch}`} wide={pr.branch.length > 30} />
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
              {busy ? <RunningIcon /> : <BranchIcon size={14} />}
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
        <Unread error={error} url={pr.url} />
      ) : !detail ? (
        <Reading />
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

          <PrActions
            key={`merge:${pr.url}`}
            pr={pr}
            reads={reads}
            onSay={onSay}
            onChanged={acted}
            onRefused={again}
          />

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

          <PrDetailsSection
            key={`details:${pr.url}`}
            pr={pr}
            reads={reads}
            onSay={onSay}
            onChanged={acted}
          />

          <PrReview
            key={`review:${pr.url}`}
            pr={pr}
            reads={reads}
            onSay={onSay}
            onChanged={acted}
            onRefused={again}
          />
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

export function PullRequests({
  active,
  onChat,
  onSettings,
}: {
  /** This page is in front. Behind another it stays mounted, and asks GitHub nothing. */
  active: boolean
  onChat: (chat: string) => void
  onSettings: () => void
}) {
  const workspace = useWorkspace()
  const prefs = useGitHubPrefs()
  const account = useGitHubAccount()
  /** The last list GitHub gave this account. */
  const [answer, setAnswer] = useState<Answer | null>(() =>
    cache?.account === account ? cache.answer : null,
  )
  /** Why the last read gave none. */
  const [trouble, setTrouble] = useState<Answer | null>(null)
  const [loading, setLoading] = useState(answer === null)
  /** How many reads have been answered: the wait for the next counts from the last. */
  const [reads, setReads] = useState(0)
  const [view, setView] = useState(loadView)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState<string | null>(null)
  const [byKeys, setByKeys] = useState(false)
  /** The page in the pane: a pull request as last read, whether or not the list still has it,
      or one asked for that is being read. It stays there after Back, while it slides away. */
  const [page, setPage] = useState<PullRequest | AskedPullRequest | null>(null)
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
  const current = page && 'state' in page ? page : null
  const asked = page && !('state' in page) ? page : null

  const folders = projectFolders(workspace)
  const where = folders.join('\n')

  const say = (text: string, high?: boolean) =>
    setNotice({ text, ...(high ? { high } : {}), run: Date.now() })

  const last = useRef(0)
  /** `pressed`: the person asked for it, and hears each time that it didn't work. */
  const read = async (pressed = false) => {
    const run = ++last.current
    setLoading(true)
    const next = await listPullRequests(folders)
    // Another read was asked for since: that one counts.
    if (run !== last.current) return
    setLoading(false)
    setNow(Date.now())
    setReads((n) => n + 1)
    if (next.state === 'ok') {
      const list = { ...next, prs: withKnown(next.prs) }
      cache = { answer: list, at: Date.now(), account, folders: where }
      setAnswer(list)
      setTrouble(null)
      setPage((was) => (was && 'state' in was && list.prs.find((pr) => pr.url === was.url)) || was)
      return
    }
    // What was read before stays: an answer missed is no reason to take away the page someone
    // is writing on. It is still old, so the next look at the window asks again.
    setTrouble(next)
    if (answer && (pressed || !trouble))
      say(`${UNREAD}: ${next.error || 'GitHub didn’t answer.'}`, true)
  }
  const readOld = () => {
    if (cache?.account !== account || cache.folders !== where || Date.now() - cache.at > STALE_MS)
      void read()
  }

  const onFocus = useRef(() => {})
  useEffect(() => {
    onFocus.current = active ? readOld : () => {}
  })
  useEffect(() => {
    const focus = () => onFocus.current()
    window.addEventListener('focus', focus)
    const clock = setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      window.removeEventListener('focus', focus)
      clearInterval(clock)
    }
  }, [])

  // As the page comes to the front, and when another account or project does.
  useEffect(() => {
    if (cache?.account !== account) {
      forget()
      setAnswer(null)
    }
    if (active) readOld()
  }, [account, where, active])

  // Again by itself while the list is what shows.
  useReadAgain(
    !active || opened || loading ? null : listAgainIn(answer?.prs ?? [], trouble !== null),
    reads,
    () => void read(),
  )

  /** A pull request as its page read it: later than the list, which takes it too. */
  const learn = (row: PullRequest) => {
    const known =
      answer?.prs.find((pr) => pr.url === row.url) ??
      (current?.url === row.url ? current : undefined)
    const newest = known ? joined(known, row) : row
    remember(newest)
    setPage(newest)
    const put = (list: Answer): Answer => ({
      ...list,
      prs: withKnown(list.prs.map((pr) => (pr.url === newest.url ? newest : pr))),
    })
    if (cache?.account === account) cache = { ...cache, answer: put(cache.answer) }
    setAnswer((was) => was && put(was))
  }

  useEffect(() => {
    if (!notice) return
    // Why something didn't work takes longer to read than that it did.
    const timer = setTimeout(() => setNotice(null), notice.high ? 9000 : 3600)
    return () => clearTimeout(timer)
  }, [notice])

  const keep = (next: View) => {
    setView(next)
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(next))
    } catch {}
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
  // The sidebar says how many of these need you.
  useEffect(() => {
    if (answer?.state === 'ok') tellNeeds(prs)
  }, [answer, prs])
  const groups = grouped(prs.filter(found), view.organize)
  const unfolded = (group: Group) => searching || !group.name || !view.folded.includes(group.key)
  const reachable = groups.flatMap((group) => (unfolded(group) ? group.prs : []))
  const everything = groups.flatMap((group) => group.prs)
  const at = everything.findIndex((pr) => pr.url === page?.url)
  const place = at < 0 ? null : { at, of: everything.length }
  const label = ORGANIZE.find((one) => one.id === view.organize)!.label

  const open = (next: PullRequest | AskedPullRequest) => {
    setPage(next)
    setCursor(next.url)
    setOpened(true)
    pane.current?.scrollTo({ top: 0 })
  }

  // The keys work on the page from the moment it is up. The list it was opened from can't
  // keep the focus (it is inert), and one page after another takes the last one's away.
  useEffect(() => {
    const into = pane.current
    if (opened && into && !into.contains(document.activeElement))
      into.focus({ preventScroll: true })
  }, [opened, page?.url])

  // One opened from Changes (features/commit/ask.ts).
  useAskedPullRequest((one) =>
    open(
      answer?.prs.find(
        (pr) => pr.number === one.number && pr.repo.toLowerCase() === one.repo.toLowerCase(),
      ) ?? one,
    ),
  )

  /** The folder a repository is opened in here, as far as anything says so. */
  const folderOf = (repo: string, from?: string) =>
    answer?.prs.find((pr) => pr.repo === repo && pr.folder)?.folder ??
    folders.find((folder) => folder === from)

  /** Back to the list, the row it came from under the keys again. */
  const back = () => {
    setOpened(false)
    readOld()
    requestAnimationFrame(() => {
      const row = page
        ? list.current?.querySelector<HTMLElement>(`[data-url="${CSS.escape(page.url)}"]`)
        : null
      ;(row ?? search.current)?.focus({ preventScroll: true })
    })
  }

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

  const step = (by: 1 | -1) => {
    const next = place && everything[place.at + by]
    if (next) open(next)
  }

  const chatAbout = (pr: PullRequest, about: 'work' | 'review' | 'fix') => {
    const text =
      about === 'fix'
        ? `The checks of my pull request ${pr.url} ("${pr.title}", ${pr.branch} into ${pr.base}) fail. Read what failed with gh, find the cause and fix it on its branch. Tell me what it was before you push.`
        : about === 'review'
          ? `Review the pull request ${pr.url} ("${pr.title}"). Read its diff with gh, look for bugs, risky changes and anything missing, and tell me what you'd change. Don't post anything on GitHub.`
          : `I want to work on the pull request ${pr.url} ("${pr.title}", ${pr.branch} into ${pr.base}). Read it with gh first.`
    const id = sendMessage(
      null,
      [{ text, passedOn: true }],
      newSetup(lastChatModel()),
      pr.folder ?? '',
    )
    onChat(id)
  }

  const checkout = async (pr: PullRequest) => {
    if (!pr.folder || busy) return
    setBusy(pr.url)
    const done = await checkOutPr(pr.folder, pr.repo, pr.number)
    setBusy(null)
    if (done.ok) say(`${done.branch ?? pr.branch} is checked out in ${folderName(pr.folder)}`)
    else say(done.error ?? 'It couldn’t be checked out.', true)
  }

  // Said in the list's place where there is no list, or none can come before something is done;
  // never in place of a page that is up.
  const state = opened || (answer && trouble?.state === 'failed') ? undefined : trouble?.state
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
              title: UNREAD,
              detail: trouble?.error || 'GitHub didn’t answer.',
            }
          : null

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
              <div className="yl-prs__askact">
                {state === 'signed-out' ? (
                  <GitHubSignIn look="button" />
                ) : (
                  <button
                    className="yl-np__btn"
                    data-ink=""
                    disabled={loading}
                    onClick={() => void read(true)}
                  >
                    {loading && <RunningIcon />}
                    {state === 'no-gh' ? 'Check again' : 'Try again'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="yl-prs__side" inert={opened}>
            <div className="yl-prs__top" data-band="page">
              <header className="yl-prs__head">
                <h1 className="yl-prs__title">Pull requests</h1>
                {answer && prs.length > 0 && (
                  <button
                    ref={organize}
                    className="yl-chats__organize yl-prs__organize"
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
                )}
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
                  onClick={() => void read(true)}
                >
                  <RefreshIcon />
                  <Tip label="Refresh" end />
                </button>
                <span className="yl-strip" aria-hidden />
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
                    if (e.nativeEvent.isComposing) return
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
                      onFix={() => chatAbout(pr, 'fix')}
                    />
                  ))
                  // The first review asked of you leads the page, unless something is looked for.
                  const first = group.key === 'review' && !searching ? group.prs[0] : undefined
                  if (first)
                    rows[0] = (
                      <Lead
                        key={first.url}
                        pr={first}
                        now={now}
                        on={byKeys && first.url === cursor}
                        onPick={() => open(first)}
                      />
                    )
                  if (!group.name)
                    return (
                      <section key={group.key} className="yl-prs__group">
                        {rows}
                      </section>
                    )
                  return (
                    <section key={group.key} className="yl-prs__group" data-group={group.key}>
                      <button
                        className="yl-cgroup"
                        aria-expanded={shown}
                        disabled={searching}
                        onClick={() => fold(group.key)}
                      >
                        <span className="yl-cgroup__name">{group.name}</span>
                        <Count n={group.prs.length} />
                        <span className="yl-cgroup__icon">
                          <ChevronIcon className="yl-cgroup__chevron" />
                        </span>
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

          <div className="yl-prs__pane" ref={pane} tabIndex={-1} inert={!opened}>
            {asked && (
              <div className="yl-prs__paper" key={`asked:${asked.url}`}>
                <Opening
                  asked={asked}
                  active={active && opened}
                  onBack={back}
                  onRow={(row) => {
                    const folder = folderOf(row.repo, asked.folder)
                    learn(folder ? { ...row, folder } : row)
                  }}
                />
              </div>
            )}
            {current && (
              <div className="yl-prs__paper" key={current.url}>
                <Detail
                  pr={current}
                  active={active && opened}
                  now={now}
                  busy={busy === current.url}
                  place={place}
                  onBack={back}
                  onStep={step}
                  onChat={(review) => chatAbout(current, review ? 'review' : 'work')}
                  onCheckout={() => void checkout(current)}
                  onSay={say}
                  onRow={learn}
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
