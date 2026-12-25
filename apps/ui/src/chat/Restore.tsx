/**
 * Going back, on TasteCode's server (the engine's `chat.checkpoints`): before each turn that
 * could write, the server keeps where the chat's folder stood, so the chat and its files can
 * be put back to just before one of your messages.
 *
 * - A message of yours that has such a point, and the line under the turn it started, get
 *   Restore beside Copy, Edit and Fork. It asks in place, as the designer's cards do: a card
 *   under it says what goes (what came after, and the files that changed since, read from
 *   the server), with Cancel and Restore on its tray.
 * - Restored, a line at the chat's end says to where, with Undo (files and chat back as they
 *   were), until you send something else; also after a relaunch.
 * - The newest turn's files card gets Undo on its tray: its changes taken out of the files,
 *   one press, as the classic client's edits card. Done, Put back stands there until the next
 *   turn, as after an undo in Changes.
 *
 * Nothing of it is offered while the agent works. The classic client does the same with its
 * Restore dialog (apps/web ui/RollbackDialog.tsx) and its edits card's Undo. Styles:
 * styles/features/chatflow.css.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ChatCheckpoint } from '@yolren/contracts'
import { host, request } from '../host'
import { HistoryIcon, RunningIcon } from '../icons'
import { baseName, dirName } from '../paths'
import { Act } from './items'
import { useChat } from './store'
import '../styles/features/chatflow.css'

// Holds what the host said outside React: a hot update would start it over empty.
if (import.meta.hot) import.meta.hot.accept(() => location.reload())

/** Where a chat can go back to, as the host last said, and what's going on with it here. */
export type Points = {
  /** By the message of yours each stands before. */
  byItem: ReadonlyMap<string, ChatCheckpoint>
  /** By the end of the turn that message started. */
  byTurn: ReadonlyMap<string, ChatCheckpoint>
  /** The turn's end whose changes can be undone; whose were. */
  undo?: string
  undone?: string
  /** Those changes can be put back. */
  putBack?: boolean
  /** The row under which Restore asks, and for which point. */
  asking?: { row: string; point: ChatCheckpoint; what: 'message' | 'turn' }
  /** The last restore, which Undo takes back (`user`: your last message then, as it was
      first drawn: once there's another, it's gone). */
  restored?: RestoreStep & { user?: string | null; earlier?: RestoreStep[] }
}

const NONE: Points = { byItem: new Map(), byTurn: new Map() }
const points = new Map<string, Points>()
const listeners = new Set<() => void>()

type RestoreStep = { label: string; undo: string }
type Undoable = NonNullable<Points['restored']>

/** Each chat's restore stack, kept over a relaunch: the server keeps what undoes it until the
    chat goes on, but has no way to tell a window again. The newest few chats only. */
const KEPT = 'yolren.chat.restored'
const MOST_KEPT = 20

const isStep = (value: unknown): value is RestoreStep => {
  if (!value || typeof value !== 'object') return false
  const { label, undo } = value as Record<string, unknown>
  return typeof label === 'string' && typeof undo === 'string' && undo !== ''
}

const isUndoable = (value: unknown): value is Undoable => {
  if (!isStep(value)) return false
  const { user, earlier } = value as Undoable
  return (
    (earlier === undefined || (Array.isArray(earlier) && earlier.every(isStep))) &&
    (user === undefined || user === null || typeof user === 'string')
  )
}

function readKept(): [string, Undoable][] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEPT) ?? '[]')
    if (!Array.isArray(saved)) return []
    return saved.filter(
      (entry): entry is [string, Undoable] =>
        Array.isArray(entry) && typeof entry[0] === 'string' && isUndoable(entry[1]),
    )
  } catch {
    return []
  }
}

function keep(chat: string, restored: Undoable | undefined) {
  try {
    const all = new Map(readKept())
    all.delete(chat)
    if (restored) all.set(chat, restored)
    localStorage.setItem(KEPT, JSON.stringify([...all].slice(-MOST_KEPT)))
  } catch {
    // Storage full or off: the line stays until the window closes.
  }
}

for (const [chat, restored] of readKept()) points.set(chat, { ...NONE, restored })

function change(chat: string, next: Partial<Points>) {
  points.set(chat, { ...(points.get(chat) ?? NONE), ...next })
  if ('restored' in next) keep(chat, next.restored)
  for (const listener of listeners) listener()
}

