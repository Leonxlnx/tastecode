/**
 * A picture, large: the one viewer for every picture that opens, whether it is in the message
 * box, in a message of yours, waiting in the queue, or in a reply. A sheet over the whole window
 * (a smaller one for a small picture); on it the picture, as large as fits, with its name on its
 * left edge and Copy, Download and Close on its right one.
 *
 * It is there at once, whole. The picture is read, measured and decoded while it is pointed at
 * (`readyPicture`), and nothing of it is drawn before its size is known: drawn first and measured
 * after, the sheet stood there empty for a frame and jumped (27 Dec). It opens as the button goes
 * down (`opensOnPress`). Only its leaving is drawn.
 *
 * Pressing the picture shows it at its own size and pressing it again fits it; a pinch zooms
 * where the pointer is, dragging moves it, and the keys are + − 0. Escape or a press beside the
 * picture closes it.
 *
 * Styles: styles/features/viewer.css.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { copyImage } from './clipboard'
import { CrossIcon } from './features/composer/icons'
import { CopyError, useImageMenu } from './ImageMenu'
import { CopyIcon, DownloadIcon, RunningIcon } from './icons'
import { CheckIcon } from './pages/NavIcons'
import { Tip } from './Tip'
import './styles/features/viewer.css'

type Size = { w: number; h: number }

/** How long it takes to leave. */
const EXIT_MS = 100
/** Waiting longer than this, the sheet says so. */
const SLOW_MS = 160
/** How long Copy says that it has. */
const COPIED_MS = 1400
/** The window left round the sheet; on macOS its buttons sit in the part above. */
const INSET = 32
const INSET_NARROW = 12
const NARROW = 720
/** The sheet left round the picture, and the row over it (viewer.css has the same two). */
const PAD = 20
const HEAD = 48
/** The row needs this much for a name and its buttons, however narrow the picture. */
const HEAD_MIN = 360
/** A picture that takes less than this part of the height has a sheet of its own size, at least
    this large: a small icon stood lost in the middle of the whole window's. */
const LOW = 0.5
const OWN_MIN = { w: 480, h: 320 }
const ZOOM_STEP = 0.25
/** A press that moves further than this drags the picture. */
const DRAG = 4
/** How many pictures are kept decoded. */
const KEEP = 8

const sizes = new Map<string, Size>()
/** Held, so that the same address is drawn from memory in the frame it is asked for. */
const held = new Map<string, HTMLImageElement>()

/** Reads, measures and decodes a picture that is likely to be opened next. */
export async function readyPicture(url: string): Promise<void> {
  const image = held.get(url) ?? new Image()
  if (typeof image.decode !== 'function') return
  held.delete(url)
  held.set(url, image)
  for (const old of held.keys()) {
    if (held.size <= KEEP) break
    held.delete(old)
    sizes.delete(old)
  }
  if (!image.src) image.src = url
  await image.decode().catch(() => undefined)
  if (image.naturalWidth > 0 && held.get(url) === image)
    sizes.set(url, { w: image.naturalWidth, h: image.naturalHeight })
}

/** For what opens a picture: at once as the mouse goes down on it, else as any button does. */
export const opensOnPress = (open: () => void) => ({
  onPointerDown: (e: ReactPointerEvent) => {
    if (e.pointerType === 'mouse' && e.button === 0 && !e.ctrlKey) open()
  },
  // The keys are the viewer's by now, and go back to where they were, not to what was pressed.
  // It also keeps macOS from selecting the picture.
  onMouseDown: (e: ReactMouseEvent) => e.preventDefault(),
  onClick: open,
})

/** Whether a picture is open; one opened while the last is still leaving is not taken along. */
export function useOpened() {
  const [at, setAt] = useState(0)
  return {
    at,
    open: () => setAt((now) => now + 1),
    close: () => setAt((now) => (now === at ? 0 : now)),
  }
}

function roomNow() {
  const inset = window.innerWidth < NARROW ? INSET_NARROW : INSET
  return {
    // The narrow sheet still leaves the window's own buttons their row.
    top: INSET,
    side: inset,
    w: Math.max(120, window.innerWidth - 2 * inset - 2 * PAD - 1),
    h: Math.max(120, window.innerHeight - INSET - inset - HEAD - PAD - 1),
  }
}

function save(url: string, file: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = file
  link.click()
}

/** One of the row's buttons: the panel's tool button (`Tool`), without the workspace it comes with. */
function Action({
  label,
  keys,
  onClick,
  children,
}: {
  label: string
  keys?: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button className="nd-top__icon yl-tool" aria-label={label} onClick={onClick}>
      {children}
      <Tip label={label} {...(keys ? { keys } : {})} end />
    </button>
  )
}

/**
 * `src`: the picture, or null while there is nothing to show; `waiting`: it is still being read.
 * `name`: what it's called; `file`: what Download saves it as. `preview`: `src` is only a small
 * copy, standing in until the picture itself is here: it is drawn as large as that will be.
 */
