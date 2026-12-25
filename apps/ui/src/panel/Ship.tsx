/**
 * Ship's form at the foot of Changes: commit what it lists, push the branch and open its pull
 * request in one go (features/commit/ship.ts runs the chain). Built as the pull request's form
 * next to it is (panel/Commit.tsx: the side chat's box, the route row, the Draft switch, the
 * foot's buttons), with one more line while it runs: the steps, each with the Pull requests
 * list's own marks.
 *
 * On the repository's default branch it starts a new branch first, named from the chat's
 * title and editable. The message is the commit's; its first line is the pull request's title,
 * the rest its description. Nothing runs while the chat's turn does.
 */
import type { RepoState } from '@yolren/contracts'
import { useEffect, useRef, type KeyboardEvent } from 'react'
import { footOf, setFoot, type Chosen, type ShipRun } from '../features/commit/foot'
import {
  branchProblem,
  goalOf,
  onDefaultBranch,
  ship,
  SHIP_WORDS,
  type ShipResult,
  type ShipStep,
} from '../features/commit/ship'
import { request } from '../host'
import { BranchIcon, CheckDiscIcon, RunningIcon } from '../icons'
import { PullRequestIcon } from '../pages/NavIcons'
import { Tip } from '../Tip'

const MAC = window.yolren
  ? window.yolren.platform === 'darwin'
  : navigator.userAgent.includes('Mac')
const SUBMIT_KEYS = MAC ? '⌘↩' : 'Ctrl Enter'

export function ShipForm({
  path,
  active,
  chat,
  run,
  branch,
  state,
  only,
  blocked,
  onDone,
  onCancel,
}: {
  /** The folder Changes lists. */
  path: string
  /** The tool is up. Another window tab can hold the same form, out of sight. */
  active: boolean
  /** The chat on the card, when it works in that folder. */
  chat: string | undefined
  /** The form as it is kept for the folder, also while the panel shows another. */
  run: ShipRun
  branch: string | undefined
  state: RepoState | null
  /** What is chosen for the commit; undefined: every change. */
  only: Chosen | undefined
  /** The chat's turn runs: nothing starts until it ends. */
  blocked: boolean
  onDone: (result: ShipResult, message: string) => void
  onCancel: () => void
}) {
  // Fixed once Ship runs: the branch it starts moves the folder off the default branch, and the
  // form must keep showing the plan it runs.
  const { plan, name, message, draft, drafting = false, draftError, step = null, done = [] } = run
  const base = plan ? plan.base : onDefaultBranch(branch, state)
  const into = plan ? plan.into : state?.defaultBranch
  const goal = plan ? plan.goal : goalOf(state, state?.defaultBranch)
  const change = (some: Partial<ShipRun>) => {
    const now = footOf(path).ship
    if (now) setFoot(path, { ship: { ...now, ...some } })
  }
  const field = useRef<HTMLTextAreaElement>(null)
  const place = { path, ...(chat ? { inChat: chat } : {}) }

  // An empty message is drafted at once, as the commit box's Draft would: by the form in front,
  // once, as it opens.
  const opened = useRef(false)
  useEffect(() => {
    if (!active || opened.current) return
    opened.current = true
    if (drafting) return
    if (message.trim()) return field.current?.focus()
    change({ drafting: true, draftError: null })
    void request((id) => ({ type: 'repo.draft', id, ...place, ...only }), 'repo.drafted').then(
      (answer) => {
        const typed = footOf(path).ship?.message ?? ''
        change({
          drafting: false,
          ...(answer.message
            ? { message: typed.trim() ? typed : answer.message }
            : { draftError: answer.error ?? SHIP_WORDS.fallback }),
        })
        field.current?.focus()
      },
    )
  }, [active])

  const busy = step !== null
  const problem = base ? branchProblem(name, base) : null
  const ready = message.trim().length > 0 && !problem && !busy && !blocked && !drafting

  const steps: ShipStep[] = [...(base ? (['branch'] as const) : []), 'commit', 'push', 'pr']

  const submit = async () => {
    if (!ready) return
    const text = message
    change({
      plan: {
        ...(base ? { base } : {}),
        ...(into ? { into } : {}),
        ...(goal ? { goal } : {}),
      },
      done: [],
    })
    const result = await ship(
      {
        ...(base ? { branch: name.trim() } : {}),
        message: text,
        ...only,
        draft,
        ...(state?.into ? { into: state.into } : {}),
      },
      place,
      request,
      (now) => change({ step: now, done: steps.slice(0, steps.indexOf(now)) }),
    )
    onDone(result, text)
  }

  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      void submit()
    } else if (e.key === 'Escape' && !busy) {
      e.preventDefault()
      onCancel()
    }
  }

  return (
    <form
      className="yl-side__box f-commit-box f-commit-form"
      aria-label={SHIP_WORDS.shipHint}
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <div className="f-commit-route">
        {base ? <BranchIcon size={14} /> : <PullRequestIcon size={14} />}
        {base ? (
          <input
            className="f-commit-title f-ship-branch"
            value={name}
            maxLength={200}
            placeholder={SHIP_WORDS.newBranch}
            aria-label={SHIP_WORDS.newBranch}
            spellCheck={false}
            autoComplete="off"
            readOnly={busy}
            onChange={(e) => change({ name: e.target.value.replace(/\s+/g, '-') })}
            onKeyDown={keys}
          />
        ) : (
          <code>{branch}</code>
        )}
        {goal && (
          <>
            <span>into</span>
            <code>{goal}</code>
          </>
        )}
      </div>
      {base && (problem || base === into) && (
        <p className="f-ship-hint">{problem ?? SHIP_WORDS.branchHint(base)}</p>
      )}
      <textarea
        ref={field}
        className="yl-side__field"
        value={message}
        rows={2}
        placeholder={drafting ? 'Drafting…' : SHIP_WORDS.message}
        aria-label={SHIP_WORDS.message}
        spellCheck
        readOnly={busy || drafting}
        onChange={(e) => change({ message: e.target.value })}
        onKeyDown={keys}
      />
      {draftError && !message.trim() && (
        <p className="f-ship-hint" role="alert">
          {draftError}
        </p>
      )}
      {busy ? (
        <ol className="f-ship-steps" aria-label="Ship steps" aria-live="polite">
          {steps.map((one) => (
            <li key={one} data-state={one === step ? 'run' : done.includes(one) ? 'done' : 'wait'}>
              {one === step ? (
                <RunningIcon kind="chase" />
              ) : done.includes(one) ? (
                <CheckDiscIcon />
              ) : (
                <span className="f-ship-dot" aria-hidden />
              )}
              {SHIP_WORDS.steps[one]}
            </li>
          ))}
        </ol>
      ) : (
        <div className="yl-side__tools">
          <button
            type="button"
            role="switch"
            aria-checked={draft}
            className="f-commit-switch yl-hov"
            onClick={() => change({ draft: !draft })}
          >
            <span className="yl-switch" data-on={draft ? '' : undefined} aria-hidden />
            {SHIP_WORDS.asDraft}
          </button>
          <span className="yl-side__gap" />
          <button type="button" className="f-commit-btn yl-hov" onClick={onCancel}>
            {SHIP_WORDS.cancel}
          </button>
          <button
            className="f-commit-btn yl-tipped"
            data-ink=""
            disabled={!ready}
            aria-label={SHIP_WORDS.shipHint}
          >
            {SHIP_WORDS.ship}
            <Tip label={SHIP_WORDS.shipHint} keys={SUBMIT_KEYS} above end />
          </button>
        </div>
      )}
    </form>
  )
}
