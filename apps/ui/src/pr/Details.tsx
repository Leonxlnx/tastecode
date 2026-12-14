/**
 * Details, on a pull request's page (TasteCode's, the classic client's side rows): who's asked
 * to review it, who it's assigned to, its labels, its milestone and the branch it goes into,
 * each a row of the page's own kind that opens a menu to change it. Reviewers, assignees and
 * labels are switches in their menu (each flip goes to GitHub at once, the menu left open);
 * the milestone and the branch are one pick each. What can be picked is read from GitHub the
 * first time a menu opens (`pr.options`), and kept for the page's life.
 *
 * Shown only with the engine, only for a pull request that's open, and only once the server
 * has said who and what it has. Without write access it reads, and changes nothing.
 */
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

/** Options kept per repository for the page's life. */
const kept = new Map<string, PrOptions>()

function shown(details: PrDetails, field: Field): string {
  if (field === 'base') return details.base
  if (field === 'milestone') return details.milestone ?? ''
  return details[field].join(', ')
}

export function PrDetailsSection({
  pr,
  onSay,
  onChanged,
}: {
  pr: PullRequest
  onSay: (text: string) => void
  onChanged?: (() => void) | undefined
}) {
  const [details, setDetails] = useState<PrDetails | null>(null)
  const [canChange, setCanChange] = useState(false)
  const [fresh, setFresh] = useState(0)
  const [options, setOptions] = useState<PrOptions | null>(() => kept.get(pr.repo) ?? null)
  const [open, setOpen] = useState<{ field: Field; fromKeys: boolean } | null>(null)
  const [busy, setBusy] = useState<Field | null>(null)
  const [error, setError] = useState<string | null>(null)
  const anchors = useRef(new Map<Field, HTMLButtonElement | null>())
  const anchor = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!real()) return
    let live = true
    void readPr(pr.repo, pr.number, fresh > 0).then((answer) => {
      if (!live || !answer.state?.details) return
      setDetails(answer.state.details)
      setCanChange(answer.state.canPush && answer.state.state === 'open')
    })
    return () => {
      live = false
    }
  }, [pr.repo, pr.number, pr.updated, fresh])

  if (!real() || !details || pr.state === 'merged' || pr.state === 'closed') return null

  const openMenu = (field: Field, fromKeys: boolean) => {
    anchor.current = anchors.current.get(field) ?? null
    setOpen((was) => (was?.field === field ? null : { field, fromKeys }))
    if (!options)
      void readPrOptions(pr.repo).then((answer) => {
        if (answer.options) {
          kept.set(pr.repo, answer.options)
          setOptions(answer.options)
        } else setError(answer.error ?? 'GitHub didn’t answer.')
      })
  }

  const change = async (field: Field, run: () => ReturnType<typeof actOnPr>) => {
    setBusy(field)
    setError(null)
    const done = await run()
    setBusy(null)
    if (!done.ok) return setError(done.error ?? 'That didn’t work.')
    if (done.message) onSay(done.message)
    setFresh((at) => at + 1)
    onChanged?.()
  }

  const flip = (field: 'reviewers' | 'assignees' | 'labels', name: string) => {
    const on = details[field].includes(name)
    // Shown at once; GitHub's answer reads it again.
    setDetails({
      ...details,
      [field]: on ? details[field].filter((one) => one !== name) : [...details[field], name],
    })
    void change(field, () =>
      actOnPr(pr.repo, pr.number, {
        type: 'details',
        field,
        add: on ? [] : [name],
        remove: on ? [name] : [],
      }),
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
        : [...new Set([...details[field], ...((options?.[field] ?? []) as string[])])].map(
            (name) => ({
              id: name,
              label: name,
              icon: field === 'labels' ? <ListIcon /> : <Avatar who={name} size={16} />,
              on: details[field].includes(name),
            }),
          )

  return (
    <section className="yl-prd__section f-git-pr">
      <h3 className="yl-prd__heading">Details</h3>
      <div className="yl-prd__box">
        {ROWS.map((row) => {
          const value = shown(details, row.id)
          return (
            <button
              key={row.id}
              ref={(el) => void anchors.current.set(row.id, el)}
              className="yl-prd__item yl-hov f-git-detail"
              aria-haspopup="menu"
              aria-expanded={open?.field === row.id || undefined}
              disabled={!canChange || busy !== null}
              onClick={(e) => openMenu(row.id, e.detail === 0)}
            >
              <span className="f-git-detail-label">{row.label}</span>
              <span className="f-git-detail-value" data-none={value ? undefined : ''}>
                {value || 'None'}
              </span>
              {busy === row.id ? (
                <RunningIcon kind="chase" />
              ) : (
                canChange && <ChevronIcon size={14} />
              )}
            </button>
          )
        })}
      </div>
      {error && (
        <p className="f-git-pr-error" role="alert">
          {error}
        </p>
      )}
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
