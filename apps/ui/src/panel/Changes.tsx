import type { Change } from '@yolren/contracts'
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { play, snapshot, type Snapshot } from '../flip'
import { readChanges, readPatch, startRepository, type Changes, type Patch } from '../host'
import { CollapseIcon, RefreshIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import { useFileMenu } from '../features/links/FileMenu'
import type { OpenFile } from '../features/links/open'
import type { PaneProps } from '../RightPanel'
import { LeftComments, ReviewBar, useLineComments } from '../features/review/Review'
import {
  FileActions,
  HunkActions,
  HunkNotes,
  useHunkReview,
  type FileReview,
} from '../features/review/hunks'
import { useCurrentChat, useSummary } from '../chat/store'
import { CommitBox } from './Commit'
import { Empty, NoFolder, PaneHead, Tool, ToolFold, useFolder } from './parts'

const POLL_MS = 4000
/** The longest pause between two looks at a folder that git needs long for. */
const SLOW_POLL_MS = 60_000
const UNREAD = "Git couldn't read the changes"
const FOLD_MS = 240
const FIRST_ROWS = 400
const FIRST_LINES = 1200
const MAC = navigator.userAgent.includes('Mac')

export const LETTER: Record<Change['status'], string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
}

export const WORD: Record<Change['status'], string> = {
  modified: 'Modified',
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  untracked: 'New, untracked',
}

function split(path: string) {
  const at = path.lastIndexOf('/')
  return { dir: at < 0 ? '' : path.slice(0, at), name: path.slice(at + 1) }
}

/**
 * A file's diff is kept by what it is, never by its +/- counts: an edit made outside the app that
 * keeps the counts (a typo fixed in a line the agent wrote is still +1 −1), or a file coming back
 * to counts it had before, would show a diff that is no longer on disk. Open files' diffs are read
 * again with every look at the folder instead (see `round`).
 */
const keyOf = (change: Change) => `${change.file}:${change.status}:${change.from ?? ''}`

