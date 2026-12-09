/**
 * Go to file (⌘P in Files): a search over every file in the project, the menus' sheet hung
 * at the top of the pane. Letters match in order anywhere in the path (the file's own name
 * counts most, then the start of a word); the files you opened lately come first while
 * nothing's typed. ↑ ↓ move, Enter opens, Escape clears then closes.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { listAllFiles } from '../host'
import { FileIcon, SearchIcon } from '../icons'
import { light } from '../menu'
import { glideHeight } from '../glide'

/** Results drawn at most. */
const SHOWN = 50
/** Recently opened files kept per project. */
const RECENT_KEPT = 8
const RECENT_KEY = 'yolren.files.recent'
/** The list's height gliding as a search changes it (the model picker's). */
const RESIZE = { duration: 200, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }

/** Every project's files as last read, so Go to file opens with them (read again then). */
const lastRead = new Map<string, { files: string[]; truncated: boolean }>()

/** Reads a project's files ahead of Go to file (Files does it as it comes up). */
export function preloadFiles(root: string) {
  if (lastRead.has(root)) return
  void listAllFiles(root).then((found) => lastRead.set(root, found))
}

/** Recently opened files (paths in the project), newest first. */
export function recentFiles(root: string): string[] {
  try {
    const all = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '{}') as Record<string, string[]>
    return Array.isArray(all[root]) ? all[root] : []
  } catch {
    return []
  }
}

export function noteOpened(root: string, relative: string) {
  let all: Record<string, string[]> = {}
  try {
    all = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '{}') as Record<string, string[]>
  } catch {
    // Start over.
  }
  const list = [relative, ...(all[root] ?? []).filter((one) => one !== relative)]
  all[root] = list.slice(0, RECENT_KEPT)
  localStorage.setItem(RECENT_KEY, JSON.stringify(all))
}

type Found = { path: string; score: number; marks: number[] }

const isStart = (text: string, i: number) => {
  if (i === 0) return true
  const before = text[i - 1]!
  const here = text[i]!
  return (
    '/._- '.includes(before) ||
    (before === before.toLowerCase() && here !== here.toLowerCase() && /[a-z]/i.test(here))
  )
}

/** Whether `letters` from `next` on all come in order in `lower` from `from`. */
function fits(lower: string, letters: string[], next: number, from: number) {
  let at = from
  for (let i = next; i < letters.length; i++) {
    const found = lower.indexOf(letters[i]!, at)
    if (found < 0) return false
    at = found + 1
  }
  return true
}

/** The query's letters in order in `text` from `from`, as early as they come, preferring
    the start of a word when one is near and the rest still follows it. Their places, or
    null. */
function subsequence(text: string, lower: string, query: string, from: number) {
  const marks: number[] = []
  const letters = [...query]
  let at = from
  for (const [index, letter] of letters.entries()) {
    let found = lower.indexOf(letter, at)
    if (found < 0) return null
    // A word's start a little further on reads better than a letter mid-word.
    for (let ahead = found + 1; ahead < Math.min(lower.length, found + 12); ahead++) {
      if (
        lower[ahead] === letter &&
        isStart(text, ahead) &&
        !isStart(text, found) &&
        fits(lower, letters, index + 1, ahead + 1)
      ) {
        found = ahead
        break
      }
    }
    marks.push(found)
    at = found + 1
  }
  return marks
}

export function score(path: string, query: string): Found | null {
  const lower = path.toLowerCase()
  const nameAt = path.lastIndexOf('/') + 1
  // In the file's own name first, else anywhere in the path.
  let marks = subsequence(path, lower, query, nameAt)
  let inName = !!marks
  if (!marks) marks = subsequence(path, lower, query, 0)
  if (!marks) return null
  let points = inName ? 1000 : 0
  if (inName && lower.startsWith(query, nameAt)) points += 200
  marks.forEach((at, i) => {
    if (isStart(path, at)) points += 12
    if (i > 0 && marks[i - 1] === at - 1) points += 8
  })
  if (inName) inName = marks[0] === nameAt
  if (inName) points += 40
  return { path, score: points - path.length * 0.5 - (marks.at(-1)! - marks[0]!), marks }
}

/** A path's part with its matched letters in ink. */
function Marked({ text, from, marks }: { text: string; from: number; marks: number[] }) {
  const out = []
  let plain = ''
  for (let i = 0; i < text.length; i++) {
    if (marks.includes(from + i)) {
      if (plain) out.push(plain)
      plain = ''
      out.push(
        <span key={i} className="yl-mp__match">
          {text[i]}
        </span>,
      )
    } else plain += text[i]
  }
  if (plain) out.push(plain)
  return <>{out}</>
}

