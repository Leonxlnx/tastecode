import type { Change, SeenFile } from '@yolren/contracts'
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { play, snapshot, type Snapshot } from '../flip'
import { Fold } from '../Fold'
import { host, readChanges, readPatch, startRepository, type Changes, type Patch } from '../host'
import { CollapseIcon, RefreshIcon } from '../icons'
import { ChevronIcon, CheckIcon } from '../pages/NavIcons'
import { useFileMenu } from '../features/links/FileMenu'
import type { OpenFile } from '../features/links/open'
import type { PaneProps } from '../RightPanel'
import { choose, chooseHunk, keepHunks, useLeftOut, useLeftParts } from '../features/commit/foot'
import { Pick, type Mark } from '../features/commit/Pick'
import { LeftComments, ReviewBar, useLineComments } from '../features/review/Review'
import {
  FileActions,
  HunkActions,
  HunkNotes,
  useHunkReview,
  type FileReview,
  type FileSeen,
} from '../features/review/hunks'
import { among, READ_MS, turnFiles, useSeen, useSince, type Marked } from '../features/review/seen'
import { DiffLine, useDiffInk } from '../chat/DiffLine'
import { chatNow, useCurrentChat, useSummary } from '../chat/store'
import { Segments } from '../Segments'
import { CommitBox } from './Commit'
import { askRun } from './scripts'
import { Empty, NoFolder, PaneHead, Tool, ToolFold, useFolder } from './parts'

const POLL_MS = 4000
/** The longest pause between two looks at a folder that git needs long for. */
const SLOW_POLL_MS = 60_000
/** How long to wait after a look at a folder that took so long: looks that overlap, or follow each
    other closely, would make git slower still in the very folders where it is slow. */
export const lookPause = (took: number) => Math.max(POLL_MS, Math.min(SLOW_POLL_MS, 4 * took))
const UNREAD = 'Git couldn’t read the changes'
const FOLD_MS = 240
/** How long a file's lines may take before the wait for them shows. */
const WAIT_MS = 150
const FIRST_ROWS = 400
const FIRST_LINES = 1200
/** How long "Mark all seen" can be taken back. */
const TAKE_BACK_MS = 10_000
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

/** What a folder showed as a chat of another one came up. */
type Left = {
  data: Changes
  sign: string
  openFiles: string[]
  patches: Record<string, Patch>
  more: boolean
  top: number
}
/** How many folders are kept so. */
const FOLDERS_KEPT = 6

/** Which of the folder's changes are listed: those you haven't looked at, those of the chat's
    newest turn, or all. */
type Scope = 'new' | 'turn' | 'all'

const NONE: ReadonlySet<string> = new Set()

