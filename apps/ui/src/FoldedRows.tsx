import { useEffect, useState, type ReactNode } from 'react'

/** A little longer than a fold's close (.yl-acc: 220ms), so the rows leave only once it is shut. */
export const FOLD_CLOSE_MS = 300

/**
 * What a fold (.yl-acc) holds, drawn only while it is open or still closing. A closed fold is
 * laid out at no height but its rows are real: with thousands of chats in folded projects and
 * behind "Show N more", the sidebar kept every row mounted, laid out and listened to (42,932
 * nodes on the start page with 2,000 chats). Opening draws them in the same commit that opens
 * the fold, so the fold still slides open; closing keeps them until the slide has ended.
 */
export function FoldedRows({ open, children }: { open: boolean; children: () => ReactNode }) {
  const [wasOpen, setWasOpen] = useState(open)
  const [closing, setClosing] = useState(false)
  if (wasOpen !== open) {
    setWasOpen(open)
    setClosing(!open)
  }
  useEffect(() => {
    if (!closing) return
    const timer = setTimeout(() => setClosing(false), FOLD_CLOSE_MS)
    return () => clearTimeout(timer)
  }, [closing])
  return open || closing ? children() : null
}
