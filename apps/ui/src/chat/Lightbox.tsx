/**
 * Pictures in a chat, large. A picture attached to a message of yours is a chip in its
 * bubble (Image 1, with a small preview); pressing it opens the picture over the window,
 * as the classic client's viewer did: fitted to the window, then larger or smaller in
 * steps (50% to 300%; the keys + − 0), saved with Download, closed with Escape or by
 * pressing beside it.
 *
 * The picture comes from TasteCode's server (`chat.image`, which reads it from the chat's
 * own messages: `attachments.read`), so a message from before this window opened has its
 * preview too, read once its chip comes into view. Where there's no server (a plain
 * browser) only the small preview made as it was sent is there to show. A few pictures are
 * kept, so opening one again is at once.
 *
 * Styles: styles/features/code.css (his scrim, his sheet, his Files tool's checks).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { host, request } from '../host'
import { PlusIcon, RunningIcon } from '../icons'
import { useImageMenu } from '../ImageMenu'
import { Tip } from '../Tip'
import { whenSeen } from './highlight'
import '../styles/features/code.css'

/** A picture in a message, as the chat holds it. */
export type Picture = { image: string; thumb?: string; path?: string }

const MIN_ZOOM = 0.5
const MAX_ZOOM = 3
const ZOOM_STEP = 0.25
/** How long the sheet takes to leave (his menus' and modal's exit). */
const EXIT_MS = 100
/** Room kept round the sheet, and what its card and tray take. */
const MARGIN = 48
const CHROME_W = 10
const CHROME_H = 52
/** Waiting longer than this, the sheet says so. */
const SLOW_MS = 160
/** How many pictures are kept. */
const KEEP = 24

/** Pictures read from the server, by chat, path, and (for messages) message id. */
const pictures = new Map<string, Promise<string | null>>()
/** The same once they came: drawn again at once (a turn of a long chat that comes back into
    the page, window.ts) instead of its name until the server answers. */
const came = new Map<string, string>()

const pictureKey = (chat: string, path: string, scope?: string) =>
  scope ? `${chat}\n${path}\0${scope}` : `${chat}\n${path}`

/** The message enclosing an element (`data-item`), so a later message showing a retaken
    screenshot at the same path reads the new file instead of reusing an earlier message's. */
export const pictureScope = (el: Element | null): string | undefined =>
  el?.closest('[data-item]')?.getAttribute('data-item') ?? undefined

/** A picture already read, or undefined. */
export const pictureNow = (chat: string, path: string, scope?: string) =>
  came.get(pictureKey(chat, path, scope))

/** A picture one of a chat's messages attached, in full, as a data URL; null if it can't be
    read (gone from the disk, or no server). */
export function pictureOf(chat: string, path: string, scope?: string): Promise<string | null> {
  const key = pictureKey(chat, path, scope)
  const kept = pictures.get(key)
  if (kept) return kept
  const asked = request((id) => ({ type: 'chat.image', id, chat, path }), 'chat.image').then(
    (answer) => answer.url ?? null,
  )
  pictures.set(key, asked)
  void asked.then((url) => {
    if (!url) pictures.delete(key)
    else if (pictures.get(key) === asked) came.set(key, url)
  })
  for (const old of pictures.keys()) {
    if (pictures.size <= KEEP) break
    pictures.delete(old)
    came.delete(old)
  }
  return asked
}

function MinusIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path
        d="M3.25 8h9.5"
        strokeWidth="1.7"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Saves a picture under its own name. */
function save(url: string, file: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = file
  link.click()
}

/** The room the window leaves a picture. */
const roomNow = () => ({
  w: Math.max(120, window.innerWidth - 2 * MARGIN - CHROME_W),
  h: Math.max(120, window.innerHeight - 2 * MARGIN - CHROME_H),
})

/**
 * The picture over the window. `file`: its file's name, which Download saves it as; `name`:
 * what it's called, if not that. `src`: what's there to show now (a preview, or the picture
 * itself); `chat` and `path`: where to read it in full, if that's still to come.
 */