export function ChangesPane({ active, open }: PaneProps) {
  const folder = useFolder()
  const [data, setData] = useState<Changes | null>(null)
  /** The folder that was read last: after a switch `data` is the last one's for a moment, or what
      this one's list was as it was left. */
  const [dataOf, setDataOf] = useState(folder.path)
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
  const chat = folder.chat ? current : null
  const summary = useSummary(chat)
  const running = summary?.state === 'running' || summary?.state === 'waiting'
  const hunks = useHunkReview(chat, data, openFiles.length > 0, running, () =>
    setSpins((n) => n + 1),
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
  const [scope, setScope] = useState<Scope>('new')
  const scopeNow = useRef(scope)
  scopeNow.current = scope
  const scopeBox = useRef<HTMLDivElement>(null)
  const seen = useSeen(chat, data, round)
  const scopes = seen.on
  /** Files of the newest turn, among the folder's changed ones. */
  const [turned, setTurned] = useState(NONE)
  /** When each open diff was opened. */
  const openedAt = useRef(new Map<string, number>())
  /** What "Mark all seen" took out of New, while it can be taken back. */
  const [cleared, setCleared] = useState<Marked | null>(null)
  const takeBack = useRef<HTMLButtonElement>(null)
  /** "Mark all seen" had the focus as it went. */
  const clearedByKey = useRef(false)

  // A chat of another folder comes up beside it, and the one before is back a moment later: a
  // folder's list stands as it was left until it is read again, not empty for the seconds that git
  // needs in a large one.
  const been = useRef(new Map<string, Left>())
  const body = useRef<HTMLDivElement>(null)
  /** Where the list stood in a folder that is back, until its rows are drawn. */
  const bodyTop = useRef(0)
  useLayoutEffect(() => {
    if (!bodyTop.current || !body.current || !list.current) return
    body.current.scrollTop = bodyTop.current
    bodyTop.current = 0
  })
  useEffect(() => {
    const before = shownPath.current
    if (before && before !== folder.path && data) {
      been.current.delete(before)
      been.current.set(before, {
        data,
        sign: last.current,
        openFiles,
        patches,
        more,
        top: body.current?.scrollTop ?? 0,
      })
      if (been.current.size > FOLDERS_KEPT)
        been.current.delete(been.current.keys().next().value ?? '')
    }
    const left = folder.path ? been.current.get(folder.path) : undefined
    setData(left?.data ?? null)
    setUnread(null)
    setOpenFiles(left?.openFiles ?? [])
    setPatches(left?.patches ?? {})
    setMore(left?.more ?? false)
    bodyTop.current = left?.top ?? 0
    asked.current.clear()
    forgetFresh()
    setStartError(null)
    last.current = left?.sign ?? ''
    shownPath.current = folder.path
  }, [folder.path, forgetFresh])

  useEffect(() => {
    const path = folder.path
    if (!active || !path) return
    let alive = true
    let timer = 0
    let reading = false
    let again = false
    // One look at a time.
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
      const pause = lookPause(performance.now() - from)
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
      setDataOf(path)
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

  // Read when the folder is, not with every streamed piece of the chat.
  useEffect(() => {
    if (!scopes || chat === null || !data || !folder.path) return setTurned(NONE)
    const named = turnFiles(chatNow(chat).data?.items ?? []).map((one) => one.path)
    const isNamed = among(named, data.root, folder.path)
    const next = data.files.filter((one) => isNamed(one.file)).map((one) => one.file)
    setTurned((was) =>
      was.size === next.length && next.every((file) => was.has(file)) ? was : new Set(next),
    )
  }, [scopes, chat, data, round, running, folder.path])

  // What has the keyboard's focus can leave with a file that was looked at; the focus then goes
  // to what stands next to it, not to the top of the window.
  const focus = (on: HTMLElement | null | undefined) => on?.focus({ preventScroll: true })
  const focusScope = (id: Scope = scopeNow.current) =>
    focus(scopeBox.current?.querySelector<HTMLElement>(`[data-id="${id}"]`))
  const rowOf = (file: string) =>
    [...(list.current?.children ?? [])].find((one) => one.getAttribute('data-flip') === file)
  const buttonOf = (row: Element | null | undefined) =>
    row?.querySelector<HTMLElement>('.yl-chg__row')

  useEffect(() => setCleared(null), [chat])
  useLayoutEffect(() => {
    if (cleared && clearedByKey.current) focus(takeBack.current)
    clearedByKey.current = false
  }, [cleared])
  useEffect(() => {
    if (!cleared) return
    const timer = window.setTimeout(() => {
      if (takeBack.current?.matches(':focus')) focusScope()
      setCleared(null)
    }, TAKE_BACK_MS)
    return () => clearTimeout(timer)
  }, [cleared])

  /** Rows about to come or go glide. */
  const keepPlaces = () => {
    if (list.current) flipFrom.current = snapshot(list.current)
  }
  /** Looked at, as it is told now: the diff folds, and then the row leaves New. */
  const look = (file: string) => {
    const looked = seen.files?.get(file)
    openedAt.current.delete(file)
    setOpenFiles((all) => all.filter((one) => one !== file))
    // A button in the diff folds with it.
    const row = rowOf(file)
    if (row?.contains(document.activeElement)) focus(buttonOf(row))
    if (!looked) return
    window.setTimeout(() => {
      if (!seen.mark([looked]).shown) return
      keepPlaces()
      const leaving = scopeNow.current === 'new' ? rowOf(file) : undefined
      if (!leaving?.contains(document.activeElement)) return
      const next = buttonOf(leaving.nextElementSibling) ?? buttonOf(leaving.previousElementSibling)
      if (next) focus(next)
      else focusScope()
    }, FOLD_MS)
  }

  // An action's answer carries the lines of the file it changed, read from disk after the
  // write: they show at once, until this panel's own read of that file arrives.
  const freshPatch = (file: string): Patch | undefined => {
    const patch = hunks.fresh(file)
    return patch === undefined ? undefined : { patch }
  }

  const toggle = (file: string, drawn: boolean) => {
    if (!openFiles.includes(file)) {
      openedAt.current.set(file, performance.now())
      setOpenFiles((all) => (all.includes(file) ? all : [...all, file]))
    } else if (drawn && performance.now() - (openedAt.current.get(file) ?? Infinity) >= READ_MS)
      look(file)
    else setOpenFiles((all) => all.filter((one) => one !== file))
  }

  const every = data?.files ?? []
  const unseen = every.filter((one) => seen.files?.get(one.file)?.state !== 'seen')
  const inTurn = every.filter((one) => turned.has(one.file))
  const scoped = scopes && every.length > 0
  const files = !scoped || scope === 'all' ? every : scope === 'new' ? unseen : inTurn
  const added = files.reduce((sum, one) => sum + one.added, 0)
  const removed = files.reduce((sum, one) => sum + one.removed, 0)
  const shown = more ? files : files.slice(0, FIRST_ROWS)
  const listed = every.map((one) => one.file)
  // What goes into the next commit: every file until you leave it out.
  const picking = host.engine ? folder.path : null
  const out = new Set(useLeftOut(picking))
  const parts = useLeftParts(picking)
  const leftOut = files.filter((one) => out.has(one.file)).length
  const inPart = files.some((one) => parts[one.file] !== undefined)
  const reviewed = hunks.files
  useEffect(() => {
    // The hunks of the folder before say nothing about what is left out here.
    if (picking === null || dataOf !== picking) return
    for (const [file, { hunks: all }] of reviewed)
      keepHunks(
        picking,
        file,
        all.map((one) => one.id),
      )
  }, [picking, dataOf, reviewed])

  const at = folder.path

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
              {files.length.toLocaleString('en-US')} {files.length === 1 ? 'file' : 'files'}
              <span className="yl-plus">+{added.toLocaleString('en-US')}</span>
              <span className="yl-minus">−{removed.toLocaleString('en-US')}</span>
            </>
          ))
        }
      >
        <ToolFold shown={scoped && scope === 'new' && unseen.length > 0}>
          <Tool
            label="Mark all seen"
            onClick={(e) => {
              const all = unseen.flatMap((one) => seen.files?.get(one.file) ?? [])
              if (all.length === 0) return
              keepPlaces()
              setOpenFiles([])
              clearedByKey.current = e.currentTarget.matches(':focus')
              setCleared(seen.mark(all))
            }}
          >
            <CheckIcon size={14} />
          </Tool>
        </ToolFold>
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
      <Fold>
        {scoped && (
          <div className="yl-chgs__scope" ref={scopeBox}>
            {picking && files.length > 0 && (
              <Pick
                mark={leftOut === files.length ? 'none' : leftOut > 0 || inPart ? 'some' : 'all'}
                label={
                  leftOut === 0 && !inPart ? 'Leave all out of the commit' : 'Commit all of these'
                }
                onPick={(on) =>
                  choose(
                    picking,
                    files.map((one) => one.file),
                    on,
                  )
                }
              />
            )}
            <Segments
              label="Which changes"
              value={scope}
              options={[
                { id: 'new', label: 'New', ...(seen.files ? { count: unseen.length } : {}) },
                { id: 'turn', label: 'This turn', count: inTurn.length },
                { id: 'all', label: 'All', count: every.length },
              ]}
              onChange={(next) => {
                keepPlaces()
                setScope(next)
              }}
            />
          </div>
        )}
      </Fold>
      <div ref={body} className="yl-pane__body">
        <HunkNotes
          notes={hunks.notes}
          busy={hunks.busy}
          running={hunks.running}
          onPutBack={hunks.putBack}
          onDismiss={hunks.dismiss}
        />
        <Fold>
          {cleared && (
            <div className="f-hunk-notes" role="status">
              <div className="f-hunk-note">
                <span className="f-hunk-note__text">
                  Marked {cleared.was.length.toLocaleString('en-US')}{' '}
                  {cleared.was.length === 1 ? 'file' : 'files'} as seen
                </span>
                <button
                  type="button"
                  className="yl-set__btn"
                  ref={takeBack}
                  onClick={() => {
                    keepPlaces()
                    seen.takeBack(cleared)
                    focusScope()
                    setCleared(null)
                  }}
                >
                  Undo
                </button>
              </div>
            </div>
          )}
        </Fold>
        {!folder.path ? (
          <NoFolder what="changes" />
        ) : folder.gone ? (
          <Empty
            title="This folder is gone"
            detail={`${folder.display} was moved or deleted. Put it back, or start a new chat in another project.`}
          />
        ) : unread && files.length === 0 ? (
          <Empty
            title={UNREAD}
            detail={<WhyUnread error={unread} />}
            action={{
              label: 'Try again',
              icon: <RefreshIcon />,
              onClick: () => setSpins((n) => n + 1),
            }}
          />
        ) : !data ? (
          <Skeleton />
        ) : data.git === 'missing' ? (
          <Empty
            title="Git isn’t installed"
            detail={
              <>
                Install it with this line in a terminal:{' '}
                <code>{MAC ? 'xcode-select --install' : 'winget install Git.Git'}</code>
              </>
            }
            action={{
              label: 'Check again',
              icon: <RefreshIcon />,
              onClick: () => setSpins((n) => n + 1),
            }}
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
        ) : scoped && scope === 'new' && !seen.files ? (
          <Skeleton />
        ) : scoped && files.length === 0 ? (
          <Empty
            title={scope === 'new' ? 'Nothing new' : 'Nothing from this turn'}
            detail={
              scope === 'new'
                ? 'You’ve looked at every changed file.'
                : 'The chat’s last turn didn’t change any of these files.'
            }
            action={{
              label: 'Show all',
              onClick: () => {
                focusScope('all')
                setScope('all')
              },
            }}
          />
        ) : files.length === 0 ? (
          <LeftComments
            files={listed}
            empty={<Empty title="No changes" detail="Everything is committed." />}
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
                picked={
                  !picking
                    ? undefined
                    : out.has(change.file)
                      ? 'none'
                      : parts[change.file]
                        ? 'some'
                        : 'all'
                }
                left={parts[change.file]}
                onPick={(on) => picking && choose(picking, [change.file], on)}
                onPickHunk={(all, hunk, on) =>
                  picking && chooseHunk(picking, change.file, all, hunk, on)
                }
                chat={chat}
                seen={scoped ? seen.files?.get(change.file) : undefined}
                onSeen={() => look(change.file)}
                onUnseen={() => seen.unmark(change.file)}
                named={
                  change.status === 'deleted' || !data.root
                    ? null
                    : { root: data.root, path: change.file }
                }
                onToggle={(drawn) => toggle(change.file, drawn)}
              />
            ))}
            {!more && files.length > FIRST_ROWS && (
              <button className="yl-more" onClick={() => setMore(true)}>
                Show {(files.length - FIRST_ROWS).toLocaleString('en-US')} more
              </button>
            )}
            <LeftComments files={listed} />
          </div>
        )}
      </div>
      <ReviewBar
        root={data?.repo ? data.root : null}
        folder={folder.path}
        onShow={(shown) => {
          if (shown.some((one) => !files.some((file) => file.file === one))) setScope('all')
          setOpenFiles((all) => [...all, ...shown.filter((one) => !all.includes(one))])
        }}
      />
      {folder.path && data?.repo && (
        <CommitBox
          key={folder.path}
          path={folder.path}
          changes={data}
          active={active}
          upToDate={upToDate && dataOf === folder.path}
          onChanged={() => setSpins((n) => n + 1)}
          onRun={
            at && open
              ? (run) => {
                  askRun(at, { name: 'git', run })
                  open('terminal')
                }
              : undefined
          }
        />
      )}
    </>
  )
}