export function QuickOpen({
  root,
  closing,
  onPick,
  onClose,
}: {
  root: string
  closing: boolean
  /** A path in the project. */
  onPick: (relative: string) => void
  onClose: () => void
}) {
  const [files, setFiles] = useState<string[] | null>(() => lastRead.get(root)?.files ?? null)
  const [truncated, setTruncated] = useState(() => lastRead.get(root)?.truncated ?? false)
  const [query, setQuery] = useState('')
  const [lit, setLit] = useState(0)
  const [recent] = useState(() => recentFiles(root))
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const viewHeight = useRef(0)
  const highlight = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    let alive = true
    void listAllFiles(root).then((found) => {
      lastRead.set(root, found)
      if (!alive) return
      setFiles(found.files)
      setTruncated(found.truncated)
    })
    return () => {
      alive = false
    }
  }, [root])

  useEffect(() => {
    field.current?.focus()
  }, [])

  const q = query.trim().toLowerCase().replace(/\s+/g, '')
  // Recently opened files that are still there, else the shallowest files.
  const known = new Set(files ?? [])
  const recentHere = files ? recent.filter((one) => known.has(one)) : recent
  const browse = recentHere.length
    ? recentHere
    : (files ?? [])
        .toSorted((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
        .slice(0, SHOWN)
  const results: Found[] = q
    ? (files ?? [])
        .map((path) => score(path, q))
        .filter((one): one is Found => !!one)
        .sort((a, b) => b.score - a.score)
        .slice(0, SHOWN)
    : browse.map((path) => ({ path, score: 0, marks: [] }))
  const heading = !q && recentHere.length ? 'Recently opened' : null
  const current = Math.min(lit, Math.max(0, results.length - 1))

  // The list's height as it's drawn.
  useEffect(() => {
    const box = view.current
    if (!box) return
    const watch = new ResizeObserver(() => {
      viewHeight.current = box.getBoundingClientRect().height
    })
    watch.observe(box)
    return () => watch.disconnect()
  }, [])

  // A search (or the files coming in) changed the list: its height glides there from what
  // it was, exactly, so it ends where it rests.
  const shownKey = results.map((one) => one.path).join('\n')
  useLayoutEffect(() => {
    const box = view.current
    if (!box) return
    viewHeight.current = glideHeight(box, viewHeight.current, RESIZE)
  }, [shownKey])

  useLayoutEffect(() => {
    const row = list.current?.querySelectorAll<HTMLElement>('[data-row]')[current]
    light(highlight.current, row)
    row?.scrollIntoView({ block: 'nearest' })
  })

  const pick = (at: number) => {
    const one = results[at]
    if (one) onPick(one.path)
  }

  return (
    <div
      className="yl-dd yl-qo"
      data-closing={closing || undefined}
      role="dialog"
      aria-label="Go to file"
      onBlur={(e) => {
        // Pressing somewhere else closes it; leaving the window doesn't.
        if (!document.hasFocus()) return
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose()
      }}
    >
      <div className="yl-dd__card">
        <label className="yl-mp__search">
          <span className="yl-dd__icon">
            <SearchIcon size={14} />
          </span>
          <input
            ref={field}
            className="yl-mp__input"
            value={query}
            placeholder="Go to file"
            role="combobox"
            aria-expanded
            aria-controls="yl-qo-list"
            aria-activedescendant={results.length ? `yl-qo-${current}` : undefined}
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value)
              setLit(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                const step = e.key === 'ArrowDown' ? 1 : -1
                setLit((current + step + results.length) % Math.max(1, results.length))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                pick(current)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                if (query) setQuery('')
                else onClose()
              } else if (e.key === 'Tab') {
                e.preventDefault()
                onClose()
              }
            }}
          />
        </label>
        <div ref={view} className="yl-mp__view yl-qo__view">
          <div
            ref={list}
            id="yl-qo-list"
            role="listbox"
            className="yl-mp__list"
            key={q ? 'found' : 'browse'}
          >
            <span ref={highlight} className="yl-dd__hl" aria-hidden />
            {heading && <div className="yl-dd__heading yl-qo__heading">{heading}</div>}
            {results.map((one, i) => {
              const nameAt = one.path.lastIndexOf('/') + 1
              return (
                <div
                  key={one.path}
                  id={`yl-qo-${i}`}
                  role="option"
                  aria-selected={i === current}
                  className="yl-dd__item yl-qo__row"
                  data-row
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => i !== current && setLit(i)}
                  onClick={() => pick(i)}
                >
                  <span className="yl-dd__icon">
                    <FileIcon />
                  </span>
                  <span className="yl-qo__name">
                    <Marked text={one.path.slice(nameAt)} from={nameAt} marks={one.marks} />
                  </span>
                  {nameAt > 0 && (
                    <span className="yl-qo__dir">
                      <Marked text={one.path.slice(0, nameAt - 1)} from={0} marks={one.marks} />
                    </span>
                  )}
                </div>
              )
            })}
            {files && !results.length && (
              <div className="yl-mp__empty">
                {q ? `No files match “${query.trim()}”` : 'No files here yet'}
              </div>
            )}
            {!files && <div className="yl-mp__empty">Reading the files…</div>}
          </div>
        </div>
      </div>
      <div className="yl-qo__keys">
        <span className="yl-qo__key">
          <kbd className="yl-dd__key">↑</kbd>
          <kbd className="yl-dd__key">↓</kbd>
          Move
        </span>
        <span className="yl-qo__key">
          <kbd className="yl-dd__key">↵</kbd>
          Open
        </span>
        <span className="yl-qo__key">
          <kbd className="yl-dd__key">esc</kbd>
          Close
        </span>
        {truncated && <span className="yl-qo__more">The first 20,000 files</span>}
      </div>
    </div>
  )
}
