/** What an agent drew (drawing.ts), in the page's colours: over the box, on its tile and in small. */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { reducedMotion } from '../../pages/motion'
import { followsTime, pictureOf, ratioOf, type Inks } from './drawing'
import { useMinute } from './minute'

const NAMES = ['ink', 'ink-2', 'paper', 'violet', 'rose', 'blue'] as const
/** A change of look takes the page's colours over in steps: the last one counts. */
const SETTLE_MS = 90

export function DrawnFace({ svg, still = false }: { svg: string; still?: boolean }) {
  const now = useMinute(followsTime(svg))
  const box = useRef<HTMLSpanElement>(null)
  const [inks, setInks] = useState('')
  const [shown, setShown] = useState<{ url: string; was?: string }>({ url: '' })

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const read = () => {
      const all = NAMES.map((name) => {
        const swatch = el.querySelector(`[data-ink='${name}']`)
        return [name, swatch ? getComputedStyle(swatch).color : '']
      })
      setInks(JSON.stringify(Object.fromEntries(all)))
    }
    read()
    let timer = 0
    const onColour = () => {
      clearTimeout(timer)
      timer = window.setTimeout(read, SETTLE_MS)
    }
    el.addEventListener('transitionend', onColour)
    return () => {
      clearTimeout(timer)
      el.removeEventListener('transitionend', onColour)
    }
  }, [])

  useEffect(() => {
    if (!inks) return
    let here = true
    void (async () => {
      const file = await pictureOf(svg, now, JSON.parse(inks) as Inks, still || reducedMotion())
      const url = URL.createObjectURL(file)
      const picture = new Image()
      picture.src = url
      // Into view once it can be drawn; one that can't be decoded ahead is drawn all the same.
      await picture.decode?.().catch(() => undefined)
      if (here) setShown((last) => ({ url, was: last.url }))
      else URL.revokeObjectURL(url)
    })()
    return () => {
      here = false
    }
  }, [svg, now, inks, still])
  const { url, was } = shown
  useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url])

  return (
    <span ref={box} className="f-drawn" style={{ '--ratio': ratioOf(svg) } as CSSProperties}>
      {NAMES.map((name) => (
        <i key={name} data-ink={name} />
      ))}
      {was && <img key={was} src={was} alt="" draggable={false} data-out="" />}
      {url && <img key={url} src={url} alt="" draggable={false} />}
    </span>
  )
}
