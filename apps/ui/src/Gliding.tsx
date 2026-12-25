import { Component, createRef, type HTMLAttributes } from 'react'
import { glideHeight } from './glide'
import { reducedMotion } from './pages/motion'

/** As a room's (Fold.tsx, desktop.css .yl-room). */
const GLIDE: KeyframeAnimationOptions = { duration: 220, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' }

type Props = HTMLAttributes<HTMLDivElement> & {
  /** Which parts are in it now. A change of it is what moves its height. */
  of: string
}

/**
 * A box whose parts come, go and take each other's place (a form for a row of buttons, a line under
 * them): when `of` changes, its height glides from what it was, so what stands around it moves with
 * it instead of jumping. What makes it grow with `of` the same (a line more being typed) moves
 * nothing. For one thing that comes and goes, Fold; for rows, Flipping.
 * A class, for React's one place to read the page just before it changes.
 */
export class Gliding extends Component<Props> {
  box = createRef<HTMLDivElement>()

  override getSnapshotBeforeUpdate(was: Props): number | null {
    const box = this.box.current
    if (was.of === this.props.of || !box || document.hidden || reducedMotion()) return null
    return box.getBoundingClientRect().height
  }

  override componentDidUpdate(_was: Props, _state: unknown, height: number | null) {
    // From nothing is a height too: to glideHeight, 0 is one it doesn't know.
    if (height !== null && this.box.current)
      glideHeight(this.box.current, Math.max(height, 0.1), GLIDE)
  }

  override render() {
    const { of: _parts, className, ...rest } = this.props
    return (
      <div
        {...rest}
        ref={this.box}
        className={className ? `yl-gliding ${className}` : 'yl-gliding'}
      />
    )
  }
}
