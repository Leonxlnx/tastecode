/**
 * The Browser's everyday tools, around the page its <webview> shows (panel/Browser.tsx):
 *
 * - Keys pressed inside the page: the shell takes the browser keys there and says which page
 *   they came from (`onBrowserShortcut`); the Browser showing that page does them.
 * - Find in page (Ctrl/⌘ F): the chat's find box, under the address at its end, the matches
 *   counted, Enter for the next, Shift+Enter for the one before, Esc to close.
 * - Zoom (Ctrl/⌘ +, -, 0 while the page has focus): the page's own zoom, in a browser's steps;
 *   the address shows the level while it isn't 100 %, and a click there resets it.
 * - Downloads: they go to the Downloads folder; a list at the foot of the Browser shows each one
 *   going and lets you cancel it or show it in its folder.
 *
 * Styles: styles/features/browser-page.css.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { CloseIcon, ChevronIcon } from '../../pages/NavIcons'
import { BrowserIcon, FileIcon, SearchIcon } from '../../icons'
import { Tool } from '../../panel/parts'
import { SHOW_IN } from '../../system'
import {
  browserShell,
  dismissDownload,
  downloadAction,
  downloadsShown,
  useBrowserDownloads,
  type BrowserDownload,
  type BrowserKey,
  type BrowserPageNotice,
  type BrowserPageState,
} from './shell'
// The find box is the chat's own (chat/FindBar.tsx), so its look comes from the chat's sheet.
import '../../styles/chat.css'
// The bar under the address is the agent's bar (panel/AgentBar.tsx) with other words.
import '../../styles/features/browser.css'
import '../../styles/features/browser-page.css'

const MAC = navigator.userAgent.includes('Mac')
const FIND_KEYS = MAC ? '⌘F' : 'Ctrl F'

/** The parts of Electron's <webview> these tools use. */
export type PageView = HTMLElement & {
  getWebContentsId(): number
  findInPage(text: string, options?: { forward?: boolean; findNext?: boolean }): number
  stopFindInPage(action: 'clearSelection' | 'keepSelection' | 'activateSelection'): void
  getZoomFactor(): number
  setZoomFactor(factor: number): void
}

type FoundEvent = Event & { result: { activeMatchOrdinal?: number; matches?: number } }

/**
 * Each page's key handlers, by its webContents id, behind one listener on the shell for all of
 * them: with many Browsers open at once (Browser tabs), one listener each passed Node's limit of
 * ten on the shell's channel ("MaxListenersExceededWarning: 11 harness:browserShortcut").
 */
const keyHandlers = new Map<number, Set<(key: BrowserKey) => void>>()
let stopKeys: (() => void) | undefined

function hearKeys(guest: number, handler: (key: BrowserKey) => void): () => void {
  if (!keyHandlers.size)
    stopKeys = browserShell().onBrowserShortcut?.((from, key) => {
      for (const one of keyHandlers.get(from) ?? []) one(key)
    })
  const handlers = keyHandlers.get(guest) ?? new Set()
  handlers.add(handler)
  keyHandlers.set(guest, handlers)
  return () => {
    handlers.delete(handler)
    if (!handlers.size) keyHandlers.delete(guest)
    if (!keyHandlers.size) {
      stopKeys?.()
      stopKeys = undefined
    }
  }
}

/** Calls `onKey` for each browser key pressed inside the page `guest` (its webContents id). */
export function useBrowserKeys(guest: number | null, onKey: (key: BrowserKey) => void) {
  const latest = useRef(onKey)
  useEffect(() => {
    latest.current = onKey
  })
  useEffect(() => {
    if (guest === null) return
    return hearKeys(guest, (key) => latest.current(key))
  }, [guest])
}

/**
 * Each page's state handlers, by its webContents id, behind one listener on the shell: with
 * Browser tabs (#2988), one listener per Browser passed Node's limit of ten on the shell's
 * channel ("MaxListenersExceededWarning: 11 harness:browserPageState").
 */
const stateHandlers = new Map<number, Set<(state: BrowserPageState) => void>>()
let stopStates: (() => void) | undefined

