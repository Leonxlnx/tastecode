/**
 * The chat's title at the start of its column, in the face and nearly the size it had on its band of
 * New chat: what was chosen there is what the page opens with. While it is in sight the head leaves
 * its own out (`data-named` on the chat, chat.css), so the title is never said twice; once it has
 * scrolled away the head has it.
 *
 * Nothing of it runs while an answer streams: an IntersectionObserver says when it comes and goes.
 */
import { memo, useLayoutEffect, useRef, type RefObject } from 'react'

/** What of the column's top lies under the head's fade (chat.css, the scroller's mask). */
const UNDER = 42

export const ChatName = memo(function ChatName({
  title,
  scroller,
}: {
  title: string
  scroller: RefObject<HTMLElement | null>
}) {
  const name = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = name.current
    const box = scroller.current
    const chat = el?.closest('.yl-thread')
    if (!el || !box || !chat) return
    const tell = (shown: boolean) => chat.toggleAttribute('data-named', shown)
    // Before the first frame, so the head never shows a title that then goes.
    tell(el.getBoundingClientRect().bottom > box.getBoundingClientRect().top + UNDER)
    if (typeof IntersectionObserver === 'undefined') return () => tell(false)
    const seen = new IntersectionObserver(
      (entries) => tell(entries.at(-1)?.isIntersecting === true),
      { root: box, rootMargin: `-${UNDER}px 0px 0px 0px` },
    )
    seen.observe(el)
    return () => {
      seen.disconnect()
      tell(false)
    }
  }, [scroller])
  return (
    <div className="yl-thread__big" data-lead="" aria-hidden ref={name}>
      {title}
    </div>
  )
})
