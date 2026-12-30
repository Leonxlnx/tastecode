import type { PointerEvent } from 'react'

/**
 * A hint with the whole of a name, only where the name is cut off: `<span {...whenCut(name)}>`. Over
 * a name that is all there it would only say it a second time.
 */
export const whenCut = (text: string) => ({
  onPointerEnter: ({ currentTarget: at }: PointerEvent<HTMLElement>) => {
    const cut = [at, ...at.children].some((one) => one.scrollWidth > one.clientWidth)
    if (cut) at.title = text
    else at.removeAttribute('title')
  },
})