export function ChangesPane({ active }: PaneProps) {
  const folder = useFolder()
  const [data, setData] = useState<Changes | null>(null)
  /** `data` was read since the tool came up. */
  const [upToDate, setUpToDate] = useState(false)
  const [openFiles, setOpenFiles] = useState<string[]>([])
  const [patches, setPatches] = useState<Record<string, Patch>>({})
  const [more, setMore] = useState(false)
  const [spins, setSpins] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const flipFrom = useRef<Snapshot | null>(null)
  const last = useRef('')
  /** Why git gave no answer at the last look; what it said before stays drawn. */
  const [unread, setUnread] = useState<string | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const starting = useRef(false)
  const shownPath = useRef(folder.path)
  const current = useCurrentChat()
  const summary = useSummary(folder.chat ? current : null)
  const hunks = useHunkReview(
    folder.chat ? current : null,
    data,
    openFiles.length > 0,
    summary?.state === 'running' || summary?.state === 'waiting',
    () => setSpins((n) => n + 1),
  )
  const settle = hunks.settle
  const forgetFresh = hunks.forget
  // Each look at the folder (poll, focus, refresh, an action) is one round; an open file's diff
  // is read again once per round, because the list's counts can't tell that its lines changed.
  const [round, setRound] = useState(0)
  const rounds = useRef(0)
  /** The last round in which the list itself changed (the chat's hunks were read with it). */
  const listRound = useRef(0)
  /** The round each open file's diff was last asked for, by keyOf. */
  const asked = useRef(new Map<string, number>())
  const opened = useRef(openFiles)
  opened.current = openFiles
  const shownPatches = useRef(patches)
  shownPatches.current = patches

  useEffect(() => {
    setData(null)
    setUnread(null)
    setOpenFiles([])
    setPatches({})
    asked.current.clear()
    forgetFresh()
    setStartError(null)
    last.current = ''
    shownPath.current = folder.path
  }, [folder.path, forgetFresh])

  useEffect(() => {
    const path = folder.path
    if (!active || !path) return
    let alive = true
    let timer = 0
    let reading = false
    let again = false
    // One look at a time, and longer pauses the longer git takes: looks that overlap would
    // make git slower still in the very folders where it is slow.
    const look = async () => {
      window.clearTimeout(timer)
      if (reading) {
        again = true
        return
      }
      reading = true
      const from = performance.now()
      await load()
      reading = false
      if (!alive) return
      const pause = Math.max(POLL_MS, Math.min(SLOW_POLL_MS, 4 * (performance.now() - from)))
      timer = window.setTimeout(() => void look(), again ? 0 : pause)
      again = false
    }
    const load = async () => {
      const next = await readChanges(path)
      if (!alive) return
      if (next.git === 'failed') {
        setUnread(next.error ?? 'It took too long. Trying again.')
        return
      }
      setUnread(null)
      setUpToDate(true)
      const sign = JSON.stringify(next)
      if (sign !== last.current || opened.current.length > 0) setRound(++rounds.current)
      if (sign === last.current) return
      listRound.current = rounds.current
      last.current = sign
      if (list.current) flipFrom.current = snapshot(list.current)
      setData(next)
    }
    void look()
    window.addEventListener('focus', look)
    return () => {
      alive = false
      setUpToDate(false)
      window.clearTimeout(timer)
      window.removeEventListener('focus', look)
    }
  }, [active, folder.path, spins])

  useLayoutEffect(() => {
    if (flipFrom.current && list.current) play(list.current, flipFrom.current)
    flipFrom.current = null
  })

  useEffect(() => {
    if (!data) return
    const root = data.root
    for (const change of data.files) {
      const key = keyOf(change)
      if (!openFiles.includes(change.file) || asked.current.get(key) === round) continue
      asked.current.set(key, round)
      // A diff read before stays drawn while it's read again; a new one shows the wait.
      setPatches((all) => (key in all ? all : { ...all, [key]: { patch: '' } }))
      const place = shownPath.current
      const askedAt = performance.now()
      void readPatch(root, change).then(
        (patch) => {
          if (shownPath.current !== place) return
          settle(change.file, askedAt)
          const before = shownPatches.current[key]
          if (
            before?.patch === patch.patch &&
            before.truncated === patch.truncated &&
            before.nothing === patch.nothing
          )
            return
          setPatches((all) => ({ ...all, [key]: patch }))
          // Its lines changed while the list stayed the same: the chat's hunks are read again too.
          if (before?.patch && listRound.current !== round)
            setData((now) => (now && now.root === root ? { ...now } : now))
        },
        () => {
          // Not read: neither lines an action sent nor an older read stand unchecked; the row
          // waits for the next look at the folder.
          if (shownPath.current !== place) return
          settle(change.file, askedAt)
          setPatches((all) => ({ ...all, [key]: { patch: '' } }))
        },
      )
    }
  }, [data, openFiles, round, settle])

  // An action's answer carries the lines of the file it changed, read from disk after the
  // write: they show at once, until this panel's own read of that file arrives.
  const freshPatch = (file: string): Patch | undefined => {
    const patch = hunks.fresh(file)
    return patch === undefined ? undefined : { patch }
  }

  const toggle = (file: string) =>
    setOpenFiles((all) => (all.includes(file) ? all.filter((one) => one !== file) : [...all, file]))

  const files = data?.files ?? []
  const added = files.reduce((sum, one) => sum + one.added, 0)
  const removed = files.reduce((sum, one) => sum + one.removed, 0)
  const shown = more ? files : files.slice(0, FIRST_ROWS)
  const listed = files.map((one) => one.file)

  return (
    <>
      <PaneHead
        title="Changes"
        detail={
          files.length > 0 &&
          (unread ? (
            UNREAD
          ) : (
            <>
              {files.length} {files.length === 1 ? 'file' : 'files'}
              <span className="yl-plus">+{added.toLocaleString()}</span>
              <span className="yl-minus">−{removed.toLocaleString()}</span>
            </>
          ))
        }
      >
        <ToolFold shown={openFiles.length > 0}>
          <Tool label="Collapse all" onClick={() => setOpenFiles([])}>
            <CollapseIcon />
          </Tool>
        </ToolFold>
        <Tool label="Refresh" disabled={!folder.path} onClick={() => setSpins((n) => n + 1)}>
          <span className="yl-spin" key={spins} data-run={spins > 0 || undefined}>
            <RefreshIcon />
          </span>
        </Tool>
      </PaneHead>
      <div className="yl-pane__body">
        <HunkNotes
          notes={hunks.notes}
          busy={hunks.busy}
          running={hunks.running}
          onPutBack={hunks.putBack}
          onDismiss={hunks.dismiss}
        />
        {!folder.path ? (
          <NoFolder what="changes" />
        ) : folder.gone ? (
          <Empty
            title="This folder is gone"
            detail={`${folder.display} was moved or deleted. Put it back, or start a new chat in another project.`}
          />
        ) : unread && files.length === 0 ? (
          <Empty title={UNREAD} detail={unread} />
        ) : !data ? (
          <Skeleton />
        ) : data.git === 'missing' ? (
          <Empty
            title="Git isn't installed."
            detail={
              <>
                Install it in a terminal, then check again:{' '}
                <code>{MAC ? 'xcode-select --install' : 'winget install Git.Git'}</code>
              </>
            }
          />
        ) : !data.repo ? (
          <Empty
            title="Not a git repository"
            detail={startError ?? `${folder.display} has no git history to compare with.`}
            action={{
              label: 'Start a repository here',
              onClick: () => {
                const path = folder.path
                if (!path || starting.current) return
                starting.current = true
                void startRepository(path).then((done) => {
                  starting.current = false
                  if (shownPath.current !== path) return
                  setStartError(done.ok ? null : (done.error ?? 'git couldn’t start one here.'))
                  if (done.ok) setSpins((n) => n + 1)
                })
              },
            }}
          />
        ) : files.length === 0 ? (
          <LeftComments
            files={listed}
            empty={
              <Empty
                title="No changes"
                detail={`Everything is committed${data.branch ? ` on ${data.branch}` : ''}.`}
              />
            }
          />
        ) : (
          <div className="yl-chgs" ref={list}>
            {shown.map((change) => (
              <ChangeRow
                key={change.file}
                change={change}
                open={openFiles.includes(change.file)}
                patch={freshPatch(change.file) ?? patches[keyOf(change)]}
                review={hunks.review(change.file)}
                named={
                  change.status === 'deleted' || !data.root
                    ? null
                    : { root: data.root, path: change.file }
                }
                onToggle={() => toggle(change.file)}
              />
            ))}
            {!more && files.length > FIRST_ROWS && (
              <button className="yl-more" onClick={() => setMore(true)}>
                Show {files.length - FIRST_ROWS} more
              </button>
            )}
            <LeftComments files={listed} />
          </div>
        )}
      </div>
      <ReviewBar
        root={data?.repo ? data.root : null}
        folder={folder.path}
        onShow={(shown) =>
          setOpenFiles((all) => [...all, ...shown.filter((one) => !all.includes(one))])
        }
      />
      {folder.path && data?.repo && (
        <CommitBox
          key={folder.path}
          path={folder.path}
          changes={data}
          active={active}
          upToDate={upToDate}
          onChanged={() => setSpins((n) => n + 1)}
        />
      )}
    </>
  )
}

