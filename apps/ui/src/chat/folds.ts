import { createContext } from 'react'

/** What is opened in a chat's column (a step, a folded run, a changed file), kept by the column
    (ChatView): rows that leave the page come back as they were. */
export const Folds = createContext<{
  opened: ReadonlySet<string>
  set: (id: string, open: boolean) => void
} | null>(null)
