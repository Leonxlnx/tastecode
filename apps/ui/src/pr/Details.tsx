/**
 * Details, on a pull request's page (TasteCode's, the classic client's side rows): who's asked
 * to review it, who it's assigned to, its labels, its milestone and the branch it goes into,
 * each a row whose value is the button that changes it: its arrow right beside it, its menu under it. Reviewers, assignees and
 * labels are switches in their menu (each flip goes to GitHub at once, the menu left open);
 * the milestone and the branch are one pick each. What can be picked is read from GitHub each
 * time a menu opens (`pr.options`, which the server answers from a short cache); the last
 * complete answer shows until that one comes.
 *
 * Shown only with the engine, only for a pull request that's open, and only once the server
 * has said who and what it has. Without write access it reads, and changes nothing.
 */
import { Fold } from '../Fold'
import { useEffect, useRef, useState } from 'react'
import type { PrDetails, PrOptions, PullRequest } from '@yolren/contracts'
import { ChoiceMenu, type Choice } from '../ChoiceMenu'
import { actOnPr, readPr, readPrOptions } from '../features/git/prs'
import { real } from '../features/git/where'
import { Avatar } from '../Avatar'
import { BranchIcon, ListIcon, RunningIcon, TaskOpenIcon } from '../icons'
import { ChevronIcon } from '../pages/NavIcons'

type Field = 'reviewers' | 'assignees' | 'labels' | 'milestone' | 'base'

const ROWS: { id: Field; label: string; search: string }[] = [
  { id: 'reviewers', label: 'Reviewers', search: 'Find a person' },
  { id: 'assignees', label: 'Assignees', search: 'Find a person' },
  { id: 'labels', label: 'Labels', search: 'Find a label' },
  { id: 'milestone', label: 'Milestone', search: 'Find a milestone' },
  { id: 'base', label: 'Into', search: 'Find a branch' },
]

/** The last complete answer for each repository: what a menu shows while it is read again. */
const kept = new Map<string, PrOptions>()

/** The list of `PrOptions` each row picks from. */
const LISTS = {
  reviewers: 'reviewers',
  assignees: 'assignees',
  labels: 'labels',
  milestone: 'milestones',
  base: 'bases',
} as const satisfies Record<Field, keyof PrOptions>

/** The new answer, with the last known list where GitHub kept one back. */
function withKnown(next: PrOptions, known: PrOptions | null): PrOptions {
  if (!known) return next
  const lists = { ...next }
  for (const list of next.missing) lists[list] = known[list]
  return lists
}

/** GitHub kept a row's list back and none is known: said under the card. */
const UNREAD: Record<Field, string> = {
  reviewers: 'GitHub didn’t say who can review.',
  assignees: 'GitHub didn’t say who can be assigned.',
  labels: 'GitHub didn’t give its labels.',
  milestone: 'GitHub didn’t give its milestones.',
  base: 'GitHub didn’t give its branches.',
}

function shown(details: PrDetails, field: Field): string {
  if (field === 'base') return details.base
  if (field === 'milestone') return details.milestone ?? ''
  return details[field].join(', ')
}

