/**
 * Changes: what's changed in the project since its last commit, staged or not, read by the
 * host (git.status). A row per file: its name, its folder quieter, lines added and removed
 * and a small bar of the two; press it and its diff opens under it (the accordion's glide),
 * read when first opened. Read again while it's up (every few seconds, and when the window
 * comes back to the front); rows that come, go or move glide (flip.ts).
 */
import type { Change } from '@yolren/contracts'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { play, snapshot, type Snapshot } from '../flip'
import { readChanges, readPatch, type Changes } from '../host'
import { CollapseIcon, RefreshIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { CommitBox } from './Commit'
import { Empty, NoFolder, PaneHead, Tool, ToolFold, useFolder } from './parts'

/** How often the changes are read again while they're up. */
const POLL_MS = 4000
/** The accordion's fold (desktop.css: .yl-acc), and a frame to spare. */
const FOLD_MS = 240
/** Rows drawn before "Show N more". */
const FIRST_ROWS = 400
/** Diff lines drawn before "Show all". */
const FIRST_LINES = 1200

const LETTER: Record<Change['status'], string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: 'U',
}

const WORD: Record<Change['status'], string> = {
  modified: 'Modified',
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  untracked: 'New, untracked',
}

/** Splits a path into its folder and name. */
function split(path: string) {
  const at = path.lastIndexOf('/')
  return { dir: at < 0 ? '' : path.slice(0, at), name: path.slice(at + 1) }
}

/** A change's place in the patch cache: a new count means a new diff. */
const keyOf = (change: Change) =>
  `${change.file}:${change.status}:${change.added}:${change.removed}`

type Patch = { patch: string | null; truncated?: boolean }

export function ChangesPane({ active }: PaneProps) {
  const folder = useFolder()
  const [data, setData] = useState<Changes | null>(null)
  const [openFiles, setOpenFiles] = useState<string[]>([])
  const [patches, setPatches] = useState<Record<string, Patch>>({})
  const [more, setMore] = useState(false)
  // Refresh pressed: how many times (the icon turns once each, and it reads at once).
  const [spins, setSpins] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const flipFrom = useRef<Snapshot | null>(null)
  const last = useRef('')

  // Another project: start over.
  useEffect(() => {
    setData(null)
    setOpenFiles([])
    setPatches({})
    last.current = ''
  }, [folder.path])

  // While it's up: now, every few seconds, and when the window comes back. Only a
  // different answer redraws (and glides).
  useEffect(() => {
    const path = folder.path
    if (!active || !path) return
    let alive = true
    const load = async () => {
      const next = await readChanges(path)
      const sign = JSON.stringify(next)
      if (!alive || sign === last.current) return
      last.current = sign
      if (list.current) flipFrom.current = snapshot(list.current)
      setData(next)
    }
    void load()
    const timer = window.setInterval(() => void load(), POLL_MS)
    window.addEventListener('focus', load)
    return () => {
      alive = false
      clearInterval(timer)
      window.removeEventListener('focus', load)
    }
  }, [active, folder.path, spins])

  useLayoutEffect(() => {
    if (flipFrom.current && list.current) play(list.current, flipFrom.current)
    flipFrom.current = null
  })

  // Diffs for open files, read as they open (and again when their counts change).
  useEffect(() => {
    if (!data) return
    for (const change of data.files) {
      const key = keyOf(change)
      if (!openFiles.includes(change.file) || key in patches) continue
      setPatches((all) => ({ ...all, [key]: { patch: '' } }))
      void readPatch(data.root, change).then((patch) =>
        setPatches((all) => ({ ...all, [key]: patch })),
      )
    }
  }, [data, openFiles, patches])

  const toggle = (file: string) =>
    setOpenFiles((all) => (all.includes(file) ? all.filter((one) => one !== file) : [...all, file]))

  const files = data?.files ?? []
  const added = files.reduce((sum, one) => sum + one.added, 0)
  const removed = files.reduce((sum, one) => sum + one.removed, 0)
  const shown = more ? files : files.slice(0, FIRST_ROWS)

  return (
    <>
      <PaneHead
        title="Changes"
        detail={
          files.length > 0 && (
            <>
              {files.length} {files.length === 1 ? 'file' : 'files'}
              <span className="yl-plus">+{added.toLocaleString()}</span>
              <span className="yl-minus">−{removed.toLocaleString()}</span>
            </>
          )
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
        {!folder.path ? (
          <NoFolder what="changes" />
        ) : !data ? (
          <Skeleton />
        ) : !data.repo ? (
          <Empty
            title="Not a git repository"
            detail={`${folder.display} has no git history to compare with.`}
          />
        ) : files.length === 0 ? (
          <Empty
            title="No changes"
            detail={`Everything is committed${data.branch ? ` on ${data.branch}` : ''}.`}
          />
        ) : (
          <div className="yl-chgs" ref={list}>
            {shown.map((change) => (
              <ChangeRow
                key={change.file}
                change={change}
                open={openFiles.includes(change.file)}
                patch={patches[keyOf(change)]}
                onToggle={() => toggle(change.file)}
              />
            ))}
            {!more && files.length > FIRST_ROWS && (
              <button className="yl-more" onClick={() => setMore(true)}>
                Show {files.length - FIRST_ROWS} more
              </button>
            )}
          </div>
        )}
      </div>
      {folder.path && data?.repo && (
        <CommitBox
          key={folder.path}
          path={folder.path}
          changes={data}
          active={active}
          onChanged={() => setSpins((n) => n + 1)}
        />
      )}
    </>
  )
}

/** Five blocks: the share of lines added, then removed, the rest quiet. */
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
  onToggle,
}: {
  change: Change
  open: boolean
  patch: Patch | undefined
  onToggle: () => void
}) {
  const { dir, name } = split(change.file)
  // The diff stays drawn while it folds away, so the fold has something to close over.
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
        onClick={onToggle}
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
      <div className="yl-acc" data-open={open || undefined}>
        <div className="yl-acc__inner">{drawn && <Diff patch={patch} />}</div>
      </div>
    </div>
  )
}

