import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'

const STAGE = 248
const OUT = 256
const STEPS = [1, 1.25, 1.5, 2, 2.5, 3, 4]
const NUDGE = 8
const EXIT_MS = 100
const FILE_MOST = 40_000_000

type Shot = { url: string; width: number; height: number; image: HTMLImageElement }
type Pan = { x: number; y: number }

const scaleOf = (shot: Shot, zoom: number) => (STAGE / Math.min(shot.width, shot.height)) * zoom

function clamp(shot: Shot, zoom: number, pan: Pan): Pan {
  const k = scaleOf(shot, zoom)
  const room = { x: (shot.width * k - STAGE) / 2, y: (shot.height * k - STAGE) / 2 }
  return {
    x: Math.max(-room.x, Math.min(room.x, pan.x)),
    y: Math.max(-room.y, Math.min(room.y, pan.y)),
  }
}

function render(shot: Shot, zoom: number, pan: Pan): string {
  const k = scaleOf(shot, zoom)
  const side = STAGE / k
  const left = shot.width / 2 - (STAGE / 2 + pan.x) / k
  const top = shot.height / 2 - (STAGE / 2 + pan.y) / k
  const canvas = document.createElement('canvas')
  canvas.width = OUT
  canvas.height = OUT
  const context = canvas.getContext('2d')
  if (!context) return ''
  context.imageSmoothingQuality = 'high'
  context.drawImage(shot.image, left, top, side, side, 0, 0, OUT, OUT)
  const webp = canvas.toDataURL('image/webp', 0.9)
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png')
}

export const isPicture = (file: File) =>
  /^image\/(png|jpe?g|webp|gif|avif|bmp)$/.test(file.type) && file.size <= FILE_MOST

export function PictureCrop({
  file,
  onUse,
  onClose,
}: {
  file: File
  onUse: (picture: string) => void
  onClose: () => void
}) {
  const [shot, setShot] = useState<Shot | null>(null)
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<Pan>({ x: 0, y: 0 })
  const [closing, setClosing] = useState(false)
  const [dragging, setDragging] = useState(false)
  const sheet = useRef<HTMLDivElement>(null)
  const grab = useRef<{ x: number; y: number; from: Pan } | null>(null)

  useEffect(() => {
    let live = true
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.src = url
    image
      .decode()
      .then(() => {
        if (!live) return
        if (!image.naturalWidth || !image.naturalHeight) return setFailed(true)
        setShot({ url, width: image.naturalWidth, height: image.naturalHeight, image })
      })
      .catch(() => live && setFailed(true))
    return () => {
      live = false
      URL.revokeObjectURL(url)
    }
  }, [file])

  useEffect(() => {
    const timer = setTimeout(() => sheet.current?.focus({ preventScroll: true }), 20)
    return () => clearTimeout(timer)
  }, [])

  const close = () => {
    if (closing) return
    setClosing(true)
    setTimeout(onClose, EXIT_MS)
  }

  const use = () => {
    if (!shot || closing) return
    const picture = render(shot, zoom, pan)
    if (picture) onUse(picture)
    close()
  }

  const zoomTo = (next: number) => {
    if (!shot) return
    const to = Math.max(STEPS[0]!, Math.min(STEPS[STEPS.length - 1]!, next))
    setPan(clamp(shot, to, { x: (pan.x * to) / zoom, y: (pan.y * to) / zoom }))
    setZoom(to)
  }
  const step = (by: 1 | -1) => {
    const at = STEPS.findIndex((one) => one >= zoom - 0.001)
    const next = by > 0 ? STEPS.find((one) => one > zoom + 0.001) : STEPS[Math.max(0, at - 1)]
    zoomTo(next ?? zoom)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    let handled = true
    if (e.key === 'Escape') close()
    else if (e.key === 'Enter' && target.tagName !== 'BUTTON') use()
    else if (e.key === '+' || e.key === '=') step(1)
    else if (e.key === '-') step(-1)
    else if (e.key === '0') zoomTo(1)
    else if (e.key.startsWith('Arrow') && shot) {
      const x = e.key === 'ArrowLeft' ? NUDGE : e.key === 'ArrowRight' ? -NUDGE : 0
      const y = e.key === 'ArrowUp' ? NUDGE : e.key === 'ArrowDown' ? -NUDGE : 0
      setPan(clamp(shot, zoom, { x: pan.x + x, y: pan.y + y }))
    } else handled = false
    if (!handled) return
    e.preventDefault()
    e.stopPropagation()
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !shot) return
    e.currentTarget.setPointerCapture(e.pointerId)
    grab.current = { x: e.clientX, y: e.clientY, from: pan }
    setDragging(true)
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const held = grab.current
    if (!held || !shot) return
    setPan(
      clamp(shot, zoom, {
        x: held.from.x + e.clientX - held.x,
        y: held.from.y + e.clientY - held.y,
      }),
    )
  }
  const onPointerUp = () => {
    grab.current = null
    setDragging(false)
  }

  const k = shot ? scaleOf(shot, zoom) : 1

  return createPortal(
    <>
      <div className="yl-np__scrim" data-closing={closing || undefined} onPointerDown={close} />
      <div
        ref={sheet}
        className="yl-dd yl-np yl-crop"
        role="dialog"
        aria-modal
        aria-label="Profile picture"
        tabIndex={-1}
        data-closing={closing || undefined}
        onKeyDown={onKeyDown}
      >
        <div className="yl-dd__card yl-crop__card">
          <div
            className="yl-crop__stage"
            data-dragging={dragging || undefined}
            data-ready={shot ? '' : undefined}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={() => {
              if (!shot) return
              setZoom(1)
              setPan({ x: 0, y: 0 })
            }}
          >
            {shot && (
              <img
                src={shot.url}
                alt=""
                draggable={false}
                style={{
                  width: shot.width * k,
                  height: shot.height * k,
                  translate: `calc(-50% + ${pan.x}px) calc(-50% + ${pan.y}px)`,
                }}
              />
            )}
            {failed && (
              <p className="yl-crop__failed yl-arrive">That picture couldn’t be opened.</p>
            )}
          </div>
          <div className="yl-crop__zoom">
            <button
              type="button"
              className="yl-zoom__btn yl-hov"
              aria-label="Smaller"
              disabled={!shot || zoom <= STEPS[0]!}
              onClick={() => step(-1)}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                <path d="M2.5 6h7" />
              </svg>
            </button>
            <span className="yl-zoom__level" aria-live="polite">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              className="yl-zoom__btn yl-hov"
              aria-label="Larger"
              disabled={!shot || zoom >= STEPS[STEPS.length - 1]!}
              onClick={() => step(1)}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                <path d="M2.5 6h7M6 2.5v7" />
              </svg>
            </button>
          </div>
        </div>
        <div className="yl-np__foot">
          <span
            key={shot ? 'shot' : failed ? 'failed' : 'opening'}
            className="yl-crop__hint yl-arrive"
          >
            {shot ? 'Drag to move it' : failed ? '' : 'Opening…'}
          </span>
          <button type="button" className="yl-np__btn yl-np__cancel" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="yl-np__go"
            data-ready={shot ? '' : undefined}
            disabled={!shot}
            onClick={use}
          >
            Use picture
          </button>
        </div>
      </div>
    </>,
    document.querySelector('.nd') ?? document.body,
  )
}
