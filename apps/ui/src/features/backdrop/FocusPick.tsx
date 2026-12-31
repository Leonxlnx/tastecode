/**
 * What stays in view of the background picture: all of it in small, with the part the window shows
 * lit. Dragged with the pointer, or moved with the arrow keys as two sliders a screen reader knows.
 */
import { useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { useWindowShape } from '../looks/Mini'
import { drawnOn, partOf, placed, stageOf, type Point } from './place'
import { screenSize, setBackdrop, type Backdrop } from './store'

const percent = (share: number) => `${Math.round(share * 1000) / 10}%`
const within = (value: number) => Math.min(1, Math.max(0, value))
const AXES = [
  { axis: 'x', label: 'Left to right' },
  { axis: 'y', label: 'Up and down' },
] as const

/** The part of the picture the window shows, and which way it can go. */
function useSeen(backdrop: Backdrop) {
  const window = useWindowShape()
  const drawn = drawnOn(stageOf(window, screenSize()), backdrop.size)
  const part = partOf(drawn, window, placed(drawn, window, backdrop.focus))
  /** How far each side can go: a window as wide as the picture shows all of it. */
  const room = { x: 1 - part.width, y: 1 - part.height }
  return { part, room, free: { x: room.x > 0.005, y: room.y > 0.005 } }
}

/** What can be done with it: nothing to drag where the window shows the whole picture. */
export function FocusSaid({ backdrop }: { backdrop: Backdrop }) {
  const { free } = useSeen(backdrop)
  return free.x || free.y ? 'Drag to choose what stays in view' : 'All of it is in view'
}

export function FocusPick({ backdrop, src }: { backdrop: Backdrop; src: string }) {
  const { part, room, free } = useSeen(backdrop)
  const box = useRef<HTMLDivElement>(null)
  const from = useRef<{ pointer: Point; middle: Point } | null>(null)
  const [dragging, setDragging] = useState(false)
  const middle = { x: part.left + part.width / 2, y: part.top + part.height / 2 }

  /** From the middle that is wanted to one the window can have, so a drag back moves at once. */
  const put = (to: Point) => {
    const near = (axis: 'x' | 'y', size: number) =>
      free[axis] ? Math.min(1 - size / 2, Math.max(size / 2, to[axis])) : backdrop.focus[axis]
    setBackdrop({ focus: { x: near('x', part.width), y: near('y', part.height) } })
  }
  const at = (e: PointerEvent): Point => {
    const place = box.current!.getBoundingClientRect()
    return {
      x: within((e.clientX - place.left) / place.width),
      y: within((e.clientY - place.top) / place.height),
    }
  }
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (!free.x && !free.y)) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const pointer = at(e)
    const inside =
      Math.abs(pointer.x - middle.x) <= part.width / 2 &&
      Math.abs(pointer.y - middle.y) <= part.height / 2
    // Taken where it is, or brought to where somebody pressed beside it.
    if (!inside) put(pointer)
    from.current = { pointer, middle: inside ? middle : pointer }
    setDragging(true)
    box.current?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus()
  }
  const move = (e: PointerEvent) => {
    const start = from.current
    if (!start) return
    const pointer = at(e)
    put({
      x: start.middle.x + pointer.x - start.pointer.x,
      y: start.middle.y + pointer.y - start.pointer.y,
    })
  }
  const end = () => {
    from.current = null
    setDragging(false)
  }

  return (
    <div
      ref={box}
      className="f-focus"
      role="group"
      aria-label="What stays in view"
      data-free={free.x || free.y || undefined}
      data-dragging={dragging || undefined}
      style={{ '--ratio': backdrop.size.width / backdrop.size.height } as CSSProperties}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <img src={src} alt="" draggable={false} />
      <i
        className="f-focus__part"
        style={{
          left: percent(part.left),
          top: percent(part.top),
          width: percent(part.width),
          height: percent(part.height),
        }}
      />
      {AXES.map(({ axis, label }) => (
        <input
          key={axis}
          type="range"
          className="yl-sr"
          aria-label={label}
          min={0}
          max={100}
          disabled={!free[axis]}
          value={Math.round(((axis === 'x' ? part.left : part.top) / (room[axis] || 1)) * 100)}
          onChange={(e) => {
            const share = (Number(e.currentTarget.value) / 100) * room[axis]
            const size = axis === 'x' ? part.width : part.height
            put({ ...middle, [axis]: share + size / 2 })
          }}
        />
      ))}
    </div>
  )
}