function hearStates(guest: number, handler: (state: BrowserPageState) => void): () => void {
  if (!stateHandlers.size)
    stopStates = browserShell().onBrowserPageState?.((from, state) => {
      for (const one of stateHandlers.get(from) ?? []) one(state)
    })
  const handlers = stateHandlers.get(guest) ?? new Set()
  handlers.add(handler)
  stateHandlers.set(guest, handlers)
  return () => {
    handlers.delete(handler)
    if (!handlers.size) stateHandlers.delete(guest)
    if (!stateHandlers.size) {
      stopStates?.()
      stopStates = undefined
    }
  }
}

/** Calls `onState` when the page `guest` (its webContents id) stops answering or answers again. */
export function useBrowserPageState(
  guest: number | null,
  onState: (state: BrowserPageState) => void,
) {
  const latest = useRef(onState)
  useEffect(() => {
    latest.current = onState
  })
  useEffect(() => {
    if (guest === null) return
    return hearStates(guest, (state) => latest.current(state))
  }, [guest])
}

/* ---------- What the shell did with a page ---------- */

type NoticeHandler = (notice: BrowserPageNotice, url: string) => void

/**
 * Each page's notice handlers, by its webContents id, behind one listener on the shell. A page's
 * first address can be refused before the window knows the page's id, so a notice nobody takes
 * yet waits for its page (the newest few).
 */
const noticeHandlers = new Map<number, Set<NoticeHandler>>()
const untaken = new Map<number, [BrowserPageNotice, string]>()
const MOST_UNTAKEN = 8
let hearingNotices = false

function hearNotices(guest: number, handler: NoticeHandler): () => void {
  const handlers = noticeHandlers.get(guest) ?? new Set()
  handlers.add(handler)
  noticeHandlers.set(guest, handlers)
  const waiting = untaken.get(guest)
  untaken.delete(guest)
  if (waiting) handler(...waiting)
  return () => {
    handlers.delete(handler)
    if (!handlers.size) noticeHandlers.delete(guest)
  }
}

/** Calls `onNotice` with what the shell did with the page `guest` (its webContents id). */
export function useBrowserPageNotice(guest: number | null, onNotice: NoticeHandler) {
  const latest = useRef(onNotice)
  useEffect(() => {
    latest.current = onNotice
  })
  useEffect(() => {
    // Heard from the first Browser on, for the window's life: before a page's id is known.
    const hear = browserShell().onBrowserPageNotice
    if (hearingNotices || !hear) return
    hearingNotices = true
    hear((from, notice, url) => {
      const handlers = noticeHandlers.get(from)
      for (const one of handlers ?? []) one(notice, url)
      if (handlers) return
      untaken.set(from, [notice, url])
      if (untaken.size > MOST_UNTAKEN) untaken.delete(untaken.keys().next().value!)
    })
  }, [])
  useEffect(() => {
    if (guest === null) return
    return hearNotices(guest, (notice, url) => latest.current(notice, url))
  }, [guest])
}

export type PageAct = { label: string; onClick: () => void }
export type PageWords = {
  words: string
  /** The whole address the words are about, for the tooltip. */
  about?: string
  /** What can be done about it; `other` stands before it. */
  act?: PageAct | undefined
  other?: PageAct
}

/**
 * A line under the address about the page on screen, with what can be done: the agent's bar
 * (panel/AgentBar.tsx) with other words. It folds in and out, keeping its words while it goes.
 */
export function PageBar({ says }: { says: PageWords | null }) {
  const [last, setLast] = useState(says)
  if (says && says !== last) setLast(says)
  const { words, about, act, other }: PageWords = says ?? last ?? { words: '' }
  return (
    <div
      className="yl-acc f-browser-agent"
      data-page=""
      data-open={!!says || undefined}
      inert={!says}
    >
      <div className="yl-acc__inner">
        <div className="f-browser-agent__bar" role="status">
          <span className="f-browser-agent__mark">
            <BrowserIcon size={14} />
          </span>
          <span key={words} className="f-browser-agent__words yl-arrive" title={about}>
            {words}
          </span>
          {[other, act].map(
            (one) =>
              one && (
                <button
                  key={one.label}
                  className="yl-textbtn f-browser-agent__stop yl-arrive"
                  onClick={one.onClick}
                >
                  {one.label}
                </button>
              ),
          )}
        </div>
      </div>
    </div>
  )
}

/* ---------- Full screen ---------- */

/** How long the way out of full screen is said. */
const FULL_SAID_MS = 4_000
/** Its way out (desktop.css, .yl-dd[data-closing]). */
const FULL_OUT_MS = 100

