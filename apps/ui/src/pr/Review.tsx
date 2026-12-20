/**
 * Review, at the end of a pull request's page (TasteCode's, the classic client's review
 * box): a section in the page's own look, one white card holding a field for what you say
 * and, under it, what kind of review it is (Comment, Approve, Request changes, as GitHub has
 * them) and the verb. On your own pull request only Comment: GitHub takes no approval or
 * change request from its author. Approve and Request changes only while it's open.
 *
 * A comment and a change request need words; an approval may go without. Ctrl Enter (⌘↩)
 * sends. The review is bound to the head commit the server read (engine/prs), so it never
 * lands on commits you haven't seen. What happened is said in the page's notice and the
 * field empties; why not is a line under the card, the words kept.
 */
import { useEffect, useState } from 'react'
import type { PrState, PullRequest } from '@yolren/contracts'
import { actOnPr, readPr } from '../features/git/prs'
import { real } from '../features/git/where'
import { RunningIcon } from '../icons'
import { Segments } from '../Settings'

type Verdict = 'comment' | 'approve' | 'changes'

const VERDICTS: { id: Verdict; label: string }[] = [
  { id: 'comment', label: 'Comment' },
  { id: 'approve', label: 'Approve' },
  { id: 'changes', label: 'Request changes' },
]

const PLACEHOLDER: Record<Verdict, string> = {
  comment: 'Say what you think of it',
  approve: 'Anything to add (optional)',
  changes: 'What needs to change',
}

export function PrReview({
  pr,
  onSay,
  onChanged,
}: {
  pr: PullRequest
  onSay: (text: string) => void
  onChanged?: (() => void) | undefined
}) {
  const key = `${pr.repo}#${pr.number}`
  const [known, setKnown] = useState<{ key: string; state?: PrState } | null>(null)
  const [verdict, setVerdict] = useState<Verdict>('comment')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!real()) return
    let live = true
    void readPr(pr.repo, pr.number).then((answer) => {
      if (live) setKnown({ key, ...(answer.state ? { state: answer.state } : {}) })
    })
    return () => {
      live = false
    }
  }, [key, pr.repo, pr.number, pr.updated])

  const state = known?.key === key ? known.state : undefined
  if (!real() || !state) return null
  const verdicts = state.mine || state.state !== 'open' ? VERDICTS.slice(0, 1) : VERDICTS
  const kind = verdicts.some((one) => one.id === verdict) ? verdict : 'comment'
  const words = text.trim()
  const ready = !busy && (kind === 'approve' || words !== '')
  const verb = VERDICTS.find((one) => one.id === kind)!.label

  const send = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    const done = await actOnPr(pr.repo, pr.number, {
      type: 'review',
      verdict: kind,
      body: words,
      head: state.head,
    })
    setBusy(false)
    if (!done.ok) return setError(done.error ?? 'That didn’t work.')
    setText('')
    if (done.message) onSay(done.message)
    onChanged?.()
  }

  return (
    <section className="yl-prd__section f-git-pr">
      <h3 className="yl-prd__heading">Review</h3>
      <div className="yl-prd__box f-git-review">
        <textarea
          className="f-git-review-field"
          rows={3}
          value={text}
          placeholder={PLACEHOLDER[kind]}
          aria-label="What you say"
          spellCheck
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <div className="f-git-review-foot">
          {verdicts.length > 1 && (
            <Segments
              value={kind}
              options={verdicts}
              onChange={setVerdict}
              label="Kind of review"
            />
          )}
          <button
            className="yl-np__btn f-git-review-send"
            data-ink=""
            disabled={!ready}
            aria-label={busy ? `${verb}…` : verb}
            onClick={() => void send()}
          >
            <span className="f-git-review-verb" data-busy={busy || undefined}>
              {verb}
            </span>
            {busy && <RunningIcon kind="chase" />}
          </button>
        </div>
      </div>
      {error && (
        <p className="f-git-pr-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