function Bar({ added, removed }: { added: number; removed: number }) {
  const total = added + removed
  const plus = total ? Math.round((added / total) * 5) : 0
  const minus = total ? Math.min(5 - plus, Math.round((removed / total) * 5)) : 0
  return (
    <span className="yl-bar" aria-hidden>
      {Array.from({ length: 5 }, (_, i) => (
        <i key={i} data-kind={i < plus ? 'add' : i < plus + minus ? 'del' : undefined} />
      ))}
    </span>
  )
}

function ChangeRow({
  change,
  open,
  patch,
  review,
  named,
  onToggle,
}: {
  change: Change
  open: boolean
  patch: Patch | undefined
  review: FileReview | undefined
  /** The file in the repository, for the four ways to open it (features/links); null when gone. */
  named: OpenFile | null
  onToggle: () => void
}) {
  const { menuOn, keyedClick, menu } = useFileMenu(undefined, false)
  const { dir, name } = split(change.file)
  const [drawn, setDrawn] = useState(open)
  if (open && !drawn) setDrawn(true)
  useEffect(() => {
    if (open || !drawn) return
    const timer = window.setTimeout(() => setDrawn(false), FOLD_MS)
    return () => clearTimeout(timer)
  }, [open, drawn])
  return (
    <div className="yl-chg" data-flip={change.file}>
      <button
        className="yl-row yl-chg__row"
        aria-expanded={open}
        title={change.from ? `${change.from} → ${change.file}` : change.file}
        onClick={(e) => {
          if (named && keyedClick(named, e)) return
          onToggle()
        }}
        {...(named ? menuOn(named) : {})}
      >
        <span className="yl-row__icon">
          <ChevronIcon size={14} className="yl-row__chevron" />
        </span>
        <span className="yl-chg__name" data-status={change.status}>
          {name}
        </span>
        <span className="yl-chg__dir">{dir}</span>
        <span className="yl-chg__end">
          {change.binary ? (
            <span className="yl-chg__binary">Binary</span>
          ) : (
            <>
              {change.added > 0 && <span className="yl-plus">+{change.added}</span>}
              {change.removed > 0 && <span className="yl-minus">−{change.removed}</span>}
              <Bar added={change.added} removed={change.removed} />
            </>
          )}
          <span className="yl-chg__letter" title={WORD[change.status]}>
            {LETTER[change.status]}
          </span>
        </span>
      </button>
      {menu}
      <div className="yl-acc" data-open={open || undefined}>
        <div className="yl-acc__inner">
          {drawn && <Diff change={change} patch={patch} review={review} />}
        </div>
      </div>
    </div>
  )
}

/** `raw`: a hunk's own header line, by which its actions find the server's hunk. */
type Line = {
  kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note'
  text: string
  n?: number
  raw?: string
}