/** Says how to leave full screen when the page fills the window, over the page. */
export function FullScreenNote({ view }: { view: RefObject<HTMLElement | null> }) {
  const note = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(false)
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    let timer = 0
    const onChange = () => {
      clearTimeout(timer)
      const full =
        document.fullscreenElement !== null && document.fullscreenElement === view.current
      setShown(full)
      setLeaving(false)
      note.current?.togglePopover(full)
      if (full)
        timer = window.setTimeout(() => {
          setLeaving(true)
          timer = window.setTimeout(() => {
            setShown(false)
            setLeaving(false)
            note.current?.togglePopover(false)
          }, FULL_OUT_MS)
        }, FULL_SAID_MS)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('fullscreenchange', onChange)
    }
  }, [view])
  return (
    <div
      ref={note}
      popover="manual"
      className={shown ? 'yl-dd yl-zoom f-bpage-full' : 'yl-zoom f-bpage-full'}
      data-no-escape=""
      data-closing={leaving || undefined}
      role="status"
    >
      <div className="yl-dd__card yl-zoom__card">
        <span className="f-bpage-full__words">Press Esc to leave full screen</span>
      </div>
    </div>
  )
}

/* ---------- Zoom ---------- */

/**
 * The app window's own zoom. A page in the Browser starts at it (Electron's <webview> follows
 * its window's zoom), so that level reads as 100 % and the steps are taken from it.
 */
export function appZoom(): number {
  const factor = (
    globalThis as { yolren?: { zoom?: { get?: () => number } } }
  ).yolren?.zoom?.get?.()
  return typeof factor === 'number' && Number.isFinite(factor) && factor > 0 ? factor : 1
}

/**
 * Zoom is kept per site for every Browser at once (the session has it): the window's Browsers,
 * each to read its page's level again once one of them changed it (`zoomChanged`).
 */
const zoomReaders = new Set<() => void>()
export const zoomChanged = () => {
  for (const read of zoomReaders) read()
}

/** Calls `read` when any Browser of the window changed its zoom. */
export function useZoomChange(read: () => void) {
  const latest = useRef(read)
  useEffect(() => {
    latest.current = read
  })
  useEffect(() => {
    const call = () => latest.current()
    zoomReaders.add(call)
    return () => void zoomReaders.delete(call)
  }, [])
}

/** A browser's zoom steps. */
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]

export function nextZoom(current: number, key: 'zoomIn' | 'zoomOut' | 'zoomReset'): number {
  if (key === 'zoomReset') return 1
  if (key === 'zoomIn') return ZOOM_STEPS.find((step) => step > current + 0.001) ?? 5
  return [...ZOOM_STEPS].reverse().find((step) => step < current - 0.001) ?? 0.25
}

/** The page's zoom while it isn't 100 %; a click puts it back. */
export function ZoomLevel({ factor, onReset }: { factor: number; onReset: () => void }) {
  if (Math.abs(factor - 1) < 0.005) return null
  return (
    <button
      type="button"
      className="f-bpage-zoom"
      aria-label={`Zoom ${Math.round(factor * 100)} %, reset to 100 %`}
      onClick={onReset}
    >
      {Math.round(factor * 100)} %
    </button>
  )
}

/* ---------- Find in page ---------- */

