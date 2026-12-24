import { PureComponent, type RefObject } from 'react'

interface Props {
  /** The chat shown: a new chat is not earlier turns of this one. */
  chat: string
  /** The chat's first item: it changes when earlier turns go in above. */
  first: string | undefined
  /** All of the chat is here: its title stands over its first turn (ChatName.tsx). */
  whole?: boolean
  /** The newest turn that ended: its steps and short texts are drawn anew as its work. */
  ended?: string | undefined
  /** Item asked to be rendered immediately when a long ended turn's chunk wasn't mounted yet. */
  keep?: string | undefined
  /** Called synchronously when the kept item isn't mounted yet after a turn ends. */
  onKeep?: (item: string, ended: string | undefined, chat: string) => void
  box: RefObject<HTMLDivElement | null>
}

/** Nearer the end than this, the column follows the end (follow.ts) and nothing is kept. */
const FOLLOWING = 48

type Kept = { height: number } | { item: string; top: number }
type Pending = { chat: string; ended: string | undefined; item: string; top: number }

/** The first message or reply in sight, and where it stands. */
function inSight(box: HTMLElement): Kept | null {
  if (box.scrollHeight - box.clientHeight - box.scrollTop < FOLLOWING) return null
  const line = box.getBoundingClientRect().top
  for (const el of box.querySelectorAll<HTMLElement>('[data-item]')) {
    const { top, bottom } = el.getBoundingClientRect()
    if (bottom > line) return { item: el.dataset['item']!, top }
  }
  return null
}

/**
 * Keeps what you read in place when earlier turns of the chat go in above it: the scroller
 * moves down by as much as they added. The column's height is read just before React puts
 * them in (getSnapshotBeforeUpdate), and only when the first item changed or the title came in: a render for a
 * streamed piece, or the turn window drawing more turns, reads nothing (each read there laid
 * out the whole column again, 30 to 50 ms in a chat of 2,000 messages).
 *
 * The same when a turn ends while you read further up in it: what it said on the way is drawn
 * anew inside its work, with every step a row, so the message you see is put back where it was.
 */
export class KeepPlace extends PureComponent<Props> {
  private pending: Pending | null = null

  override getSnapshotBeforeUpdate(was: Props): Kept | null {
    const box = this.props.box.current
    if (!box || was.chat !== this.props.chat || !was.first) {
      this.pending = null
      return null
    }
    if (was.first !== this.props.first || (was.whole === false && this.props.whole))
      return { height: box.scrollHeight }
    return was.ended !== this.props.ended ? inSight(box) : null
  }

  override componentDidUpdate(was: Props, _state: unknown, kept: Kept | null) {
    const box = this.props.box.current
    if (!box) return
    if (kept) {
      if ('height' in kept) {
        if (box.scrollHeight > kept.height) box.scrollTop += box.scrollHeight - kept.height
        return
      }
      const el = box.querySelector(`[data-item="${CSS.escape(kept.item)}"]`)
      if (el) {
        this.pending = null
        const moved = el.getBoundingClientRect().top - kept.top
        if (Math.abs(moved) >= 1) box.scrollTop += moved
        return
      }
      if (this.props.onKeep) {
        this.pending = {
          chat: this.props.chat,
          ended: this.props.ended,
          item: kept.item,
          top: kept.top,
        }
        this.props.onKeep(kept.item, this.props.ended, this.props.chat)
      }
      return
    }
    const waiting = this.pending
    if (!waiting) return
    if (waiting.chat !== this.props.chat || waiting.ended !== this.props.ended) {
      this.pending = null
      return
    }
    if (was.keep === this.props.keep) return
    this.pending = null
    const el = box.querySelector(`[data-item="${CSS.escape(waiting.item)}"]`)
    const moved = el ? el.getBoundingClientRect().top - waiting.top : 0
    if (Math.abs(moved) >= 1) box.scrollTop += moved
  }

  override render() {
    return null
  }
}
