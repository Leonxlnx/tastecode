/**
 * Merge, on a pull request's page (TasteCode's, the classic client's merge box and its More
 * menu): a section under Status in the page's own look, a heading with a More button at its
 * end, then one white card with one line saying what can be done now and the control for it.
 *
 * Open and ready: how it merges (a chip that opens the ways the repository allows) and an ink
 * Merge that asks first, in place, naming the pull request and where it goes. Blocked by
 * what its base requires: Merge when ready (GitHub merges it once that has passed). Merging
 * by itself already: Turn off. A draft: Ready for review. Behind its base: Update branch.
 * Conflicts, or no write access: the line says so and offers nothing. Closed: Reopen. Merged:
 * nothing here (the page says it). More holds the rest: draft or ready, update the branch,
 * run the checks again, merge by itself, close.
 *
 * Everything is TasteCode's server's (engine/prs): read each time the page is and again after
 * each change; a merge is bound to the head commit there was when its question was asked, an
 * auto-merge and a review to the one read here.
 * What happened is said in the page's own notice; why something didn't is a line under the
 * card. Shown only with the engine, and only once the server has answered.
 */
import { Fold } from '../Fold'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PrAction, PrMergeMethod, PrState, PullRequest } from '@yolren/contracts'
import { ChoiceMenu, type Action, type Choice } from '../ChoiceMenu'
import { actOnPr, METHOD_WORDS, readPr } from '../features/git/prs'
import { real } from '../features/git/where'
import { BranchIcon, MergedIcon, PrClosedIcon, RefreshIcon, RunningIcon } from '../icons'
import { ChevronIcon, DotsIcon, PullRequestIcon } from '../pages/NavIcons'
import { Tip } from '../Tip'

type Known = { key: string; state?: PrState; error?: string }

/** Its base holds it back (a review or check it requires, or commits it lacks): there is
    something for Merge when ready to wait for. Waiting solves no conflicts. */
const waits = (state: PrState) =>
  (state.merge === 'blocked' || state.merge === 'behind') && state.mergeable !== 'conflicts'

/** What the line says and offers, for where the pull request stands. */
type Line = {
  title: string
  about: string
  /** The one thing to do: Merge (asks first), or a plain action. */
  act?: { kind: 'merge' } | { kind: 'do'; label: string; action: PrAction; ink?: boolean }
  /** The ways to merge show (a chip), for Merge and Merge when ready. */
  methods?: boolean
}

function lineOf(state: PrState, method: PrMergeMethod, repo: string): Line {
  const into = `Merge into ${state.base}`
  if (state.state === 'closed')
    return {
      title: 'Closed',
      about: 'Reopen it to merge it',
      ...(state.canPush || state.mine
        ? { act: { kind: 'do' as const, label: 'Reopen', action: { type: 'reopen' } as const } }
        : {}),
    }
  if (state.draft)
    return {
      title: 'Draft',
      about: 'It can merge once it’s ready for review',
      ...(state.canPush || state.mine
        ? {
            act: {
              kind: 'do' as const,
              label: 'Ready for review',
              action: { type: 'draft', draft: false } as const,
            },
          }
        : {}),
    }
  if (!state.canPush) return { title: into, about: `Merging it needs write access to ${repo}` }
  if (state.autoMerge)
    return {
      title: 'Merges by itself',
      about: `${METHOD_WORDS[state.autoMerge].label} into ${state.base}, once what it requires has passed`,
      act: {
        kind: 'do',
        label: 'Turn off',
        action: { type: 'auto-merge', head: state.head },
      },
    }
  if (state.mergeable === 'conflicts')
    return { title: into, about: `Not until its conflicts with ${state.base} are resolved` }
  if (state.merge === 'behind')
    return {
      title: into,
      about: `Its branch is behind ${state.base}`,
      act: {
        kind: 'do',
        label: 'Update branch',
        action: { type: 'update-branch', rebase: false },
      },
    }
  if (state.merge === 'blocked')
    return {
      title: into,
      about: `Once the reviews and checks ${state.base} requires have passed`,
      methods: true,
      act: {
        kind: 'do',
        label: 'Merge when ready',
        ink: true,
        action: { type: 'auto-merge', method, head: state.head },
      },
    }
  return {
    title: into,
    about: state.deletesBranch ? 'Its branch is deleted afterwards' : METHOD_WORDS[method].detail,
    methods: true,
    act: { kind: 'merge' },
  }
}

