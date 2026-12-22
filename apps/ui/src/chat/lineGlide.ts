import { useLayoutEffect, useRef, type RefObject } from 'react'
import { reducedMotion } from '../pages/motion'

const GLIDE: KeyframeAnimationOptions = {
  duration: 240,
  easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
}

/**
 * The working line goes from over the agent's reply to under it when work follows the reply
 * (rows.ts, lineAfter). The reply would jump up by the line's height while it is being read: it
 * glides there instead. `under`: the item the line stands under. Measured once, when that changes.
 */
export function useLineGlide(column: RefObject<HTMLElement | null>, under: string | undefined) {
  const was = useRef(under)
  useLayoutEffect(() => {
    const before = was.current
    was.current = under
    const col = column.current
    if (!col || !before || !under || before === under) return
    const reply = col.querySelector<HTMLElement>(`.yl-say[data-item="${CSS.escape(under)}"]`)
    const line = reply?.parentElement?.querySelector<HTMLElement>(':scope > .yl-thread__now')
    if (!reply?.animate || !line || reducedMotion()) return
    const px = (value: string) => parseFloat(value) || 0
    const { marginTop, marginBottom } = getComputedStyle(line)
    const by =
      line.offsetHeight +
      px(marginTop) +
      px(marginBottom) +
      px(getComputedStyle(col).rowGap || getComputedStyle(col).gap)
    reply.animate([{ translate: `0 ${by}px` }, { translate: '0 0' }], GLIDE)
  }, [column, under])
}
