import { Component, createRef, type ReactNode } from 'react'
import { stillCopy } from './flip'
import { reducedMotion } from './pages/motion'

/** As a page of the main card leaves (tokens.css, --dur-page-out). */
const OUT_MS = 120

type Props = {
  /** What is shown now. A change of it is what fades. */
  of: string
  /** Called with the new one there and nothing fading yet: the time to scroll to its top. */
  onSettle?: () => void
  children: ReactNode
}

type Left = {
  copy: HTMLElement
  at: DOMRect
  scrolled: [part: number, top: number][]
  opacity: string
}

/** How far each of its lists is scrolled, by its number among the parts. */
const scrolledIn = (old: HTMLElement) =>
  [...old.querySelectorAll('*')].flatMap((part, i): Left['scrolled'] =>
    part.scrollTop ? [[i, part.scrollTop]] : [],
  )

/**
 * One thing in the place of another whose parts are its own (a section of Settings): the old one
 * is gone at once, and a still picture of it fades out over the new one. The new one brings its
 * own arrival (`yl-arrive`).
 */
export class Crossfade extends Component<Props> {
  box = createRef<HTMLDivElement>()

  override getSnapshotBeforeUpdate(was: Props) {
    const old = this.box.current?.firstElementChild
    if (was.of === this.props.of || !(old instanceof HTMLElement)) return null
    if (document.hidden || reducedMotion() || !old.getClientRects().length) return null
    return {
      copy: stillCopy(old),
      at: old.getBoundingClientRect(),
      // A copy starts at its top; and this one may still have been coming in.
      scrolled: scrolledIn(old),
      opacity: getComputedStyle(old).opacity || '1',
    }
  }

  override componentDidUpdate(was: Props, _state: unknown, left: Left | null) {
    if (was.of !== this.props.of) this.props.onSettle?.()
    const box = this.box.current
    if (!left || !box) return
    for (const one of box.querySelectorAll(':scope > .yl-crossfade__was')) one.remove()
    const { copy, at, scrolled, opacity } = left
    const now = box.getBoundingClientRect()
    copy.classList.add('yl-crossfade__was')
    Object.assign(copy.style, {
      top: `${at.top - now.top}px`,
      left: `${at.left - now.left}px`,
      width: `${at.width}px`,
      height: `${at.height}px`,
    })
    box.append(copy)
    if (scrolled.length) {
      const parts = copy.querySelectorAll('*')
      for (const [i, top] of scrolled) parts[i]!.scrollTop = top
    }
    const done = () => copy.remove()
    copy
      .animate([{ opacity }, { opacity: 0 }], {
        duration: OUT_MS,
        easing: 'ease',
        fill: 'forwards',
      })
      .finished.then(done, done)
  }

  override render() {
    return (
      <div className="yl-crossfade" ref={this.box}>
        {this.props.children}
      </div>
    )
  }
}