function ChangeRow({
  change,
  open,
  patch,
  review: reviewed,
  picked,
  left,
  onPick,
  onPickHunk,
  chat,
  seen,
  onSeen,
  onUnseen,
  named,
  onToggle,
}: {
  change: Change
  open: boolean
  patch: Patch | undefined
  review: FileReview | undefined
  /** It goes into the next commit; undefined where nothing can be committed. */
  picked: Mark | undefined
  /** The hunks of it that don't, when the rest does. */
  left: readonly string[] | undefined
  onPick: (on: boolean) => void
  onPickHunk: (hunks: readonly string[], hunk: string, on: boolean) => void
  chat: string | null
  /** What you looked at of it; undefined where that can't be told. */
  seen: SeenFile | undefined
  onSeen: () => void
  onUnseen: () => void
  /** The file in the repository, for the four ways to open it (features/links); null when gone. */
  named: OpenFile | null
  /** `drawn`: its diff was there to be read. */
  onToggle: (drawn: boolean) => void
}) {
  const since = useSince(chat, seen, open)
  // Keeping a file says you looked at it.
  const review = reviewed && {
    ...reviewed,
    decide: ((decision, hunk) => {
      reviewed.decide(decision, hunk)
      if (decision === 'accept' && !hunk && seen) onSeen()
    }) satisfies FileReview['decide'],
  }
  // Only a file changed in several places can go in part: a new one or a renamed one is one thing.
  const places = reviewed?.file
  const pickHunk: PickHunk | undefined =
    picked !== undefined &&
    places &&
    places.status === 'modified' &&
    !places.binary &&
    places.hunks.length > 1
      ? {
          on: (hunk) => picked === 'all' || (picked === 'some' && !left?.includes(hunk)),
          pick: (hunk, on) =>
            onPickHunk(
              places.hunks.map((one) => one.id),
              hunk,
              on,
            ),
        }
      : undefined
  const { menuOn, keyedClick, menu } = useFileMenu(undefined, false)
  const { dir, name } = split(change.file)
  const [drawn, setDrawn] = useState(open)
  if (open && !drawn) setDrawn(true)
  useEffect(() => {
    if (open || !drawn) return
    const timer = window.setTimeout(() => setDrawn(false), FOLD_MS)
    return () => clearTimeout(timer)
  }, [open, drawn])
  // Its room opens onto its lines, at their height, not onto the wait for them: that only shows
  // where they take a while.
  const read = isRead(patch, since)
  const [room, setRoom] = useState(open && read)
  if (open && read && !room) setRoom(true)
  if (!open && room) setRoom(false)
  useEffect(() => {
    if (!open || read) return
    const timer = window.setTimeout(() => setRoom(true), WAIT_MS)
    return () => clearTimeout(timer)
  }, [open, read])
  return (
    <div
      className="yl-chg"
      data-flip={change.file}
      data-seen={seen?.state === 'seen' ? '' : undefined}
    >
      {picked !== undefined && <Pick mark={picked} label={`Commit ${name}`} onPick={onPick} />}
      <button
        className="yl-row yl-chg__row"
        aria-expanded={open}
        title={change.from ? `${change.from} → ${change.file}` : change.file}
        onClick={(e) => {
          if (named && keyedClick(named, e)) return
          onToggle(!!patch && (patch.nothing ? patch.nothing !== 'unread' : patch.patch !== ''))
        }}
        {...(named ? menuOn(named) : {})}
      >
        <span className="yl-row__icon">
          <ChevronIcon size={14} className="yl-row__chevron" />
        </span>
        <span className="yl-chg__name" data-status={change.status}>
          {name}
        </span>
        <span className="yl-chg__dir">
          <span>{dir}</span>
        </span>
        <span className="yl-chg__end">
          {change.added > 0 && (
            <span className="yl-plus">+{change.added.toLocaleString('en-US')}</span>
          )}
          {change.removed > 0 && (
            <span className="yl-minus">−{change.removed.toLocaleString('en-US')}</span>
          )}
          <span className="yl-chg__letter" title={WORD[change.status]}>
            {LETTER[change.status]}
          </span>
        </span>
      </button>
      {menu}
      <div className="yl-acc" data-open={(open && room) || undefined}>
        <div className="yl-acc__inner">
          {drawn && (
            <Diff
              change={change}
              patch={patch}
              since={since}
              review={review}
              pickHunk={pickHunk}
              seen={
                seen && {
                  on: seen.state === 'seen',
                  toggle: seen.state === 'seen' ? onUnseen : onSeen,
                }
              }
            />
          )}
        </div>
      </div>
    </div>
  )
}