export function Lightbox({
  file,
  name = file,
  src,
  chat,
  path,
  scope,
  onClose,
}: {
  file: string
  name?: string
  src: string | null
  chat?: string
  path?: string
  scope?: string
  onClose: () => void
}) {
  const reads = Boolean(chat && path)
  // One read already (its chip was pointed at) is there from the first frame.
  const read = reads ? pictureNow(chat!, path!, scope) : undefined
  const [url, setUrl] = useState(reads ? (read ?? null) : src)
  const [waiting, setWaiting] = useState(reads && !read)
  const [slow, setSlow] = useState(false)
  const [closing, setClosing] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [room, setRoom] = useState(roomNow)
  const sheet = useRef<HTMLDivElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const lastZoom = useRef(zoom)
  const imageMenu = useImageMenu()

  useEffect(() => {
    if (!chat || !path) return
    let alive = true
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS)
    void pictureOf(chat, path, scope)
      .catch(() => null)
      .then((full) => {
        if (!alive) return
        clearTimeout(timer)
        setUrl(full ?? src)
        setWaiting(false)
      })
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [chat, path, scope, src])

  useEffect(() => {
    const resize = () => setRoom(roomNow())
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  // The keys go to the sheet; where they were comes back when it closes.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    sheet.current?.focus()
    return () => before?.focus()
  }, [])

  // A step keeps the middle of what's in view where it was.
  useLayoutEffect(() => {
    const el = view.current
    const was = lastZoom.current
    lastZoom.current = zoom
    if (!el || was === zoom) return
    const by = zoom / was
    el.scrollLeft = (el.scrollLeft + el.clientWidth / 2) * by - el.clientWidth / 2
    el.scrollTop = (el.scrollTop + el.clientHeight / 2) * by - el.clientHeight / 2
  }, [zoom])

  // It leaves as his menus do, then is taken away.
  const close = () => {
    if (closing) return
    setClosing(true)
    window.setTimeout(onClose, EXIT_MS)
  }
  const step = (by: number) =>
    setZoom((now) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round((now + by) * 100) / 100)))

  // Fitted to the room (never larger than it is), then the zoom.
  const fit = natural ? Math.min(1, room.w / natural.w, room.h / natural.h) : 1
  const shown = natural ? { w: natural.w * fit * zoom, h: natural.h * fit * zoom } : null

  const target = document.querySelector('.nd') ?? document.body
  return createPortal(
    <>
      <div
        className="yl-np__scrim"
        data-closing={closing || undefined}
        onPointerDown={(e) => {
          if (e.button === 0 && !e.ctrlKey && !imageMenu.open) close()
        }}
      />
      <div
        ref={sheet}
        className="yl-dd f-code-lb"
        role="dialog"
        aria-modal
        aria-label={name}
        tabIndex={-1}
        {...(url && imageMenu.menuOn(url))}
        data-closing={closing || undefined}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            return close()
          }
          if (e.key === 'Tab') {
            // The keys stay in the sheet.
            const stops = [...(sheet.current?.querySelectorAll('button:not(:disabled)') ?? [])]
            const first = stops[0] as HTMLElement | undefined
            const last = stops.at(-1) as HTMLElement | undefined
            if (!first || !last) return e.preventDefault()
            const at = document.activeElement
            if (e.shiftKey && (at === first || at === sheet.current)) {
              e.preventDefault()
              last.focus()
            } else if (!e.shiftKey && at === last) {
              e.preventDefault()
              first.focus()
            }
            return
          }
          if (e.metaKey || e.ctrlKey || e.altKey || !url) return
          if (e.key === '+' || e.key === '=') step(ZOOM_STEP)
          else if (e.key === '-' || e.key === '_') step(-ZOOM_STEP)
          else if (e.key === '0') setZoom(1)
          else return
          e.preventDefault()
        }}
      >
        <div className="yl-dd__card f-code-lb__card">
          {url ? (
            <div
              ref={view}
              className="f-code-lb__view"
              style={
                shown
                  ? { width: Math.min(shown.w, room.w), height: Math.min(shown.h, room.h) }
                  : { maxWidth: room.w, maxHeight: room.h }
              }
            >
              <img
                src={url}
                alt={name}
                draggable={false}
                style={shown ? { width: shown.w, height: shown.h } : { visibility: 'hidden' }}
                onLoad={(e) =>
                  setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
                }
              />
            </div>
          ) : waiting ? (
            <p className="f-code-lb__wait" aria-live="polite">
              {slow && (
                <>
                  <RunningIcon kind="chase" />
                  Opening the picture…
                </>
              )}
            </p>
          ) : (
            <p className="f-code-lb__wait">It couldn’t be opened.</p>
          )}
        </div>
        <div className="yl-dd__tray f-code-lb__foot">
          <span className="f-code-lb__name">{name}</span>
          {url && (
            <>
              <button
                className="yl-set__btn f-code-lb__step yl-tipped"
                aria-label="Smaller"
                disabled={zoom <= MIN_ZOOM}
                onClick={() => step(-ZOOM_STEP)}
              >
                <MinusIcon size={14} />
                <Tip label="Smaller" keys="−" above />
              </button>
              <output className="f-code-lb__zoom" aria-live="polite">
                {Math.round(zoom * 100)}%
              </output>
              <button
                className="yl-set__btn f-code-lb__step yl-tipped"
                aria-label="Larger"
                disabled={zoom >= MAX_ZOOM}
                onClick={() => step(ZOOM_STEP)}
              >
                <PlusIcon size={14} />
                <Tip label="Larger" keys="+" above />
              </button>
              <button className="yl-set__btn" onClick={() => save(url, file)}>
                Download
              </button>
            </>
          )}
        </div>
      </div>
      {imageMenu.menu}
    </>,
    target,
  )
}