host.on((message) => {
  if (message.type !== 'chat.checkpoints') return
  const byItem = new Map<string, ChatCheckpoint>()
  const byTurn = new Map<string, ChatCheckpoint>()
  for (const point of message.checkpoints) {
    byItem.set(point.item, point)
    if (point.turn) byTurn.set(point.turn, point)
  }
  change(message.chat, {
    byItem,
    byTurn,
    undo: message.undo,
    undone: message.undone,
    putBack: message.putBack === true,
  })
})

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Where a chat can go back to. Asked for again whenever the agent stops or starts and when
 * earlier turns come in (`first`: the chat's first item), not as things stream.
 */
export function useCheckpoints(chat: string, working: boolean, first: string | undefined) {
  useEffect(() => {
    // A card left open as the agent starts goes: what it said may not hold after the turn.
    if (working) {
      if (points.get(chat)?.asking) change(chat, { asking: undefined })
      return
    }
    if (host.engine) host.send({ type: 'chat.checkpoints', chat })
  }, [chat, working, first])
  return useSyncExternalStore(subscribe, () => points.get(chat) ?? NONE)
}

/** Restore, beside a message's (or a turn line's) other controls: asks under it. */
export function RestoreAct({
  chat,
  row,
  point,
  what,
  hints,
}: {
  chat: string
  row: string
  point: ChatCheckpoint
  what: 'message' | 'turn'
  hints: boolean
}) {
  return (
    <Act
      label={what === 'message' ? 'Restore to before this' : 'Restore to before this turn'}
      hints={hints}
      onClick={() => change(chat, { asking: { row, point, what } })}
    >
      <HistoryIcon size={14} />
    </Act>
  )
}

/** A button's verb, and while it's busy the running mark in its place: the button keeps its
    width (as his confirm buttons do). */
function Verb({ word, busy }: { word: string; busy: boolean }) {
  return (
    <span className="f-chatflow-verb">
      <span data-hidden={busy || undefined}>{word}</span>
      {busy && <RunningIcon kind="chase" />}
    </span>
  )
}

/** How many changed files the card lists before saying how many more. */
const LISTED = 8

/**
 * Restore, asking: under the message (or turn line) it was pressed on, a card saying what
 * goes back, read from the server: what came after leaves the chat, and the files changed
 * since go back as they were. Cancel, or Restore.
 */
export function RestoreCard({
  chat,
  asking,
}: {
  chat: string
  asking: NonNullable<Points['asking']>
}) {
  const [files, setFiles] = useState<string[] | null>(null)
  const [readError, setReadError] = useState('')
  const [state, setState] = useState<'ask' | 'busy'>('ask')
  const [error, setError] = useState('')
  const card = useRef<HTMLElement>(null)
  const { point } = asking

  useEffect(() => {
    let live = true
    setFiles(null)
    setReadError('')
    void request(
      (id) => ({ type: 'chat.changedSince', id, chat, checkpoint: point.id }),
      'chat.changedSince',
    ).then((answer) => {
      if (!live) return
      if (answer.files) setFiles(answer.files)
      else setReadError(answer.error ?? '')
    })
    return () => {
      live = false
    }
  }, [chat, point.id])

  // It opens where it was asked for: brought into view, and you're on Cancel.
  useEffect(() => {
    card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    card.current?.querySelector<HTMLButtonElement>('.yl-set__btn')?.focus({ preventScroll: true })
  }, [])

  const close = () => change(chat, { asking: undefined })
  const restore = async () => {
    // The host reloads the chat before replying, changing its newest user message.
    const previous = points.get(chat)?.restored
    setState('busy')
    setError('')
    const answer = await request(
      (id) => ({ type: 'chat.restore', id, chat, checkpoint: point.id }),
      'chat.restored',
    )
    if (answer.ok && answer.undo)
      change(chat, {
        asking: undefined,
        restored: {
          label: point.label,
          undo: answer.undo,
          user: null,
          earlier: previous
            ? [...(previous.earlier ?? []), { label: previous.label, undo: previous.undo }]
            : [],
        },
      })
    else if (answer.ok) change(chat, { asking: undefined })
    else {
      setState('ask')
      setError(answer.error ?? '')
    }
  }

  const shown = files ? files.slice(0, files.length > LISTED + 1 ? LISTED : files.length) : []
  return (
    <section
      ref={card}
      className="yl-files f-chatflow-restore"
      aria-label="Restore"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || state === 'busy') return
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
      <div className="yl-files__card">
        <div className="yl-files__head">
          <HistoryIcon size={14} />
          <span className="yl-files__title">
            {asking.what === 'message'
              ? 'Restore to before this message?'
              : 'Restore to before this turn?'}
          </span>
        </div>
        {files === null && !readError ? (
          <p className="f-chatflow-restore__line" data-loading="">
            <RunningIcon kind="chase" />
            Looking at what changed…
          </p>
        ) : readError ? (
          <p className="f-chatflow-restore__line f-chatflow-error">
            What changed couldn’t be read: {readError}
          </p>
        ) : (
          <>
            <p className="f-chatflow-restore__line">
              {files && files.length > 0
                ? 'What came after it leaves the chat, and these files go back as they were:'
                : 'What came after it leaves the chat. No files are marked for restore. Your files will stay as they are.'}
            </p>
            {shown.map((file) => (
              <div key={file} className="yl-files__row">
                <span className="yl-files__name">{baseName(file)}</span>
                <span className="yl-files__dir">{dirName(file)}</span>
              </div>
            ))}
            {files && files.length > shown.length && (
              <p className="f-chatflow-restore__more">{files.length - shown.length} more files</p>
            )}
          </>
        )}
      </div>
      <div className="yl-files__tray">
        {error ? (
          <span className="f-chatflow-restore__hint f-chatflow-error" role="alert">
            It couldn’t be restored: {error}
          </span>
        ) : (
          <span className="f-chatflow-restore__hint">You can undo it afterwards.</span>
        )}
        <button className="yl-set__btn" disabled={state === 'busy'} onClick={close}>
          Cancel
        </button>
        <button
          className="yl-set__btn"
          data-ink=""
          disabled={state === 'busy' || files === null}
          onClick={() => void restore()}
        >
          <Verb word="Restore" busy={state === 'busy'} />
        </button>
      </div>
    </section>
  )
}

