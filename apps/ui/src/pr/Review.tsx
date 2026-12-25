/**
 * Review, at the end of a pull request's page (TasteCode's, the classic client's review
 * box): a section in the page's own look, one white card holding a field for what you say
 * and, under it, what kind of review it is (Comment, Approve, Request changes, as GitHub has
 * them) and the verb. On your own pull request only Comment: GitHub takes no approval or
 * change request from its author. Approve and Request changes only while it's open.
 *
 * A comment and a change request need words; an approval may go without. Ctrl Enter (⌘↩)
 * sends. An approval or change request is bound to the head commit there was when you began it
 * (engine/prs), so it never lands on commits you haven't seen: the page reads itself again
 * meanwhile. Once the page has newer ones, it says so first and sends nothing. What happened
 * is said in the page's notice and the field empties; why not is a line under the card, the
 * words kept. They are also kept when you leave the page, until they are sent.
 */
import { Fold } from '../Fold'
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

/** A review begun and not sent. */
type Draft = { verdict: Verdict; text: string; head: string }

/** Those of every pull request, by its address: a page left is not a review given up. */
const drafts = new Map<string, Draft>()

export function PrReview({
  pr,
  reads,
  onSay,
  onChanged,
  onRefused,
}: {
  pr: PullRequest
  /** Counts the page's reads: with each, this is read again. */
  reads: number
  onSay: (text: string) => void
  onChanged?: (() => void) | undefined
  /** GitHub refused: it isn't as the page shows it. */
  onRefused?: (() => void) | undefined
}) {
  const key = `${pr.repo}#${pr.number}`
  const [known, setKnown] = useState<{ key: string; state?: PrState } | null>(null)
  const [draft, setDraft] = useState<Draft | null>(() => drafts.get(pr.url) ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!real()) return
    let live = true
    void readPr(pr.repo, pr.number).then((answer) => {
      if (live && answer.state) setKnown({ key, state: answer.state })
    })
    return () => {
      live = false
    }
  }, [key, pr.repo, pr.number, reads])

  const state = known?.key === key ? known.state : undefined
  if (!real() || !state) return null
  const verdicts = state.mine || state.state !== 'open' ? VERDICTS.slice(0, 1) : VERDICTS
  const begun: Draft = draft ?? { text: '', verdict: 'comment', head: state.head }
  const { text, verdict, head } = begun
  const kind = verdicts.some((one) => one.id === verdict) ? verdict : 'comment'
  const words = text.trim()
  const ready = !busy && (kind === 'approve' || words !== '')
  const verb = VERDICTS.find((one) => one.id === kind)!.label

  const forget = () => {
    drafts.delete(pr.url)
    setDraft(null)
  }
  const write = (next: Partial<Draft>) => {
    const now = { ...begun, ...next }
    // Nothing in it and nothing chosen: not begun.
    if (!now.text && now.verdict === 'comment') return forget()
    drafts.set(pr.url, now)
    setDraft(now)
  }

  /** Commits came since it was begun: sent again, it is about those. */
  const moveTo = (newer: string) => {
    write({ head: newer })
    setError('New commits came in since you began. Have a look, then send it again.')
  }
  // A comment is about the pull request, whatever its commits.
  const bound = kind !== 'comment'

  const send = async () => {
    if (!ready) return
    if (bound && head !== state.head) return moveTo(state.head)
    setBusy(true)
    setError(null)
    const done = await actOnPr(pr.repo, pr.number, {
      type: 'review',
      verdict: kind,
      body: words,
      head,
    })
    if (!done.ok) {
      // A branch pushed over no longer has the commit it began on.
      const now = (await readPr(pr.repo, pr.number, true)).state ?? state
      setBusy(false)
      if (bound && head !== now.head) moveTo(now.head)
      else setError(done.error ?? 'That didn’t work.')
      onRefused?.()
      return
    }
    setBusy(false)
    forget()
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
          onChange={(e) => write({ text: e.target.value })}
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
              onChange={(id) => write({ verdict: id })}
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
      <Fold>
        {error && (
          <p className="f-git-pr-error" role="alert">
            {error}
          </p>
        )}
      </Fold>
    </section>
  )
}