export function PrActions({
  pr,
  reads,
  onSay,
  onChanged,
  onRefused,
}: {
  pr: PullRequest
  /** Counts the page's reads: with each, what can be done is read again. */
  reads: number
  /** The page's notice: what happened. */
  onSay: (text: string) => void
  /** Something changed on GitHub: the page reads its list again. */
  onChanged?: (() => void) | undefined
  /** GitHub refused: it isn't as the page shows it. */
  onRefused?: (() => void) | undefined
}) {
  const key = `${pr.repo}#${pr.number}`
  const [known, setKnown] = useState<Known | null>(null)
  const [asks, setAsks] = useState(0)
  /** The next read goes past the server's short cache. */
  const fresh = useRef(false)
  const [method, setMethod] = useState<PrMergeMethod | null>(null)
  // The merge's question, in place: asked, or being done. `head`: what it was asked about, so
  // commits that come while it is up are never merged unseen.
  const [ask, setAsk] = useState<{ head: string; busy: boolean } | null>(null)
  const [doing, setDoing] = useState<string | null>(null)
  const [error, setError] = useState<{ key: string; text: string } | null>(null)
  const [menu, setMenu] = useState<{ which: 'method' | 'more'; fromKeys: boolean } | null>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  // The question takes the place of the button that asks it: the keyboard goes there with it, and
  // back to that button when nothing is merged.
  const question = useRef<HTMLDivElement>(null)
  const asker = useRef<HTMLButtonElement>(null)
  const goBack = useRef(false)
  const asked = ask !== null
  useLayoutEffect(() => {
    if (asked) question.current?.querySelector('button')?.focus({ preventScroll: true })
    else if (goBack.current) asker.current?.focus({ preventScroll: true })
    goBack.current = false
  }, [asked])
  const dontMerge = () => {
    goBack.current = true
    setAsk(null)
  }

  useEffect(() => {
    if (!real()) return
    let live = true
    const past = fresh.current
    fresh.current = false
    void readPr(pr.repo, pr.number, past).then((answer) => {
      // An answer missed takes nothing away: what was read last still stands, and GitHub
      // refuses what no longer does.
      if (live) setKnown((was) => (!answer.state && was?.state ? was : { key, ...answer }))
    })
    return () => {
      live = false
    }
  }, [key, pr.repo, pr.number, reads, asks])
  const again = () => {
    fresh.current = true
    setAsks((n) => n + 1)
  }

  const mine = known?.key === key ? known : null
  // Its answer comes after the page's: its room opens over what is under it.
  if (!real() || !mine) return <Fold />
  const failed = error?.key === key ? error.text : null

  if (mine.error || !mine.state)
    return (
      <Fold>
        <section className="yl-prd__section f-git-pr">
          <h3 className="yl-prd__heading">Merge</h3>
          <p className="f-git-pr-error" role="alert">
            {mine.error}
            <button
              className="yl-set__btn"
              onClick={() => {
                again()
                // Details and Review had no answer either: the page reads again, and they with it.
                onChanged?.()
              }}
            >
              Try again
            </button>
          </p>
        </section>
      </Fold>
    )

  const state = mine.state
  if (state.state === 'merged') return <Fold />
  const chosen: PrMergeMethod =
    method && state.methods.includes(method) ? method : (state.methods[0] ?? 'merge')
  const line = lineOf(state, chosen, pr.repo)
  const busy = doing !== null || ask?.busy === true

  const run = async (action: PrAction, what: string) => {
    setDoing(what)
    setError(null)
    const done = await actOnPr(pr.repo, pr.number, action)
    setDoing(null)
    // Refused too: it has commits, conflicts or a state this page doesn't know of, and asked
    // about the old ones again it would be refused again.
    again()
    if (!done.ok) {
      setError({ key, text: done.error ?? 'That didn’t work.' })
      onRefused?.()
      return
    }
    if (done.message) onSay(done.message)
    onChanged?.()
  }

  const merge = async (head: string) => {
    setAsk({ head, busy: true })
    await run({ type: 'merge', method: chosen, head }, 'merge')
    setAsk(null)
  }

  const open = state.state === 'open'
  const canChange = state.canPush || state.mine
  const moreChoices: Choice[] = open
    ? [
        ...(canChange
          ? [
              {
                id: 'draft',
                label: state.draft ? 'Ready for review' : 'Convert to draft',
                icon: <PullRequestIcon />,
              },
              { id: 'update', label: 'Update branch', icon: <BranchIcon /> },
            ]
          : []),
        // GitHub lets only those with write access start checks.
        ...(state.canPush && state.failing > 0
          ? [{ id: 'rerun-failed', label: 'Run failed checks again', icon: <RefreshIcon /> }]
          : []),
        ...(state.canPush && state.checks > 0
          ? [{ id: 'rerun', label: 'Run all checks again', icon: <RefreshIcon /> }]
          : []),
        // Only while its base holds it back: GitHub merges a pull request that lacks nothing at
        // once, and that is Merge's to ask about.
        ...(state.canPush && !state.draft && (state.autoMerge || waits(state))
          ? [
              {
                id: 'auto',
                label: 'Merge when ready',
                icon: <MergedIcon />,
                on: state.autoMerge !== undefined,
              },
            ]
          : []),
      ]
    : []
  const moreActions: Action[] =
    open && canChange
      ? [
          {
            id: 'close',
            label: 'Close pull request',
            icon: <PrClosedIcon />,
            confirm: {
              detail: 'It can be opened again later. Its branch stays as it is.',
              verb: 'Close',
              busy: doing === 'close' ? 'Closing…' : undefined,
            },
            onSelect: () => {
              void run({ type: 'close' }, 'close').then(() => setMenu(null))
            },
          },
        ]
      : []
  const pickMore = (id: string) => {
    setMenu(null)
    if (id === 'draft') void run({ type: 'draft', draft: !state.draft }, id)
    else if (id === 'update') void run({ type: 'update-branch', rebase: false }, id)
    else if (id === 'rerun-failed') void run({ type: 'rerun', failedOnly: true }, id)
    else if (id === 'rerun') void run({ type: 'rerun', failedOnly: false }, id)
    else if (id === 'auto')
      void run(
        state.autoMerge
          ? { type: 'auto-merge', head: state.head }
          : { type: 'auto-merge', method: chosen, head: state.head },
        id,
      )
  }
  const hasMore = moreChoices.length + moreActions.length > 0

  return (
    <Fold>
      <section className="yl-prd__section f-git-pr">
        <h3 className="yl-prd__heading">
          Merge
          {hasMore && (
            <button
              ref={more}
              className="nd-top__icon yl-tool f-git-pr-more"
              aria-label="More"
              aria-haspopup="menu"
              aria-expanded={menu?.which === 'more' || undefined}
              disabled={busy}
              onClick={(e) =>
                setMenu((was) =>
                  was?.which === 'more' ? null : { which: 'more', fromKeys: e.detail === 0 },
                )
              }
            >
              <DotsIcon />
              <Tip label="More" end />
            </button>
          )}
        </h3>
        <div className="yl-prd__box">
          <div className="yl-prd__status" data-open={ask ? '' : undefined}>
            <div className="yl-prd__statusrow">
              <span className="yl-prd__mark">
                {busy ? (
                  <RunningIcon kind="chase" />
                ) : state.state === 'closed' ? (
                  <PrClosedIcon size={14} />
                ) : (
                  <MergedIcon size={14} />
                )}
              </span>
              <span className="yl-prd__words">
                <span className="yl-prd__what">{line.title}</span>
                <span className="yl-prd__about">{line.about}</span>
              </span>
              {/* While the question is asked, its buttons stand in for these. */}
              {!ask && line.methods && state.methods.length > 1 && (
                <button
                  ref={chip}
                  className="yl-chip yl-hov"
                  aria-label={`How it merges: ${METHOD_WORDS[chosen].label}`}
                  aria-haspopup="menu"
                  aria-expanded={menu?.which === 'method' || undefined}
                  disabled={busy}
                  onClick={(e) =>
                    setMenu((was) =>
                      was?.which === 'method'
                        ? null
                        : { which: 'method', fromKeys: e.detail === 0 },
                    )
                  }
                >
                  {METHOD_WORDS[chosen].label}
                  <ChevronIcon size={14} className="yl-chip__chevron" />
                </button>
              )}
              {line.act?.kind === 'merge' ? (
                !ask && (
                  <button
                    ref={asker}
                    className="yl-np__btn f-git-pr-go"
                    data-ink=""
                    disabled={busy}
                    aria-expanded={ask !== null}
                    onClick={() => setAsk({ head: state.head, busy: false })}
                  >
                    Merge
                  </button>
                )
              ) : line.act?.kind === 'do' ? (
                <button
                  className={`yl-np__btn f-git-pr-go${line.act.ink ? '' : ' f-git-pr-quiet yl-hov'}`}
                  {...(line.act.ink ? { 'data-ink': '' } : {})}
                  disabled={busy}
                  onClick={() => {
                    if (line.act?.kind === 'do') void run(line.act.action, 'line')
                  }}
                >
                  {line.act.label}
                </button>
              ) : null}
            </div>
            <div className="yl-acc" data-open={ask ? '' : undefined} inert={!ask}>
              <div className="yl-acc__inner">
                <div
                  ref={question}
                  className="f-git-pr-ask"
                  role="group"
                  aria-label="Merge"
                  onKeyDown={(e) => {
                    // Only out of the question: the page's own Escape goes back to the list.
                    if (e.key !== 'Escape') return
                    e.preventDefault()
                    if (!busy) dontMerge()
                  }}
                >
                  <p className="yl-cm__confirm-text">
                    Merge #{pr.number} into {state.base}? {METHOD_WORDS[chosen].detail}.
                    {state.deletesBranch ? ` ${state.branch} is deleted after.` : ''}
                  </p>
                  <div className="yl-cm__confirm-actions">
                    <button className="yl-cm__btn" disabled={busy} onClick={dontMerge}>
                      Cancel
                    </button>
                    <button
                      className="yl-cm__btn yl-cm__btn--ink"
                      disabled={busy}
                      aria-label={ask?.busy ? 'Merging…' : undefined}
                      data-busy={ask?.busy ? '' : undefined}
                      onClick={() => ask && void merge(ask.head)}
                    >
                      <span className="yl-cm__btn-text">Merge</span>
                      {ask?.busy && <RunningIcon kind="chase" />}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <Fold>
          {failed && (
            <p className="f-git-pr-error" role="alert">
              {failed}
            </p>
          )}
        </Fold>
        <ChoiceMenu
          open={menu?.which === 'method'}
          fromKeys={menu?.fromKeys ?? false}
          anchor={chip}
          label="How it merges"
          width={264}
          twoLine
          choices={state.methods.map((one) => ({
            id: one,
            label: METHOD_WORDS[one].label,
            detail: METHOD_WORDS[one].detail,
            icon: <MergedIcon />,
          }))}
          value={chosen}
          onPick={(id) => setMethod(id as PrMergeMethod)}
          onClose={(returnFocus) => {
            setMenu(null)
            if (returnFocus) chip.current?.focus({ preventScroll: true })
          }}
        />
        <ChoiceMenu
          open={menu?.which === 'more'}
          fromKeys={menu?.fromKeys ?? false}
          anchor={more}
          label="More"
          width={248}
          choices={moreChoices}
          value=""
          actions={moreActions}
          onPick={pickMore}
          onClose={(returnFocus) => {
            setMenu(null)
            if (returnFocus) more.current?.focus({ preventScroll: true })
          }}
        />
      </section>
    </Fold>
  )
}
