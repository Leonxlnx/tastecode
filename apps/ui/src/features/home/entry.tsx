/** What New chat's two looks share of a chat: its state, what it said, its name for a screen reader. */
import type { ReactNode } from 'react'
import { FailedIcon, WaitingIcon } from '../../icons'
import type { HomeEntry } from './data'
import type { Reason } from './order'
import { ASK_WORDS, REASON_WORDS, type StartId } from './words'

/** An agent at work: three cells of the bands' own light, one after the other. */
const Busy = () => (
  <span className="f-home__busy" aria-hidden>
    <i />
    <i />
    <i />
  </span>
)

/** Its state, with the word and the sidebar's own sign for it. A chat at rest has none. */
export function Mark({ reason }: { reason: Reason }) {
  if (reason === 'latest') return null
  return (
    <span className="f-home__mark" data-reason={reason}>
      {reason === 'waiting' && <WaitingIcon size={13} />}
      {reason === 'news' && <span className="yl-dot" aria-hidden />}
      {reason === 'failed' && <FailedIcon size={14} />}
      {reason === 'running' && <Busy />}
      {REASON_WORDS[reason]}
    </span>
  )
}

/** What it waits for, in words, with the command or file itself as code; else what was said last.
    `brief`: the command alone. */
export function Said({ entry, brief = false }: { entry: HomeEntry; brief?: boolean }) {
  if (entry.kind === 'start') return <>{entry.line}</>
  const { ask, line } = entry.chat
  if (ask === 'approval' && line)
    return (
      <>
        {!brief && <span>{ASK_WORDS.approval} </span>}
        <code>{line}</code>
      </>
    )
  if (ask === 'plan' && line)
    return (
      <>
        {ASK_WORDS.plan} {line}
      </>
    )
  return <>{line}</>
}

/** Where a chat is and when it last moved. */
export function Facts({ entry }: { entry: HomeEntry }) {
  if (entry.kind === 'start') return null
  const { folder } = entry.chat
  return (
    <>
      {folder && <span className="f-home__folder">{folder}</span>}
      <span className="f-home__age">{entry.age}</span>
    </>
  )
}

/** The small print, in one order everywhere: its state, its project, its time, then the words.
    `said`: whether the words are on this line; a large band has them on the next one. */
export function SmallLine({
  entry,
  said = true,
  brief = false,
}: {
  entry: HomeEntry
  said?: boolean
  brief?: boolean
}) {
  return (
    <>
      {entry.kind === 'chat' && <Mark reason={entry.reason} />}
      <Facts entry={entry} />
      {said && lineOf(entry) && (
        <span className="f-home__line">
          <Said entry={entry} brief={brief} />
        </span>
      )}
    </>
  )
}

/** Drawn for these titles, all four alike: one line as heavy as the letters beside it, in a box as
    high as a capital. */
const SIGNS: Record<StartId, ReactNode> = {
  folder: <path d="M2 17V4.6h5.7l2.1 2.7H18V17z" />,
  clone: <path d="M10 2v10.6M5.3 8.4 10 13l4.7-4.6M2 17.6h16" />,
  import: <path d="M2 3.4h16v10.4H9.4L5.6 17.6v-3.8H2z" />,
  project: <path d="M10 2.4v15.2M2.4 10h15.2" />,
}

/** A way to begin has its sign before its name; a chat never has one, so the two are told apart. */
export const StartMark = ({ id }: { id: StartId }) => (
  <span className="f-home__sign" aria-hidden>
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.5">
      {SIGNS[id]}
    </svg>
  </span>
)

/** Everything on it but its line, in the order it matters. */
export const nameOf = (entry: HomeEntry) =>
  entry.kind === 'start'
    ? entry.title
    : [entry.title, REASON_WORDS[entry.reason], entry.chat.folder, entry.age]
        .filter(Boolean)
        .join(', ')

export function lineOf(entry: HomeEntry): string | undefined {
  if (entry.kind === 'start') return entry.line
  const { ask, line } = entry.chat
  return ask && ask !== 'question' && line ? `${ASK_WORDS[ask]} ${line}` : line
}
