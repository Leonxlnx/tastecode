import { PureComponent, type RefObject } from 'react'

interface Props {
  /** The chat shown: a new chat is not earlier turns of this one. */
  chat: string
  /** The chat's first item: it changes when earlier turns go in above. */
  first: string | undefined
  box: RefObject<HTMLDivElement | null>
}

/**
 * Keeps what you read in place when earlier turns of the chat go in above it: the scroller
 * moves down by as much as they added. The column's height is read just before React puts
 * them in (getSnapshotBeforeUpdate), and only when the first item changed: a render for a
 * streamed piece, or the turn window drawing more turns, reads nothing (each read there laid
 * out the whole column again, 30 to 50 ms in a chat of 2,000 messages).
 */
export class KeepPlace extends PureComponent<Props> {
  override getSnapshotBeforeUpdate(was: Props): number | null {
    const box = this.props.box.current
    if (!box || was.chat !== this.props.chat || !was.first || was.first === this.props.first)
      return null
    return box.scrollHeight
  }

  override componentDidUpdate(_was: Props, _state: unknown, height: number | null) {
    const box = this.props.box.current
    if (box && height !== null && box.scrollHeight > height)
      box.scrollTop += box.scrollHeight - height
  }

  override render() {
    return null
  }
}