type Line = { kind: 'hunk' | 'add' | 'del' | 'ctx' | 'note'; text: string; n?: number }

/** A unified diff's lines, each with the line number it has in its file. */
function parse(patch: string): Line[] {
  const lines: Line[] = []
  let old = 0
  let now = 0
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) {
      const match = /@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/.exec(line)
      old = Number(match?.[1] ?? 1)
      now = Number(match?.[3] ?? 1)
      const span = Number(match?.[4] ?? 1)
      const where = match?.[5]?.trim()
      lines.push({
        kind: 'hunk',
        text: where || (span > 1 ? `Lines ${now}–${now + span - 1}` : `Line ${now}`),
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

function Diff({ patch }: { patch: Patch | undefined }) {
  const [all, setAll] = useState(false)
  if (!patch || patch.patch === '') {
    return (
      <div className="yl-diff yl-diff--wait" aria-busy>
        <i />
        <i />
        <i />
      </div>
    )
  }
  if (patch.patch === null)
    return <p className="yl-diff__quiet">A binary file: no lines to show.</p>
  const lines = parse(patch.patch)
  const shown = all ? lines : lines.slice(0, FIRST_LINES)
  return (
    <div className="yl-diff">
      {shown.map((line, i) => (
        <div key={i} className="yl-diff__line" data-kind={line.kind}>
          <span className="yl-diff__n">{line.n ?? ''}</span>
          <span className="yl-diff__sign">
            {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}
          </span>
          <span className="yl-diff__text">{line.text || ' '}</span>
        </div>
      ))}
      {!all && lines.length > FIRST_LINES && (
        <button className="yl-more" onClick={() => setAll(true)}>
          Show all {lines.length.toLocaleString()} lines
        </button>
      )}
      {patch.truncated && all && <p className="yl-diff__quiet">The rest is too long to show.</p>}
    </div>
  )
}

/** While the first read is on its way: rows of soft bars, shimmering. */
export function Skeleton({ rows = 6 }: { rows?: number }) {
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