export function FindBar({
  view,
  open,
  ask,
  onClose,
}: {
  view: RefObject<PageView | null>
  open: boolean
  /** Changes each time find is asked for again, to bring the field back into focus. */
  ask: number
  onClose: () => void
}) {
  const field = useRef<HTMLInputElement>(null)
  const [text, setText] = useState('')
  const [found, setFound] = useState<{ at: number; of: number } | null>(null)
  // A search is running in the page: Enter steps on in it. Without one the page answers no step.
  const running = useRef(false)

  useEffect(() => {
    if (!open) return
    field.current?.focus()
    field.current?.select()
    // Opened again with the last word still in the field.
    if (text && !running.current) search(text)
  }, [open, ask])

  useEffect(() => {
    const el = view.current
    if (!open || !el) return
    const onFound = (e: Event) => {
      const { activeMatchOrdinal, matches } = (e as FoundEvent).result
      if (typeof matches === 'number') setFound({ at: activeMatchOrdinal ?? 0, of: matches })
    }
    el.addEventListener('found-in-page', onFound)
    return () => el.removeEventListener('found-in-page', onFound)
  }, [open, view])

  const search = (value: string, forward = true, again = false) => {
    const el = view.current
    if (!el) return
    if (!value) {
      el.stopFindInPage('clearSelection')
      running.current = false
      setFound(null)
      return
    }
    el.findInPage(value, { forward, findNext: !again || !running.current })
    running.current = true
  }

  const close = () => {
    view.current?.stopFindInPage('keepSelection')
    running.current = false
    setFound(null)
    onClose()
  }

  return (
    <div className="yl-acc f-bpage-find" data-open={open || undefined} inert={!open}>
      <div className="yl-acc__inner">
        <div className="f-bpage-find__row">
          <div className="yl-find" role="search">
            <div className="yl-find__in">
              <span className="yl-find__icon">
                <SearchIcon />
              </span>
              <div className="yl-find__rest">
                <input
                  ref={field}
                  className="yl-find__field"
                  value={text}
                  placeholder="Find in page"
                  aria-label={`Find in page (${FIND_KEYS})`}
                  spellCheck={false}
                  onChange={(e) => {
                    setText(e.target.value)
                    search(e.target.value)
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      close()
                    } else if (e.key === 'Enter') {
                      e.preventDefault()
                      search(text, !e.shiftKey, true)
                    }
                  }}
                />
                <span
                  className="yl-find__count"
                  aria-live="polite"
                  data-none={(text && found?.of === 0) || undefined}
                >
                  {text &&
                    found &&
                    (found.of === 0 ? (
                      'None'
                    ) : (
                      <>
                        {found.at}
                        <span className="yl-find__of">/{found.of}</span>
                      </>
                    ))}
                </span>
                <button
                  className="yl-find__btn yl-hov"
                  aria-label="Previous match"
                  disabled={!found?.of}
                  onClick={() => search(text, false, true)}
                >
                  <ChevronIcon size={14} className="yl-find__up" />
                </button>
                <button
                  className="yl-find__btn yl-hov"
                  aria-label="Next match"
                  disabled={!found?.of}
                  onClick={() => search(text, true, true)}
                >
                  <ChevronIcon size={14} />
                </button>
                <span className="yl-find__sep" aria-hidden />
                <button className="yl-find__btn yl-hov" aria-label="Close" onClick={close}>
                  <CloseIcon size={14} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ---------- Downloads ---------- */

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function downloadStatus(download: BrowserDownload): string {
  switch (download.state) {
    case 'completed':
      return `Done · ${size(download.received)}`
    case 'cancelled':
      return 'Cancelled'
    case 'interrupted':
      return 'Failed'
    default:
      return download.total > 0
        ? `${size(download.received)} of ${size(download.total)}`
        : size(download.received)
  }
}

/** The window's downloads from Browser pages, at the foot of the Browser. */
export function Downloads() {
  const list = useBrowserDownloads()
  if (list.length === 0) return null
  return (
    <ul className="f-bpage-downloads" aria-label="Downloads">
      {downloadsShown(list).map((download) => {
        const running = download.state === 'progressing'
        const share =
          running && download.total > 0 ? Math.min(1, download.received / download.total) : null
        return (
          <li key={download.id} className="f-bpage-download" data-state={download.state}>
            <span className="f-bpage-download__icon">
              <FileIcon />
            </span>
            <span className="f-bpage-download__words">
              <span className="f-bpage-download__name" title={download.name}>
                {download.name}
              </span>
              <span className="f-bpage-download__status">{downloadStatus(download)}</span>
            </span>
            {share !== null && (
              <span
                className="f-bpage-download__meter"
                role="progressbar"
                aria-valuenow={Math.round(share * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
                style={{ ['--share' as string]: share }}
              />
            )}
            {running ? (
              <button
                className="yl-textbtn f-bpage-download__act"
                onClick={() => downloadAction(download.id, 'cancel')}
              >
                Cancel
              </button>
            ) : download.state === 'completed' ? (
              <button
                className="yl-textbtn f-bpage-download__act"
                onClick={() => downloadAction(download.id, 'show')}
              >
                {SHOW_IN}
              </button>
            ) : null}
            {!running && (
              <Tool label="Remove from list" onClick={() => dismissDownload(download.id)}>
                <CloseIcon size={14} />
              </Tool>
            )}
          </li>
        )
      })}
    </ul>
  )
}