/**
 * A picture attached to a message of yours: his chip, pressed to open the picture. `chat`:
 * the chat it's in, for reading the picture from the server. With nothing to show (no
 * preview and no server to ask) it stays the plain chip it was.
 */
export function PictureChip({
  chat,
  picture,
  n,
}: {
  chat: string | undefined
  picture: Picture
  n: number
}) {
  const chip = useRef<HTMLButtonElement>(null)
  const imageMenu = useImageMenu()
  const [loaded, setLoaded] = useState<{
    chat: string | undefined
    path: string | undefined
    url: string | null
  }>({ chat, path: picture.path, url: null })
  const full = loaded.chat === chat && loaded.path === picture.path ? loaded.url : null
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<string | undefined>(undefined)
  const readable = Boolean(chat && picture.path && host.engine)

  // A message from before this window opened has no preview: its picture is read once its
  // chip comes into view.
  useEffect(() => {
    const el = chip.current
    if (!el || !readable || picture.thumb || !chat || !picture.path) return
    let alive = true
    const { path } = picture
    const item = pictureScope(el)
    const stop = whenSeen(el, () => {
      void pictureOf(chat, path, item).then((url) => {
        if (alive) setLoaded({ chat, path, url })
      })
    })
    return () => {
      alive = false
      stop()
    }
  }, [chat, picture, readable])

  /** Pointed at: read now, so that it is there once pressed. */
  const ahead = () => {
    if (readable && !full && chat && picture.path)
      void pictureOf(chat, picture.path, pictureScope(chip.current)).catch(() => null)
  }

  const preview = picture.thumb ?? full
  if (!preview && !readable)
    return (
      <span className="yl-msg__chip" title={picture.image}>
        Image {n}
      </span>
    )
  return (
    <>
      <button
        ref={chip}
        className="yl-msg__chip f-code-chip"
        title={picture.image}
        aria-haspopup="dialog"
        {...imageMenu.menuOn(async () => {
          if (!readable || full || !chat || !picture.path) return preview
          return (await pictureOf(chat, picture.path, pictureScope(chip.current))) ?? preview
        })}
        onPointerEnter={ahead}
        onFocus={ahead}
        onClick={() => {
          setScope(pictureScope(chip.current))
          setOpen(true)
        }}
      >
        {preview && <img src={preview} alt="" draggable={false} />}
        Image {n}
      </button>
      {imageMenu.menu}
      {open && (
        <Lightbox
          file={picture.image}
          src={full ?? picture.thumb ?? null}
          {...(readable && !full && chat && picture.path
            ? { chat, path: picture.path, ...(scope ? { scope } : {}) }
            : {})}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}