export function PictureViewer({
  src,
  name,
  file = name,
  waiting = false,
  preview = false,
  onClose,
}: {
  src: string | null
  name: string
  file?: string
  waiting?: boolean
  preview?: boolean
  onClose: () => void
}) {
  const [closing, setClosing] = useState(false)
  const [slow, setSlow] = useState(false)
  const [copied, setCopied] = useState(false)
  const [refused, setRefused] = useState(false)
  const [broken, setBroken] = useState<string | null>(null)
  const [measured, setMeasured] = useState<{ url: string; size: Size } | null>(null)
  const [zoom, setZoom] = useState(1)
  const [room, setRoom] = useState(roomNow)
  const sheet = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const view = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const leaves = useRef(0)
  /** The spot of the picture that stays where it is as the zoom changes. */
  const hold = useRef<{ x: number; y: number; fx: number; fy: number } | null>(null)
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const imageMenu = useImageMenu()

  const failed = src ? broken === src : !waiting
  const size = src ? (sizes.get(src) ?? (measured?.url === src ? measured.size : null)) : null
  // A small copy says what shape the picture has, not how large it is: larger than the window,
  // nearly always.
  const grown = preview && size ? 32 : 1
  const fit = size ? Math.min(1, room.w / (size.w * grown), room.h / (size.h * grown)) * grown : 1
  const shown = size && {
    w: Math.max(1, Math.round(size.w * fit * zoom)),
    h: Math.max(1, Math.round(size.h * fit * zoom)),
  }
  const settled = Boolean(shown) || failed
  const most = Math.max(4, 2 / fit)
  /** Its own size; one that is shown at about that already, twice as large. */
  const near = 1 / fit > 1.25 ? 1 / fit : 2
  const viewed = shown && { w: Math.min(shown.w, room.w), h: Math.min(shown.h, room.h) }
  // Decided as it opens, so a zoom doesn't switch from one to the other.
  const own = size && viewed && size.h * fit < room.h * LOW
  const sheetSize = own && {
    width: Math.min(room.w + 2 * PAD + 1, Math.max(OWN_MIN.w, viewed.w + 2 * PAD + 1)),
    height: Math.min(room.h + HEAD + PAD + 1, Math.max(OWN_MIN.h, viewed.h + HEAD + PAD + 1)),
  }

  // Here already, but not measured before: measured now, still ahead of the first frame.
  useLayoutEffect(() => {
    const img = picture.current
    if (!src || size || !img?.complete || !img.naturalWidth) return
    setMeasured({ url: src, size: { w: img.naturalWidth, h: img.naturalHeight } })
  }, [src, size])

  useEffect(() => {
    if (settled) return
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS)
    return () => clearTimeout(timer)
  }, [settled])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    const resize = () => setRoom(roomNow())
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  // The keys go to the sheet; where they were comes back when it closes.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    sheet.current?.focus({ preventScroll: true })
    return () => {
      clearTimeout(leaves.current)
      before?.focus({ preventScroll: true })
    }
  }, [])

  const close = () => {
    if (closing) return
    setClosing(true)
    leaves.current = window.setTimeout(onClose, EXIT_MS)
  }

  /** `at`: the point in the window that keeps its place; the middle without one. */
  const zoomTo = (next: number, at?: { x: number; y: number }) => {
    const box = picture.current?.getBoundingClientRect()
    const part = view.current?.getBoundingClientRect()
    if (box?.width && part) {
      const x = at?.x ?? part.left + part.width / 2
      const y = at?.y ?? part.top + part.height / 2
      hold.current = { x, y, fx: (x - box.left) / box.width, fy: (y - box.top) / box.height }
    }
    setZoom(Math.min(most, Math.max(1, Math.round(next * 100) / 100)))
  }
  const step = (by: number) => zoomTo(zoom + by * Math.max(1, Math.floor(zoom / 2)))

  useLayoutEffect(() => {
    const spot = hold.current
    const el = view.current
    const box = picture.current?.getBoundingClientRect()
    hold.current = null
    if (!spot || !el || !box) return
    el.scrollLeft += box.left + spot.fx * box.width - spot.x
    el.scrollTop += box.top + spot.fy * box.height - spot.y
  }, [zoom])

  // A pinch on a trackpad arrives as a wheel with Control held. Not through React, which
  // listens for wheels without a say in what they do.
  useEffect(() => {
    const el = view.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      zoomTo(zoom * Math.exp(-e.deltaY / 100), { x: e.clientX, y: e.clientY })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  })

  // On the window: the keys are the viewer's wherever the focus went.
  useEffect(() => {
    if (imageMenu.open || closing) return
    const key = (e: KeyboardEvent) => {
      if (e.isComposing) return
      if (e.key === 'Escape') close()
      else if (e.key === 'Tab') {
        const stops = [...(sheet.current?.querySelectorAll('button') ?? [])]
        const at = document.activeElement
        const inside = stops.findIndex((one) => one === at)
        if (e.shiftKey ? inside > 0 : inside >= 0 && inside < stops.length - 1) return
        stops.at(e.shiftKey ? -1 : 0)?.focus()
      } else if (e.metaKey || e.ctrlKey || e.altKey || !src) return
      else if (e.key === '+' || e.key === '=') step(ZOOM_STEP)
      else if (e.key === '-' || e.key === '_') step(-ZOOM_STEP)
      else if (e.key === '0') zoomTo(1)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })

  return createPortal(
    <>
      <div
        className="f-viewer__scrim"
        data-closing={closing || undefined}
        onPointerDown={(e) => {
          if (e.button === 0 && !e.ctrlKey && !imageMenu.open) close()
        }}
      />
      <div
        ref={sheet}
        className="yl-dd f-viewer"
        role="dialog"
        aria-modal
        aria-label={name}
        tabIndex={-1}
        {...(src && imageMenu.menuOn(src))}
        data-closing={closing || undefined}
        data-own={own || undefined}
        style={{ inset: `${room.top}px ${room.side}px ${room.side}px`, ...sheetSize }}
        onPointerDown={(e) => {
          const beside = e.target === e.currentTarget || e.target === frame.current
          if (beside && e.button === 0 && !e.ctrlKey && !imageMenu.open) close()
        }}
      >
        <div
          ref={frame}
          className="f-viewer__frame"
          data-wait={!settled || undefined}
          style={{
            width: sheetSize
              ? sheetSize.width - 2 * PAD - 1
              : Math.min(room.w, Math.max(HEAD_MIN, viewed?.w ?? 0)),
          }}
        >
          <div className="f-viewer__head">
            <span className="f-viewer__name" title={name}>
              {name}
            </span>
            {zoom !== 1 && (
              <button
                className="f-viewer__zoom yl-hov yl-tipped"
                aria-label="Fit to window"
                onClick={() => zoomTo(1)}
              >
                <output>{Math.round((zoom * fit * 100) / grown)}%</output>
                <Tip label="Fit to window" keys="0" end />
              </button>
            )}
            {src && !failed && (
              <>
                <Action
                  label={copied ? 'Copied' : 'Copy image'}
                  onClick={() =>
                    void copyImage(src).then(
                      () => setCopied(true),
                      () => setRefused(true),
                    )
                  }
                >
                  <span className="f-viewer__mark" key={String(copied)}>
                    {copied ? <CheckIcon size={16} /> : <CopyIcon />}
                  </span>
                </Action>
                <Action label="Download" onClick={() => save(src, file)}>
                  <DownloadIcon />
                </Action>
              </>
            )}
            <Action label="Close" keys="Esc" onClick={close}>
              <CrossIcon />
            </Action>
          </div>
          {src && !failed ? (
            <div
              ref={view}
              className="f-viewer__view"
              data-zoomed={zoom > 1 || undefined}
              style={viewed ? { width: viewed.w, height: viewed.h } : { width: 0, height: 0 }}
            >
              <img
                ref={picture}
                src={src}
                alt={name}
                // With the frame it is in, never a frame later.
                decoding="sync"
                draggable={false}
                style={shown ? { width: shown.w, height: shown.h } : { visibility: 'hidden' }}
                onLoad={(e) => {
                  const { naturalWidth: w, naturalHeight: h } = e.currentTarget
                  if (w > 0) setMeasured({ url: src, size: { w, h } })
                }}
                onError={() => setBroken(src)}
                onPointerDown={(e) => {
                  if (e.button !== 0 || e.ctrlKey) return
                  drag.current = { x: e.clientX, y: e.clientY, moved: false }
                  if (zoom > 1) e.currentTarget.setPointerCapture(e.pointerId)
                }}
                onPointerMove={(e) => {
                  const from = drag.current
                  const el = view.current
                  if (!from || !el || !(e.buttons & 1)) return
                  const x = e.clientX - from.x
                  const y = e.clientY - from.y
                  if (!from.moved && Math.hypot(x, y) < DRAG) return
                  drag.current = { x: e.clientX, y: e.clientY, moved: true }
                  el.scrollLeft -= x
                  el.scrollTop -= y
                }}
                onClick={(e) => {
                  const moved = drag.current?.moved
                  drag.current = null
                  if (moved || imageMenu.open) return
                  zoomTo(zoom > 1 ? 1 : near, { x: e.clientX, y: e.clientY })
                }}
              />
            </div>
          ) : (
            failed && <p className="f-viewer__note">It couldn’t be opened.</p>
          )}
        </div>
        {slow && !settled && (
          <p className="f-viewer__note" data-over aria-live="polite">
            <RunningIcon kind="chase" />
            Opening the picture…
          </p>
        )}
      </div>
      {imageMenu.menu}
      {refused && <CopyError dismiss={setRefused} />}
    </>,
    document.querySelector('.nd') ?? document.body,
  )
}
