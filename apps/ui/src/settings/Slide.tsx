/**
 * One page in the place of another beside it: the old one goes out to one side while the new one
 * comes in from the other, like one strip that is pushed along. It goes back the way it came. Only
 * neighbours do (`group`); anything else is simply there.
 *
 * The page that leaves is a still picture of it (flip.ts), so what was in it is gone at once.
 */
import { Component, createRef, type ReactNode } from 'react'
import { stillCopy } from '../flip'
import { reducedMotion } from '../pages/motion'

const MS = 440
const EASE = 'cubic-bezier(0.3, 1, 0.3, 1)'

type Props = {
  /** What these pages belong to: only pages of one group are beside each other. */
  group: string
  /** Where in the group this one is, counted from its start. */
  at: number
  /** The one element that is the page. */
  children: ReactNode
}

type Left = { copy: HTMLElement; scrolled: [part: number, top: number][]; from: string }

export class Slide extends Component<Props> {
  box = createRef<HTMLDivElement>()
  /** The new page on its way in. */
  coming: Animation | null = null

  override getSnapshotBeforeUpdate(was: Props): Left | null {
    const old = this.box.current?.firstElementChild
    if (was.group !== this.props.group || was.at === this.props.at) return null
    if (!(old instanceof HTMLElement) || typeof old.animate !== 'function') return null
    if (document.hidden || reducedMotion() || !old.getClientRects().length) return null
    const from = getComputedStyle(old).translate
    return {
      copy: stillCopy(old),
      // A copy starts at its top.
      scrolled: [...old.querySelectorAll('*')].flatMap((part, i): Left['scrolled'] =>
        part.scrollTop ? [[i, part.scrollTop]] : [],
      ),
      // Pressed again on the way: it goes on from where it is.
      from: !from || from === 'none' ? '0px' : from,
    }
  }

  override componentDidUpdate(was: Props, _state: unknown, left: Left | null) {
    const box = this.box.current
    // One that is simply there fades in by itself again (settings-sheet.css).
    if (!left && was.group !== this.props.group) delete box?.dataset['slid']
    const page = box?.firstElementChild
    if (!left || !box || !(page instanceof HTMLElement)) return
    for (const one of box.querySelectorAll(':scope > .f-set__was')) one.remove()
    this.coming?.cancel()
    const { copy, scrolled, from } = left
    const way = this.props.at > was.at ? 1 : -1
    copy.classList.add('f-set__was')
    box.append(copy)
    if (scrolled.length) {
      const parts = copy.querySelectorAll('*')
      for (const [i, top] of scrolled) parts[i]!.scrollTop = top
    }
    // What is in the new page doesn't come in on its own as well: not while it slides, nor after,
    // when a fade that was only held back would start and the page flash.
    box.dataset['slid'] = ''
    box.dataset['sliding'] = ''
    const how = { duration: MS, easing: EASE, id: 'slide' }
    const done = () => {
      copy.remove()
      if (!box.querySelector(':scope > .f-set__was')) delete box.dataset['sliding']
    }
    copy.animate([{ translate: from }, { translate: `${-way * 100}%` }], {
      ...how,
      fill: 'forwards',
    })
    this.coming = page.animate([{ translate: `${way * 100}%` }, { translate: '0' }], how)
    this.coming.finished?.then(done, done)
  }

  override render() {
    return (
      <div className="f-set__view" ref={this.box}>
        {this.props.children}
      </div>
    )
  }
}
