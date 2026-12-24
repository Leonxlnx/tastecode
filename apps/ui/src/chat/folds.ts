import { createContext, type RefObject } from 'react'

/** What is opened in a chat's column (a step, a folded run, a changed file), kept by the column
    (ChatView): rows that leave the page come back as they were. */
export const Folds = createContext<{
  opened: ReadonlySet<string>
  set: (id: string, open: boolean) => void
  /** Find in chat has words to look for: what a closed fold says is drawn too (FindBar.tsx
      reads the page, and opens the folds around a match it stands on by their `data-fold`). */
  searching?: boolean
} | null>(null)

/** Find is done with its words: the rows that were there for it alone leave some with each frame
    (LongRows), and only then are closed folds empty again. Beside `Folds`, whose every change
    draws each row anew. */
export const FindLeaves = createContext(false)

/** Calls back in the first frame in which no rows are in `box` for Find alone. */
export function whenFindLeft(box: RefObject<Element | null>, then: () => void) {
  const look = () => {
    if (box.current?.querySelector('[data-for-find]')) frame = requestAnimationFrame(look)
    else then()
  }
  let frame = requestAnimationFrame(look)
  return () => cancelAnimationFrame(frame)
}