function parse(patch: string): Line[] {
  const lines: Line[] = []
  let old = 0
  let now = 0
  // A patch ends with a newline; the nothing after it is not a line of the file.
  for (const line of patch.replace(/\n$/, '').split('\n')) {
    if (line.startsWith('@@')) {
      const match = /@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/.exec(line)
      old = Number(match?.[1] ?? 1)
      now = Number(match?.[3] ?? 1)
      const span = Number(match?.[4] ?? 1)
      const where = match?.[5]?.trim()
      lines.push({
        kind: 'hunk',
        text: where || (span > 1 ? `Lines ${now}–${now + span - 1}` : `Line ${now}`),
        raw: line,
      })
    } else if (line.startsWith('+')) lines.push({ kind: 'add', text: line.slice(1), n: now++ })
    else if (line.startsWith('-')) lines.push({ kind: 'del', text: line.slice(1), n: old++ })
    else if (line.startsWith('\\')) lines.push({ kind: 'note', text: line.slice(2) })
    else if (line.length || lines.length) {
      lines.push({ kind: 'ctx', text: line.slice(1), n: now++ })
      old++
    }
  }
  return lines
}

const NO_LINES: Record<NonNullable<Patch['nothing']>, string> = {
  renamed: 'Renamed, no lines changed.',
  empty: 'An empty file: no lines to show.',
  mode: 'Only its permissions changed.',
  same: 'No lines changed.',
  unread: "Couldn't read this file's changes.",
}

function Diff({
  change,
  patch,
  review: hunks,
}: {
  change: Change
  patch: Patch | undefined
  review?: FileReview | undefined
}) {
  const [all, setAll] = useState(false)
  // Kept hunks the user opened again; every other kept one is folded to its header.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set())
  const review = useLineComments(change.file)
  if (!patch || (patch.patch === '' && !patch.nothing)) {
    return (
      <div className="yl-diff yl-diff--wait" aria-busy>
        <i />
        <i />
        <i />
      </div>
    )
  }
  if (patch.patch === null)
    return (
      <>
        {hunks && <FileActions review={hunks} />}
        <p className="yl-diff__quiet">A binary file: no lines to show.</p>
      </>
    )
  if (patch.nothing)
    return (
      <>
        {hunks && <FileActions review={hunks} />}
        <p className="yl-diff__quiet">
          {patch.nothing === 'renamed' && change.from
            ? `Renamed from ${change.from}. No lines changed.`
            : NO_LINES[patch.nothing]}
        </p>
      </>
    )
  const lines = parse(patch.patch)
  const shown = all ? lines : lines.slice(0, FIRST_LINES)
  const marks = review?.marks(shown, lines)
  // The server's hunk each header stands for; a kept one folds the lines under it.
  let folded = false
  return (
    <>
      {hunks && <FileActions review={hunks} />}
      <div className="yl-diff">
        {shown.map((line, i) => {
          const hunk =
            line.kind === 'hunk' && line.raw && hunks && !hunks.whole
              ? hunks.hunkAt(line.raw)
              : undefined
          if (line.kind === 'hunk') folded = hunk?.decision === 'accept' && !unfolded.has(hunk.id)
          else if (folded) return null
          return (
            <Fragment key={i}>
              <div className="yl-diff__line" data-kind={line.kind} data-picked={marks?.picked(i)}>
                {marks?.number(line, i) ?? <span className="yl-diff__n">{line.n ?? ''}</span>}
                <span className="yl-diff__sign">
                  {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}
                </span>
                <span className="yl-diff__text">{line.text || ' '}</span>
                {hunk && hunks && (
                  <HunkActions
                    review={hunks}
                    hunk={hunk}
                    folded={folded}
                    onFold={() =>
                      setUnfolded((open) => {
                        const next = new Set(open)
                        if (!next.delete(hunk.id)) next.add(hunk.id)
                        return next
                      })
                    }
                  />
                )}
              </div>
              {marks?.under(i)}
            </Fragment>
          )
        })}
        {marks?.rest}
        {!all && lines.length > FIRST_LINES && (
          <button className="yl-more" onClick={() => setAll(true)}>
            Show all {lines.length.toLocaleString()} lines
          </button>
        )}
        {patch.truncated && all && <p className="yl-diff__quiet">The rest is too long to show.</p>}
      </div>
    </>
  )
}

export function Skeleton({ rows: rowsIn }: { rows?: number }) {
  const rows = rowsIn ?? 6
  return (
    <div className="yl-skel" aria-busy aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="yl-skel__row"
          style={{ '--w': `${38 + ((i * 37) % 45)}%` } as CSSProperties}
        >
          <i />
          <i />
        </div>
      ))}
    </div>
  )
}
