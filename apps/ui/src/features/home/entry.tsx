/** What New chat's two looks share of a chat: its state, what it said, its name for a screen reader. */
import { useAgents } from '../../agents'
import { knownAs } from '../../engine/agents/known-as'
import { FailedIcon, WaitingIcon } from '../../icons'
import type { HomeEntry } from './data'
import type { HomeChat, Reason } from './order'
import { ASK_WORDS, cutTo, REASON_WORDS, TITLE_WEIGHT, widthOf, type Face } from './words'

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

/** What room some words have, and the letters they are set in. */
export interface Room extends Face {
  width: number
}

/** The space between two pieces of small print, in em, and between a sign and its word. */
const GAP = 0.75
const SIGN_GAP = 0.45
/** How wide each state's own sign is, in px. */
const SIGN: Record<Reason, number> = { waiting: 13, failed: 14, news: 6, running: 16, latest: 0 }
/** The most room a folder's name has, in em. */
const FOLDER = 14
/** What the pieces of a line may be wider than they measure, together. */
export const SLACK = 4

/** How wide a chat's state is with the space after it. */
export const markWidth = (reason: Reason, face: Face, gap = GAP) =>
  reason === 'latest'
    ? 0
    : SIGN[reason] +
      (SIGN_GAP + gap) * face.size +
      widthOf(REASON_WORDS[reason], { ...face, weight: TITLE_WEIGHT })

/** The column of the times, in em: they end on one edge, and the projects before them on another.
    styles/features/home.css has the same. */
const AGE = 2.6

/** How wide a chat's project and time are together, with the space before them. */
export function factsWidth(entry: HomeEntry, face: Face): number {
  if (entry.kind === 'start') return 0
  const { folder } = entry.chat
  const { size } = face
  return (
    (folder ? Math.min(FOLDER * size, widthOf(folder, face)) : 0) + (AGE + 2 * GAP) * size + SLACK
  )
}

/** What a chat asks to do: the words before the command or the file, and what ends the sentence. */
export function askOf({ ask, line, request }: HomeChat) {
  if (ask !== 'approval' || !line) return null
  // Only a command that is all there is to the ask is put as a question: the others say more.
  return request
    ? { before: ASK_WORDS.run, code: line, after: '?' }
    : { before: ASK_WORDS.approval, code: line, after: '' }
}

/** Its line has a command or a file in it, which stands on a ground of its own (home.css). */
export const hasCode = (entry: HomeEntry) => entry.kind === 'chat' && askOf(entry.chat) !== null

/** How wide that is in letters of this size: the commands' face has one width for all of them. */
export function askWidth(chat: HomeChat, face: Face, brief = false): number {
  const ask = askOf(chat)
  if (!ask) return 0
  const before = brief ? 0 : widthOf(ask.before, face) + 0.4 * face.size
  return before + ask.code.length * 0.6 * 0.92 * face.size + 0.9 * face.size + 18
}

/** What it waits for, in words, with the command or file itself as code; else what was said last,
    as much of it as there is room for. `brief`: the command alone. */
export function Said({
  entry,
  brief = false,
  room,
}: {
  entry: HomeEntry
  brief?: boolean
  room: Room
}) {
  if (entry.kind === 'start') return <>{entry.line}</>
  const { ask, line } = entry.chat
  const wanted = askOf(entry.chat)
  if (wanted)
    return (
      <>
        {!brief && <span>{wanted.before} </span>}
        <code>{wanted.code}</code>
        {!brief && wanted.after && <span>{wanted.after}</span>}
      </>
    )
  const text = ask === 'plan' && line ? `${ASK_WORDS.plan} ${line}` : line
  return <>{text && cutTo(text, room.width, room)}</>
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

/** Who asks: the agent by its own name (AgentChip.tsx has the same). */
function Agent({ id }: { id: string }) {
  const { agents } = useAgents()
  return <span>{agents.find((one) => one.id === id)?.name ?? knownAs(id).name}</span>
}

/** The line under the name of a chat that waits: its state, and who asks, where and since when. */
export function AskLine({ entry }: { entry: Extract<HomeEntry, { kind: 'chat' }> }) {
  const { agent, folder } = entry.chat
  return (
    <>
      <Mark reason={entry.reason} />
      {agent && <Agent id={agent} />}
      {folder && <span className="f-home__folder">{folder}</span>}
      <span>{entry.age}</span>
    </>
  )
}

/**
 * The small print of a band, in one order everywhere. On the left its state and what was said, on
 * one line or two; its project and its time in two columns that end where the chat box does, so no
 * band says the same thing in another place.
 */
export function SmallLine({
  entry,
  lines = 1,
  brief = false,
  facts,
  room,
}: {
  entry: HomeEntry
  lines?: 1 | 2
  brief?: boolean
  /** How wide the two columns are, the same on every band. */
  facts: number
  /** That of the whole line. */
  room: Room
}) {
  const reason = entry.kind === 'chat' ? entry.reason : 'latest'
  // The mark, and the words after it.
  const left = room.width - facts - markWidth(reason, room)
  // The end of a first line may stay empty by as much as the word that did not fit on it.
  const width = lines === 2 ? left + room.width - facts - 5 * room.size : left
  const code = hasCode(entry)
  const said = <Said entry={entry} brief={brief} room={{ ...room, width }} />
  return (
    <>
      <span
        className="f-home__line"
        data-lines={lines}
        data-code={code || undefined}
        style={facts ? { maxWidth: room.width - facts } : undefined}
      >
        {code ? (
          <>
            <Mark reason={reason} />
            {said}
          </>
        ) : (
          <span>
            <Mark reason={reason} />
            {said}
          </span>
        )}
      </span>
      {facts > 0 && (
        <span className="f-home__where">
          <Facts entry={entry} />
        </span>
      )}
    </>
  )
}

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
  const wanted = askOf(entry.chat)
  if (wanted) return `${wanted.before} ${wanted.code}${wanted.after}`
  return ask === 'plan' && line ? `${ASK_WORDS.plan} ${line}` : line
}
