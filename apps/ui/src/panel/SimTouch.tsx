import { useEffect, useRef } from 'react'
import { simulatorInput } from '../host'

const NAMED: Record<string, number> = {
  Enter: 0x28,
  Escape: 0x29,
  Backspace: 0x2a,
  Delete: 0x4c,
  ArrowRight: 0x4f,
  ArrowLeft: 0x50,
  ArrowDown: 0x51,
  ArrowUp: 0x52,
  Home: 0x4a,
  End: 0x4d,
  PageUp: 0x4b,
  PageDown: 0x4e,
}
const SHIFT = 1
const CONTROL = 2
const OPTION = 4
const COMMAND = 8
const DEVICE_COMMANDS = 'acxz'

const WHEEL_REST_MS = 140
const WHEEL_EDGE = 0.02
const WHEEL_LEAST = 0.03

const EDGE_PX = 6
const WARM_MS = 1000

const clamp = (n: number) => Math.min(1, Math.max(0, n))

type Edge = 'top' | 'left' | 'bottom' | 'right'
type Finger = {
  by: 'pointer' | 'wheel'
  x: number
  y: number
  fromX: number
  fromY: number
  edge?: Edge
}

function edgeOf(e: React.PointerEvent<HTMLDivElement>): Edge | undefined {
  const box = e.currentTarget.getBoundingClientRect()
  const gaps: [Edge, number][] = [
    ['top', e.clientY - box.top],
    ['left', e.clientX - box.left],
    ['bottom', box.bottom - e.clientY],
    ['right', box.right - e.clientX],
  ]
  const [edge, gap] = gaps.reduce((a, b) => (b[1] < a[1] ? b : a))
  return gap <= EDGE_PX ? edge : undefined
}

export function SimTouch({ udid, onHome }: { udid: string; onHome: () => void }) {
  const layer = useRef<HTMLDivElement>(null)
  const dot = useRef<HTMLSpanElement>(null)
  const finger = useRef<Finger | null>(null)
  const rest = useRef(0)
  const told = useRef(0)

  const touch = (phase: 'down' | 'move' | 'up', at: { x: number; y: number; edge?: Edge }) => {
    told.current = performance.now()
    simulatorInput(udid, {
      kind: 'touch',
      phase,
      x: at.x,
      y: at.y,
      ...(at.edge && { edge: at.edge }),
    })
  }

  const warm = () => {
    if (performance.now() - told.current < WARM_MS) return
    told.current = performance.now()
    simulatorInput(udid, { kind: 'warm' })
  }

  const place = (at: { x: number; y: number } | null) => {
    const el = dot.current
    if (!el) return
    if (at) {
      el.style.left = `${at.x * 100}%`
      el.style.top = `${at.y * 100}%`
      el.dataset['down'] = ''
    } else delete el.dataset['down']
  }

  const lift = () => {
    const was = finger.current
    if (!was) return
    finger.current = null
    window.clearTimeout(rest.current)
    touch('up', was)
    place(null)
  }

  useEffect(() => lift, [udid])

  useEffect(() => {
    const el = layer.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (finger.current?.by === 'pointer') return
      const box = el.getBoundingClientRect()
      const lines = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
      const dx = (-e.deltaX * lines) / box.width
      const dy = (-e.deltaY * lines) / box.height
      let now = finger.current
      if (!now) {
        const x = clamp((e.clientX - box.left) / box.width)
        const y = clamp((e.clientY - box.top) / box.height)
        now = finger.current = { by: 'wheel', x, y, fromX: x, fromY: y }
        touch('down', now)
      }
      now.x += dx
      now.y += dy
      const out = [now.x, now.y].some((n) => n < WHEEL_EDGE || n > 1 - WHEEL_EDGE)
      now.x = clamp(now.x)
      now.y = clamp(now.y)
      touch('move', now)
      window.clearTimeout(rest.current)
      if (out) return lift()
      rest.current = window.setTimeout(() => {
        const at = finger.current
        if (!at || at.by !== 'wheel') return
        const far = Math.hypot(at.x - at.fromX, at.y - at.fromY)
        if (far < WHEEL_LEAST) {
          const scale = far > 0.0001 ? WHEEL_LEAST / far : 0
          at.x = clamp(at.fromX + (at.x - at.fromX) * scale)
          at.y = clamp(scale ? at.fromY + (at.y - at.fromY) * scale : at.fromY - WHEEL_LEAST)
          touch('move', at)
          rest.current = window.setTimeout(lift, 40)
        } else lift()
      }, WHEEL_REST_MS)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [udid])

  const pointOf = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    return {
      x: clamp((e.clientX - box.left) / box.width),
      y: clamp((e.clientY - box.top) / box.height),
    }
  }

  return (
    <div
      ref={layer}
      className="yl-phone__touch"
      tabIndex={0}
      role="application"
      aria-label="The simulator's screen: click, drag, scroll and type"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        lift()
        e.currentTarget.setPointerCapture(e.pointerId)
        e.currentTarget.focus({ preventScroll: true })
        const at = pointOf(e)
        const edge = edgeOf(e)
        finger.current = { by: 'pointer', ...at, fromX: at.x, fromY: at.y, ...(edge && { edge }) }
        touch('down', finger.current)
        place(at)
      }}
      onPointerEnter={warm}
      onFocus={warm}
      onPointerMove={(e) => {
        const now = finger.current
        if (!now) warm()
        if (now?.by !== 'pointer') return
        Object.assign(now, pointOf(e))
        place(now)
        touch('move', now)
      }}
      onPointerUp={(e) => {
        if (finger.current?.by !== 'pointer') return
        Object.assign(finger.current, pointOf(e))
        lift()
      }}
      onPointerCancel={() => finger.current?.by === 'pointer' && lift()}
      onLostPointerCapture={() => finger.current?.by === 'pointer' && lift()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.key === 'Dead' || e.key === 'Process') return
        const send = (input: Parameters<typeof simulatorInput>[1]) => {
          e.preventDefault()
          simulatorInput(udid, input)
        }
        if (e.metaKey) {
          if (e.ctrlKey || e.altKey) return
          const key = e.key.toLowerCase()
          if (key === 'h' && e.shiftKey) {
            e.preventDefault()
            onHome()
          } else if (key === 'v' && !e.shiftKey) {
            e.preventDefault()
            void navigator.clipboard.readText().then(
              (text) => text && simulatorInput(udid, { kind: 'paste', text }),
              () => {},
            )
          } else if (key.length === 1 && DEVICE_COMMANDS.includes(key)) {
            const usage = 0x04 + key.charCodeAt(0) - 97
            send({ kind: 'key', usage, mods: COMMAND | (e.shiftKey ? SHIFT : 0) })
          }
          return
        }
        const named = NAMED[e.key]
        if (named) {
          const mods =
            (e.shiftKey ? SHIFT : 0) | (e.ctrlKey ? CONTROL : 0) | (e.altKey ? OPTION : 0)
          return send({ kind: 'key', usage: named, mods })
        }
        if (!e.ctrlKey && [...e.key].length === 1) send({ kind: 'text', text: e.key })
      }}
    >
      <span ref={dot} className="yl-phone__finger" aria-hidden />
    </div>
  )
}