/**
 * After a restore, at the chat's end: to where it went, with Undo, until you send something
 * else (`lastUser`: your newest message in the chat) or the agent works again.
 */
export function Restored({
  chat,
  working,
  lastUser,
}: {
  chat: string
  working: boolean
  lastUser: string | undefined
}) {
  const { restored } = useSyncExternalStore(subscribe, () => points.get(chat) ?? NONE)
  // Your messages aren't known until the chat is read (after a relaunch it starts empty).
  // It reads the chat its view shows: with a count of its own, a tab left behind was still told
  // of every piece of an answer.
  const { loaded } = useChat(chat, undefined, false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Gone once you've sent something since, or a turn ran: it can't be offered any more.
  const stale =
    loaded && !!restored && restored.user !== null && (restored.user !== lastUser || working)
  // Your newest message as the chat stood just after the restore.
  useEffect(() => {
    if (!loaded) return
    if (restored && restored.user === null)
      change(chat, { restored: { ...restored, user: lastUser } })
    else if (stale) change(chat, { restored: undefined })
  }, [chat, restored, lastUser, stale, loaded])
  if (!restored || !loaded || working || stale) return null
  const undo = async () => {
    setBusy(true)
    setError('')
    const answer = await request(
      (id) => ({ type: 'chat.undoRestore', id, chat, undo: restored.undo }),
      'chat.restored',
    )
    setBusy(false)
    if (!answer.ok) return setError(answer.error ?? '')
    const earlier = restored.earlier ?? []
    const previous = earlier.at(-1)
    change(chat, {
      restored: previous ? { ...previous, earlier: earlier.slice(0, -1), user: null } : undefined,
    })
  }
  return (
    <p className="yl-turn f-chatflow-restored" role="status">
      <HistoryIcon size={14} />
      <span className="f-chatflow-restored__words">
        {error ? (
          <span className="f-chatflow-error">It couldn’t be undone: {error}</span>
        ) : (
          <>Restored to before “{restored.label}”</>
        )}
      </span>
      <button className="yl-set__btn" disabled={busy} onClick={() => void undo()}>
        <Verb word="Undo" busy={busy} />
      </button>
    </p>
  )
}

/**
 * Undo on the newest turn's files card: takes that turn's changes out of the files, at one
 * press. Done, it says so in its place, with Put back (the words of Changes) while that can be
 * done (`putBack`). Not while the agent works.
 */
export function UndoChanges({
  chat,
  turn,
  done,
  putBack,
}: {
  chat: string
  turn: string
  done: boolean
  putBack: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const button = useRef<HTMLButtonElement>(null)
  // Undo and Put back take each other's place: the keys stay on it, though it was off meanwhile.
  const pressed = useRef(false)
  useEffect(() => {
    if (busy || !pressed.current) return
    pressed.current = false
    if (document.activeElement === document.body) button.current?.focus({ preventScroll: true })
  }, [busy])
  const go = async () => {
    pressed.current = document.activeElement === button.current
    setBusy(true)
    setError('')
    const answer = await request(
      (id) => ({ type: done ? 'chat.putBackTurn' : 'chat.undoTurn', id, chat, turn }),
      'chat.restored',
    )
    setBusy(false)
    if (!answer.ok) setError(`${done ? '' : 'It couldn’t be undone: '}${answer.error ?? ''}`)
  }
  return (
    <>
      {done && (
        <span className="f-chatflow-undone" role="status">
          Changes undone
        </span>
      )}
      {(!done || putBack) && (
        <button
          ref={button}
          className="yl-set__btn"
          disabled={busy}
          // Held, Enter would press the one that comes after it as well.
          onKeyDown={(e) => e.repeat && e.key === 'Enter' && e.preventDefault()}
          onClick={() => void go()}
        >
          <Verb word={done ? 'Put back' : 'Undo'} busy={busy} />
        </button>
      )}
      {error && (
        <span className="f-chatflow-undo-error f-chatflow-error" role="alert">
          {error}
        </span>
      )}
    </>
  )
}
