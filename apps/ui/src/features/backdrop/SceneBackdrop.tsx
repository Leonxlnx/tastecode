import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Look } from '../../theme'
import type { SceneId } from './config'
import { LiveCanvas } from './live'
import { SCENES } from './scenes'
// `.yl-backdrop` and the scene's rules, without the animation's lazy chunk.
import '../../styles/features/backdrop.css'

/**
 * One of the app's pictures behind a page: its own quiet tone at once, the still picture as soon as
 * it is decoded, and over it the same picture alive (`living`), first drawn when someone is at the
 * window (`moving`). Without WebGL, without a graphics chip, or after the context was lost, the still
 * picture is what there is.
 */
export function SceneBackdrop({
  id,
  look,
  living = false,
  moving = false,
}: {
  id: SceneId
  look: Look
  /** It may move here at all (Motion is on, and this is no miniature). */
  living?: boolean
  /** It moves now (awake.ts). */
  moving?: boolean
}) {
  const scene = SCENES[id]
  const host = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const canvas = useRef<LiveCanvas | null>(null)
  const [ready, setReady] = useState(false)
  // Nobody at the window yet: its code and its maps are not even fetched.
  const [begun, setBegun] = useState(false)
  if (moving && !begun) setBegun(true)
  const live = living && begun && ready ? scene.live : undefined

  useLayoutEffect(() => {
    const el = picture.current
    const box = host.current
    if (!el || !box) return
    // Kept from the last time this page was open: there at once, with nothing to fade.
    if (el.complete && el.naturalWidth) {
      el.dataset['kept'] = 'true'
      setReady(true)
    }
    const place = () => {
      const [x, y] = scene.focus(box.clientWidth / (box.clientHeight || 1))
      el.style.objectPosition = `${x * 100}% ${y * 100}%`
    }
    place()
    const size = new ResizeObserver(place)
    size.observe(box)
    return () => size.disconnect()
  }, [scene])

  useEffect(() => {
    const box = host.current
    if (!live || !box) return
    let here = true
    const el = document.createElement('canvas')
    el.className = 'yl-backdrop__gl'
    const lost = (e: Event) => {
      e.preventDefault()
      delete el.dataset['ready']
    }
    live(look).then(
      (build) => {
        if (!here) return
        box.append(el)
        const made = LiveCanvas.create(el, build, { alive: false, chip: true })
        if (!made) return el.remove()
        canvas.current = made
        made.onFirst = () => (el.dataset['ready'] = 'true')
        made.live(box.dataset['alive'] === 'on')
        el.addEventListener('webglcontextlost', lost)
      },
      // Its maps did not arrive: the picture stands.
      () => undefined,
    )
    return () => {
      here = false
      el.removeEventListener('webglcontextlost', lost)
      canvas.current?.dispose()
      canvas.current = null
      el.remove()
    }
  }, [live, look])

  useEffect(() => canvas.current?.live(moving), [moving])

  return (
    <div
      ref={host}
      className="yl-backdrop yl-backdrop--scene"
      data-scene={id}
      data-look={look}
      data-alive={moving ? 'on' : undefined}
      style={{ background: scene.ground[look] }}
      aria-hidden
    >
      <img
        ref={picture}
        className="yl-backdrop__pic"
        data-ready={ready || undefined}
        src={scene.still[look]}
        alt=""
        decoding="async"
        draggable={false}
        onLoad={(e) => {
          const el = e.currentTarget
          el.decode().then(
            () => setReady(true),
            () => setReady(true),
          )
        }}
      />
    </div>
  )
}
