import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * For a list that gives way to a page of one of its rows. When it comes back it stands where it
 * stood, with the keyboard on the row that led there (`data-row`). `body`: what scrolls. `away`: the
 * page is up. Returns what a row calls as it opens its page.
 */
export function useWayBack(body: RefObject<HTMLElement | null>, away: boolean) {
  const left = useRef<{ row: string; top: number } | null>(null)
  useLayoutEffect(() => {
    const box = body.current
    const was = left.current
    if (away || !was || !box) return
    left.current = null
    box.scrollTo({ top: was.top, behavior: 'instant' })
    box
      .querySelector<HTMLElement>(`[data-row="${CSS.escape(was.row)}"]`)
      ?.focus({ preventScroll: true })
  }, [away, body])
  return (row: string) => {
    left.current = { row, top: body.current?.scrollTop ?? 0 }
  }
}
