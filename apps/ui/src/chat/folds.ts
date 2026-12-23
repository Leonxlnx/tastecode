import { createContext } from 'react'

/** What is opened in a chat's column (a step, a folded run, a changed file), kept by the column
    (ChatView): rows that leave the page come back as they were. */
export const Folds = createContext<{
  opened: ReadonlySet<string>
  set: (id: string, open: boolean) => void
  /** Find in chat has words to look for: what a closed fold says is drawn too (FindBar.tsx
      reads the page, and opens the folds around a match it stands on by their `data-fold`). */
  searching?: boolean
} | null>(null)
