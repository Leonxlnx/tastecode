/**
 * A pull request's page reading it: as the page comes up, after everything done or refused here,
 * and again by itself while the page is up and the window can be seen (pace.ts). What was read last
 * stays while the next answer comes, and when none does.
 */
import { useEffect, useRef, useState } from 'react'
import type { PullRequest, PullRequestDetail } from '@yolren/contracts'
import { keptDetail, justRead, pullRequestDetail } from '../connect'
import { useReadAgain } from '../features/commit/status'
import { lookAgainIn, type Looked } from './pace'

export function useDetail(
  pr: PullRequest,
  /** Its page is up. */
  active: boolean,
  /** The pull request itself, with every answer. */
  onRow: (row: PullRequest) => void,
): {
  detail: PullRequestDetail | null
  /** Why the last read failed. */
  error: string | null
  /** How many answers have come: the page's other halves read again with each. */
  reads: number
  /** Something was done to it here, or GitHub refused it, so it isn't as the page shows it: read
      it again, and again shortly after. */
  again: () => void
} {
  const [looked, setLooked] = useState<Looked>(() => ({
    detail: keptDetail(pr),
    failures: 0,
    looks: 0,
    changed: false,
  }))
  const [error, setError] = useState<string | null>(null)
  const [asks, setAsks] = useState(0)
  const [reads, setReads] = useState(0)
  const [busy, setBusy] = useState(false)
  const opening = useRef(true)
  const tell = useRef(onRow)
  useEffect(() => {
    tell.current = onRow
  })

  useEffect(() => {
    if (!active) return
    // Read a moment ago, to open this page: that counts as its first. Not when that read found
    // it changed since the list had it: then there is nothing to draw from it here yet.
    const known = opening.current && looked.detail !== null && justRead(pr)
    opening.current = false
    if (known) return setReads((n) => n + 1)
    let live = true
    setBusy(true)
    void pullRequestDetail(pr).then((answer) => {
      if (!live) return
      const { detail } = answer
      if (answer.row) tell.current(answer.row)
      setLooked((was) =>
        detail
          ? { ...was, detail, failures: 0, looks: was.looks + 1 }
          : { ...was, failures: was.failures + 1 },
      )
      setError(detail ? null : (answer.error ?? 'GitHub didn’t answer.'))
      setReads((n) => n + 1)
      setBusy(false)
    })
    return () => {
      live = false
      setBusy(false)
    }
  }, [pr.url, active, asks])

  useReadAgain(active && !busy ? lookAgainIn(pr.state, looked) : null, reads, () =>
    setAsks((n) => n + 1),
  )

  return {
    detail: looked.detail,
    error,
    reads,
    again: () => {
      setLooked((was) => ({ ...was, looks: 0, changed: true }))
      setAsks((n) => n + 1)
    },
  }
}