/** Git's words for a folder it wouldn't read, without its own prefix. The one refusal with a known
    way out says it: git reads no repository that another user of the computer owns. */
function WhyUnread({ error }: { error: string }) {
  const [, owned] = /detected dubious ownership in repository at '(.+?)'/.exec(error) ?? []
  if (owned === undefined) return error.replace(/^(?:fatal|error): /, '')
  return (
    <>
      The folder belongs to another user of this computer. If you trust it, run this in a terminal:{' '}
      <code>git config --global --add safe.directory {JSON.stringify(owned)}</code>
    </>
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
      // Where it only took lines away, it is named by those.
      const gone = match?.[4] === '0'
      const span = Number(match?.[gone ? 2 : 4] ?? 1)
      const from = gone ? old : now
      const where = match?.[5]?.trim()
      lines.push({
        kind: 'hunk',
        text: where || (span > 1 ? `Lines ${from}–${from + span - 1}` : `Line ${from}`),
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
  unread: 'Couldn’t read this file’s changes.',
}

/** Which hunks of a file go into the next commit, and what changes that. */
type PickHunk = { on: (hunk: string) => boolean; pick: (hunk: string, on: boolean) => void }

const isRead = (patch: Patch | undefined, since: string | null | undefined) =>
  patch !== undefined && (patch.patch !== '' || !!patch.nothing) && since !== undefined

function Diff({
  change,
  patch,
  since,
  review: hunks,
  pickHunk,
  seen,
}: {
  change: Change
  patch: Patch | undefined
  /** What is new since you looked at it: undefined while it's read, null when there is only
      the whole diff to show. */
  since: string | null | undefined
  review?: FileReview | undefined
  pickHunk?: PickHunk | undefined
  seen?: FileSeen | undefined
}) {
  const [all, setAll] = useState(false)
  /** The whole diff, where the file opened on what's new in it. */
  const [whole, setWhole] = useState(false)
  // Kept hunks the user opened again; every other kept one is folded to its header.
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set())
  const review = useLineComments(change.file)
  // What's new is cut from what you saw, not from the last commit: the hunks that Keep and Undo
  // stand for aren't in it, and the file's own two would take more with them than is shown.
  const cut = typeof since === 'string' && !whole
  const shown = cut ? undefined : hunks
  const actions = (shown || seen) && <FileActions review={shown} seen={seen} />
  if (!patch || !isRead(patch, since)) {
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
        {actions}
        <p className="yl-diff__quiet">Not a text file: no lines to show.</p>
      </>
    )
  return (
    <>
      {actions}
      {since !== null && (
        <div className="f-hunk-file">
          <span className="f-hunk-file__state">
            {whole ? 'All changes' : 'New since you looked'}
          </span>
          <span className="yl-side__gap" />
          <button type="button" className="yl-set__btn" onClick={() => setWhole(!whole)}>
            {whole ? 'Only what’s new' : 'Show all'}
          </button>
        </div>
      )}
      {patch.nothing && !cut ? (
        <p className="yl-diff__quiet">
          {patch.nothing === 'renamed' && change.from
            ? `Renamed from ${change.from}. No lines changed.`
            : NO_LINES[patch.nothing]}
        </p>
      ) : (
        <DiffLines
          file={change.file}
          patch={cut ? since : patch.patch}
          part={cut}
          truncated={patch.truncated === true && !cut}
          hunks={shown}
          pickHunk={pickHunk}
          review={review}
          all={all}
          onAll={() => setAll(true)}
          unfolded={unfolded}
          onUnfold={setUnfolded}
        />
      )}
    </>
  )
}

/** The lines of a file's diff, with what hangs on them: a hunk's actions, a line's comments. */
function DiffLines({
  file,
  patch,
  part,
  truncated,
  hunks,
  pickHunk,
  review,
  all,
  onAll,
  unfolded,
  onUnfold,
}: {
  file: string
  patch: string
  /** Only what's new in the file since you looked, not all its changes. */
  part: boolean
  truncated: boolean
  hunks: FileReview | undefined
  pickHunk: PickHunk | undefined
  review: ReturnType<typeof useLineComments>
  all: boolean
  onAll: () => void
  unfolded: ReadonlySet<string>
  onUnfold: (change: (open: ReadonlySet<string>) => ReadonlySet<string>) => void
}) {
  const lines = useMemo(() => parse(patch), [patch])
  const shown = useMemo(() => (all ? lines : lines.slice(0, FIRST_LINES)), [lines, all])
  const { box, at } = useDiffInk(file, shown)
  const marks = review?.marks(shown, lines, part)
  // The server's hunk each header stands for; a kept one folds the lines under it.
  let folded = false
  return (
    <div className="yl-diff" ref={box}>
      {shown.map((line, i) => {
        const hunk =
          line.kind === 'hunk' && line.raw && hunks && !hunks.whole
            ? hunks.hunkAt(line.raw)
            : undefined
        if (line.kind === 'hunk') folded = hunk?.decision === 'accept' && !unfolded.has(hunk.id)
        else if (folded) return null
        return (
          <Fragment key={i}>
            <DiffLine
              kind={line.kind}
              number={
                hunk && pickHunk ? (
                  <Pick
                    mark={pickHunk.on(hunk.id) ? 'all' : 'none'}
                    label={`Commit ${line.text}`}
                    onPick={(on) => pickHunk.pick(hunk.id, on)}
                  />
                ) : (
                  (marks?.number(line, i) ?? <span className="yl-diff__n">{line.n ?? ''}</span>)
                )
              }
              picked={marks?.picked(i)}
              text={line.text}
              {...at(i)}
            >
              {/* A file's only change has the file's own Keep and Undo, right over it. */}
              {hunk && hunks && (hunks.file.hunks.length > 1 || hunk.decision === 'accept') && (
                <HunkActions
                  review={hunks}
                  hunk={hunk}
                  folded={folded}
                  onFold={() =>
                    onUnfold((open) => {
                      const next = new Set(open)
                      if (!next.delete(hunk.id)) next.add(hunk.id)
                      return next
                    })
                  }
                />
              )}
            </DiffLine>
            {marks?.under(i)}
          </Fragment>
        )
      })}
      {marks?.rest}
      {!all && lines.length > FIRST_LINES && (
        <button className="yl-more" onClick={onAll}>
          Show all {lines.length.toLocaleString('en-US')} lines
        </button>
      )}
      {/* Few lines can be long ones: a file on one line is cut long before a button says so. */}
      {truncated && (all || lines.length <= FIRST_LINES) && (
        <p className="yl-diff__quiet">The rest is too long to show.</p>
      )}
    </div>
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
