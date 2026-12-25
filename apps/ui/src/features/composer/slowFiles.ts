import { useEffect, useState } from 'react'
import { useFilesReading } from '../../panel/QuickOpen'

/** A list that comes sooner than this is not announced: it would only flicker. */
export const SLOW_FILES_MS = 300

/** Whether the first list of a folder's files, wanted now, lets itself be waited for. */
export function useSlowFiles(root: string, wanted: boolean): boolean {
  const reading = useFilesReading(root) && wanted
  const [slow, setSlow] = useState(false)
  if (!reading && slow) setSlow(false)
  useEffect(() => {
    if (!reading) return
    const timer = setTimeout(() => setSlow(true), SLOW_FILES_MS)
    return () => clearTimeout(timer)
  }, [reading])
  return reading && slow
}
