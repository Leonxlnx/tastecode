import type { PointerEvent } from 'react'

/**
 * A name is cut off where it stands, by its own box or by one right in it. Only a box that hides what
 * goes past it cuts: a choice's arrow reaches a little over its button, and its words are all there.
 */
export const isCut = (at: HTMLElement) =>
  [at, ...at.children].some(
    (one) => one.scrollWidth > one.clientWidth && getComputedStyle(one).overflowX !== 'visible',
  )

/**
 * A hint with the whole of a name, only where the name is cut off: `<span {...whenCut(name)}>`. Over
 * a name that is all there it would only say it a second time.
 */
export const whenCut = (text: string) => ({
  onPointerEnter: ({ currentTarget: at }: PointerEvent<HTMLElement>) => {
    if (isCut(at)) at.title = text
    else at.removeAttribute('title')
  },
})
