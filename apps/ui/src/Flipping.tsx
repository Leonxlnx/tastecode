import { Component, createRef, type HTMLAttributes } from 'react'
import { play, snapshot, type Snapshot } from './flip'
import { reducedMotion } from './pages/motion'

type Props = HTMLAttributes<HTMLDivElement> & {
  /** What is listed now, in its order. A change of it is what moves the rows. */
  of: string
  /** Called with the list as it was, just before it changes: the time to see where rows stand. */
  onLeave?: () => void
  /** Called with the list as it is now and nothing gliding yet: the time to scroll in it. */
  onSettle?: () => void
}

/**
 * A list whose rows change from outside (one is answered, another ends): when `of` changes, its
 * `[data-flip]` rows glide from where they were, new ones fade in and a still picture of what left
 * fades out (flip.ts). The rows themselves are gone at once, so nothing that left can be pressed.
 * A class, for React's one place to read the page just before it changes.
 */
export class Flipping extends Component<Props> {
  box = createRef<HTMLDivElement>()

  override getSnapshotBeforeUpdate(was: Props): Snapshot | null {
    const box = this.box.current
    if (was.of !== this.props.of) this.props.onLeave?.()
    if (was.of === this.props.of || !box || document.hidden || reducedMotion()) return null
    return box.checkVisibility?.({ visibilityProperty: true }) === false ? null : snapshot(box)
  }

  override componentDidUpdate(was: Props, _state: unknown, from: Snapshot | null) {
    if (was.of !== this.props.of) this.props.onSettle?.()
    if (from && this.box.current) play(this.box.current, from)
  }

  override render() {
    const { of: _listed, onLeave: _leave, onSettle: _settle, className, ...rest } = this.props
    return (
      <div
        {...rest}
        ref={this.box}
        className={className ? `yl-flipping ${className}` : 'yl-flipping'}
      />
    )
  }
}
