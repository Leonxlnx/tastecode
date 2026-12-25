/**
 * What New chat's box is seen through: the background behind it, calm (a wide blur) and bent a
 * little along the rim, as a flat piece of glass does. It is one SVG filter that the box's body
 * wears as its `backdrop-filter` (styles/features/composer.css: when it does, its tone and what
 * takes its place where nothing is seen through). It stands still: the pictures that say how far
 * a point looks inwards ship with the app, cut in nine so the box grows without a new one, and
 * only their places follow the box's size. Not used in a chat, where what is behind scrolls.
 */
import { BUILT_IN_THEME_ID } from '@harness/contracts'
import { useLayoutEffect, useRef } from 'react'
import bottom from '../../assets/composer/lens-b.png'
import bottomLeft from '../../assets/composer/lens-bl.png'
import bottomRight from '../../assets/composer/lens-br.png'
import left from '../../assets/composer/lens-l.png'
import right from '../../assets/composer/lens-r.png'
import top from '../../assets/composer/lens-t.png'
import topLeft from '../../assets/composer/lens-tl.png'
import topRight from '../../assets/composer/lens-tr.png'
import { useCurrentTheme } from '../themes'

/** The filter's name, as the stylesheet says it. */
export const LENS = 'f-composer-lens'

/** A corner's side, in px: past it the rim runs straight and its picture is only stretched. */
export const CORNER = 52

/** The body is this much larger than the box, on every side: the hairline's place. */
const EDGE = 1

type Along = 'start' | 'middle' | 'end'

/**
 * Red and green of these say how far a point looks inwards (128: straight through), blue how near
 * the rim it is.
 */
const PIECES: readonly { src: string; x: Along; y: Along }[] = [
  { src: topLeft, x: 'start', y: 'start' },
  { src: top, x: 'middle', y: 'start' },
  { src: topRight, x: 'end', y: 'start' },
  { src: left, x: 'start', y: 'middle' },
  { src: right, x: 'end', y: 'middle' },
  { src: bottomLeft, x: 'start', y: 'end' },
  { src: bottom, x: 'middle', y: 'end' },
  { src: bottomRight, x: 'end', y: 'end' },
]

/** Where a piece lies along one side of the body, and how long it is there. */
export function span(size: number, at: Along): readonly [start: number, length: number] {
  if (at === 'start') return [0, CORNER]
  if (at === 'end') return [Math.max(0, size - CORNER), CORNER]
  return [CORNER, Math.max(0, size - 2 * CORNER)]
}

/** The lens of the box it stands in; none under a theme, whose box has the theme's own colours. */
export function BarLens() {
  return useCurrentTheme().id === BUILT_IN_THEME_ID ? <Lens /> : null
}

function Lens() {
  const svg = useRef<SVGSVGElement>(null)
  useLayoutEffect(() => {
    const box = svg.current?.parentElement
    if (!box) return
    const pieces = [...svg.current!.querySelectorAll('feImage')]
    const fit = () => {
      const width = box.offsetWidth + 2 * EDGE
      const height = box.offsetHeight + 2 * EDGE
      pieces.forEach((piece, i) => {
        const { x, y } = PIECES[i]!
        const [fromX, w] = span(width, x)
        const [fromY, h] = span(height, y)
        for (const [name, value] of [
          ['x', fromX],
          ['y', fromY],
          ['width', w],
          ['height', h],
        ] as const) {
          piece.setAttribute(name, `${value}`)
        }
      })
    }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(box)
    return () => watch.disconnect()
  }, [])
  return (
    <svg ref={svg} className="f-composer-lens" width="0" height="0" aria-hidden>
      <filter
        id={LENS}
        x="0"
        y="0"
        width="100%"
        height="100%"
        primitiveUnits="userSpaceOnUse"
        colorInterpolationFilters="sRGB"
      >
        <feFlood floodColor="rgb(128 128 0)" result="straight" />
        {PIECES.map(({ src }, i) => (
          <feImage key={src} href={src} preserveAspectRatio="none" result={`piece${i}`} />
        ))}
        <feMerge result="map">
          <feMergeNode in="straight" />
          {PIECES.map(({ src }, i) => (
            <feMergeNode key={src} in={`piece${i}`} />
          ))}
        </feMerge>
        {/* How near the rim, as a mask: full at it, nothing where the body starts. */}
        <feColorMatrix in="map" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 1 0 0" />
        <feComponentTransfer result="rim">
          <feFuncA type="table" tableValues="0 .08 .3 .62 .9 1" />
        </feComponentTransfer>
        <feGaussianBlur in="SourceGraphic" stdDeviation="6" />
        <feDisplacementMap in2="map" scale="40" xChannelSelector="R" yChannelSelector="G" />
        <feComposite in2="rim" operator="in" result="bent" />
        <feGaussianBlur in="SourceGraphic" stdDeviation="38" result="calm" />
        {/* Never empty: where the browser has nothing behind yet, a middle grey. */}
        <feFlood floodColor="#808084" floodOpacity="0.02" result="ground" />
        <feMerge>
          <feMergeNode in="ground" />
          <feMergeNode in="calm" />
          <feMergeNode in="bent" />
        </feMerge>
        <feComponentTransfer>
          <feFuncA type="linear" slope="0" intercept="1" />
        </feComponentTransfer>
      </filter>
    </svg>
  )
}
