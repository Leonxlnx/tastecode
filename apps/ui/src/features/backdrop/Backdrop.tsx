/**
 * What is behind the page, the clouds or the person's own picture: one still layer the size of the screen, under
 * everything and in nothing that changes its size. The sidebar, the panel and the window move in
 * front of it; it is drawn once and never again until something about it is changed.
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { useShownLook } from '../themes'
import { pictureFailed, screenSize, useBackdrop } from './store'
import { drawnOn, held, placed, stageOf, type Point, type Size } from './place'
import '../../styles/features/backdrop.css'

const windowSize = (): Size => ({ width: innerWidth, height: innerHeight })

export function BackdropLayer() {
  const look = useShownLook()
  const { backdrop, url, lost } = useBackdrop(look)
  if (!backdrop || !url || lost) return null
  const { id, light, size, focus } = backdrop
  return <Layer key="on" id={light ? `${id} ${look}` : id} url={url} size={size} focus={focus} />
}

function Layer({ id, url, size, focus }: { id: string; url: string; size: Size; focus: Point }) {
  const picture = useRef<HTMLDivElement>(null)
  const { width, height } = size
  const { x, y } = focus

  // Put in place by hand: a window that is dragged tells of every step, and none may draw the page.
  useLayoutEffect(() => {
    let drawn: Size = { width: 0, height: 0 }
    let at: Point = { x: 0, y: 0 }
    let full = false
    const lay = (fresh: boolean) => {
      const element = picture.current
      if (!element) return
      const window = windowSize()
      const stage = stageOf(window, screenSize())
      const next = drawnOn(stage, { width, height })
      const another = next.width !== drawn.width || next.height !== drawn.height
      const to = fresh || another ? placed(next, window, { x, y }) : held(next, window, at)
      if (another) {
        element.style.width = `${next.width}px`
        element.style.height = `${next.height}px`
      }
      if (another || fresh || to.x !== at.x || to.y !== at.y)
        element.style.translate = `${-to.x}px ${-to.y}px`
      drawn = next
      at = to
    }
    lay(true)
    const onResize = () => lay(false)
    addEventListener('resize', onResize)
    // Maximised or back, the window is another one at once: what should be in view is put there.
    const stop = window.yolren?.frame.onMaximized((now) => {
      if (now === full) return
      full = now
      requestAnimationFrame(() => lay(true))
    })
    return () => {
      removeEventListener('resize', onResize)
      stop?.()
    }
  }, [width, height, x, y])

  return (
    <div className="yl-backdrop" aria-hidden>
      <div className="yl-backdrop__picture" ref={picture}>
        <Pictures id={id} url={url} />
      </div>
      <div className="yl-backdrop__veil" />
    </div>
  )
}

/** The picture, and the one before it for as long as the new one fades in over it. */
function Pictures({ id, url }: { id: string; url: string }) {
  const [shown, setShown] = useState<{ id: string; url: string; first: boolean }[]>([
    { id, url, first: true },
  ])
  const last = shown[shown.length - 1]!
  // The clouds of the other look come with it at once, as every colour on the page does.
  const turned = last.id !== id && last.id.split(' ')[0] === id.split(' ')[0]
  if (turned) setShown([{ id, url, first: true }])
  else if (last.id !== id) setShown([last, { id, url, first: false }])
  // The same picture, blurred more or less: in its place, without a fade.
  else if (last.url !== url) setShown([...shown.slice(0, -1), { ...last, url }])
  return shown.map((one) => (
    <Picture
      key={one.id}
      url={one.url}
      first={one.first}
      onIn={() =>
        setShown((now) =>
          now.filter((other) => other.id === one.id || now.indexOf(other) > now.indexOf(one)),
        )
      }
    />
  ))
}

function Picture({ url, first, onIn }: { url: string; first: boolean; onIn: () => void }) {
  return (
    <img
      className="yl-backdrop__img"
      data-first={first || undefined}
      src={url}
      alt=""
      draggable={false}
      decoding="sync"
      onError={() => pictureFailed(url)}
      onAnimationEnd={onIn}
    />
  )
}
