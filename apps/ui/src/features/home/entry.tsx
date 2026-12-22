/** What New chat's two looks share of a chat: its state, what it said, its name for a screen reader. */
import type { ReactNode } from 'react'
import { FailedIcon, HistoryIcon } from '../../icons'
import { CloneIcon, FolderIcon, FolderOpenIcon } from '../../pages/NavIcons'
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

/** Its state, with the word. A chat at rest has none. */
export function Mark({ reason }: { reason: Reason }) {
  if (reason === 'latest') return null
  return (
    <span className="f-home__mark" data-reason={reason}>
      {reason === 'news' && <span className="yl-dot" aria-hidden />}
      {reason === 'failed' && <FailedIcon size={14} />}
      {reason === 'running' && <Busy />}
      {REASON_WORDS[reason]}
    </span>
  )
}

/** What it waits for, in words, with the command or file itself as code; else what was said last. */
export function Said({ entry }: { entry: HomeEntry }) {
  if (entry.kind === 'start') return <>{entry.line}</>
  const { ask, line } = entry.chat
  if (ask === 'approval' && line)
    return (
      <>
        {ASK_WORDS.approval} <code>{line}</code>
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
      <span>{entry.age}</span>
    </>
  )
}

/** All there is to say of an entry on one line. What a waiting chat asks for comes before the
    facts, which nobody has to act on. */
export function SmallLine({ entry, said = true }: { entry: HomeEntry; said?: boolean }) {
  const line = said && lineOf(entry) && (
    <span className="f-home__line">
      <Said entry={entry} />
    </span>
  )
  if (entry.kind === 'start') return line
  const asks = entry.reason === 'waiting'
  return (
    <>
      <Mark reason={entry.reason} />
      {asks && line}
      <Facts entry={entry} />
      {!asks && line}
    </>
  )
}

const SIGNS: Record<StartId, ReactNode> = {
  folder: <FolderOpenIcon />,
  clone: <CloneIcon />,
  import: <HistoryIcon />,
  project: <FolderIcon />,
}

/** A way to begin has its sign before its name; a chat never has one, so the two are told apart. */
export const StartMark = ({ id }: { id: StartId }) => (
  <span className="f-home__sign" aria-hidden>
    {SIGNS[id]}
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