export function PrDetailsSection({
  pr,
  reads,
  onSay,
  onChanged,
}: {
  pr: PullRequest
  /** Counts the page's reads: with each, this is read again. */
  reads: number
  onSay: (text: string) => void
  onChanged?: (() => void) | undefined
}) {
  const [details, setDetails] = useState<PrDetails | null>(null)
  const [canChange, setCanChange] = useState(false)
  const [asks, setAsks] = useState(0)
  /** The next read goes past the server's short cache. */
  const fresh = useRef(false)
  const [options, setOptions] = useState<PrOptions | null>(() => kept.get(pr.repo) ?? null)
  const [open, setOpen] = useState<{ field: Field; fromKeys: boolean } | null>(null)
  const [busy, setBusy] = useState<Field | null>(null)
  const [error, setError] = useState<string | null>(null)
  const anchors = useRef(new Map<Field, HTMLButtonElement | null>())
  const anchor = useRef<HTMLButtonElement | null>(null)
  /** Changes on their way: until the last one's answer, what was picked here is newer. */
  const changing = useRef(0)

  useEffect(() => {
    if (!real()) return
    let live = true
    const past = fresh.current
    fresh.current = false
    void readPr(pr.repo, pr.number, past).then((answer) => {
      if (!live || changing.current > 0 || !answer.state?.details) return
      setDetails(answer.state.details)
      setCanChange(answer.state.canPush && answer.state.state === 'open')
    })
    return () => {
      live = false
    }
  }, [pr.repo, pr.number, reads, asks])

  // What can be picked is there before a menu asks for it: one that opened with a row or two and
  // then grew to twenty jumped about.
  useEffect(() => {
    if (!canChange || kept.has(pr.repo)) return
    let live = true
    void readPrOptions(pr.repo).then(({ options: next }) => {
      if (!next || next.missing.length > 0 || kept.has(pr.repo)) return
      kept.set(pr.repo, next)
      if (live) setOptions(next)
    })
    return () => {
      live = false
    }
  }, [canChange, pr.repo])

  if (!real() || !details || pr.state === 'merged' || pr.state === 'closed') return null

  const openMenu = (field: Field, fromKeys: boolean) => {
    anchor.current = anchors.current.get(field) ?? null
    setOpen(open?.field === field ? null : { field, fromKeys })
    if (open?.field === field) return
    setError(null)
    void readPrOptions(pr.repo).then(({ options: next, error: why }) => {
      const known = kept.get(pr.repo) ?? null
      if (next?.missing.length === 0) kept.set(pr.repo, next)
      if (next) setOptions(withKnown(next, known))
      // What was known still shows: a failed read is only worth a word where nothing does.
      if (known) return
      if (!next) setError(why ?? 'GitHub didn’t answer.')
      else if (next.missing.includes(LISTS[field])) setError(UNREAD[field])
    })
  }

  const change = async (field: Field, run: () => ReturnType<typeof actOnPr>, undo?: () => void) => {
    setBusy(field)
    setError(null)
    changing.current += 1
    const done = await run()
    changing.current -= 1
    if (changing.current === 0) setBusy(null)
    if (done.ok) {
      if (done.message) onSay(done.message)
      onChanged?.()
    } else {
      undo?.()
      setError(done.error ?? 'That didn’t work.')
    }
    fresh.current = true
    setAsks((n) => n + 1)
  }

  const flip = (field: 'reviewers' | 'assignees' | 'labels', name: string) => {
    const on = !details[field].includes(name)
    // On top of what the row shows by then: another pick may have come or gone meanwhile.
    const put = (there: boolean) =>
      setDetails((was) => {
        if (!was) return was
        const others = was[field].filter((one) => one !== name)
        return { ...was, [field]: there ? [...others, name] : others }
      })
    // Shown at once; GitHub's answer reads it again.
    put(on)
    void change(
      field,
      () =>
        actOnPr(pr.repo, pr.number, {
          type: 'details',
          field,
          add: on ? [name] : [],
          remove: on ? [] : [name],
        }),
      () => put(!on),
    )
  }

  const field = open?.field
  const choices: Choice[] = !field
    ? []
    : field === 'base'
      ? (options?.bases ?? [details.base]).map((name) => ({
          id: name,
          label: name,
          icon: <BranchIcon />,
        }))
      : field === 'milestone'
        ? [
            { id: '', label: 'None', icon: <TaskOpenIcon /> },
            ...(options?.milestones ?? []).map((name) => ({
              id: name,
              label: name,
              icon: <TaskOpenIcon />,
            })),
          ]
        : [
            ...new Set([
              ...details[field],
              // GitHub takes no review from the author, who is among those it lists.
              ...(options?.[field] ?? []).filter(
                (name) => field !== 'reviewers' || name.toLowerCase() !== pr.author.toLowerCase(),
              ),
            ]),
          ].map((name) => ({
            id: name,
            label: name,
            icon: field === 'labels' ? <ListIcon /> : <Avatar who={name} size={16} />,
            on: details[field].includes(name),
          }))

  return (
    <section className="yl-prd__section f-git-pr">
      <h3 className="yl-prd__heading">Details</h3>
      <div className="yl-prd__box">
        {ROWS.map((row) => {
          const value = shown(details, row.id)
          return (
            <div key={row.id} className="f-git-detail">
              <span className="f-git-detail-label">{row.label}</span>
              <button
                ref={(el) => void anchors.current.set(row.id, el)}
                className="f-git-detail-pick yl-hov"
                aria-label={`${row.label}: ${value || 'None'}`}
                aria-haspopup="menu"
                aria-expanded={open?.field === row.id || undefined}
                disabled={!canChange || busy !== null}
                onClick={(e) => openMenu(row.id, e.detail === 0)}
              >
                <span className="f-git-detail-value" data-none={value ? undefined : ''}>
                  {value || 'None'}
                </span>
                {busy === row.id ? (
                  <RunningIcon kind="chase" />
                ) : (
                  canChange && <ChevronIcon size={14} />
                )}
              </button>
            </div>
          )
        })}
      </div>
      <Fold>
        {error && (
          <p className="f-git-pr-error" role="alert">
            {error}
          </p>
        )}
      </Fold>
      <ChoiceMenu
        open={open !== null}
        fromKeys={open?.fromKeys ?? false}
        anchor={anchor}
        label={ROWS.find((row) => row.id === field)?.label ?? ''}
        width={256}
        search={ROWS.find((row) => row.id === field)?.search ?? ''}
        choices={choices}
        value={
          field === 'base' ? details.base : field === 'milestone' ? (details.milestone ?? '') : ''
        }
        onPick={(id) => {
          if (!field) return
          if (field === 'reviewers' || field === 'assignees' || field === 'labels')
            return flip(field, id)
          setOpen(null)
          if (field === 'base' && id !== details.base)
            void change('base', () => actOnPr(pr.repo, pr.number, { type: 'base', base: id }))
          if (field === 'milestone' && id !== (details.milestone ?? ''))
            void change('milestone', () =>
              actOnPr(pr.repo, pr.number, { type: 'milestone', milestone: id || null }),
            )
        }}
        onClose={(returnFocus) => {
          setOpen(null)
          if (returnFocus) anchor.current?.focus({ preventScroll: true })
        }}
      />
    </section>
  )
}
