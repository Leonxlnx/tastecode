/**
 * Keeping or undoing one hunk, or a whole file, in Changes (Leon's ask of 17 December: "Accept
 * or reject single hunks in Changes"). Built into the designer's diff (panel/Changes.tsx,
 * .yl-diff) with as little of its own as it can, the way the line comments are (Review.tsx):
 * a hunk's own header line carries its two quiet actions, the file's two sit over its diff, an
 * undo is said over the list with Put back, and nothing floats.
 *
 * The server does the work (engine/chat/review.ts): it compares the chat's folder with its last
 * commit, as Changes does, undoes only that hunk's lines, refuses when the file changed so the
 * hunk no longer applies, and keeps what puts an undo back until the chat's next turn. Keep
 * writes nothing: the hunk folds to its header, marked Kept, and counts as reviewed. Nothing is
 * offered while the chat's agent works (the actions wait), nor where there's no server (a plain
 * browser) or no chat (a project's Changes before any chat).
 *
 * Styles: styles/features/hunks.css.
 */
import type { ClientMessage, ReviewDecision, ReviewFile, ReviewHunk } from '@yolren/contracts'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Gliding } from '../../Gliding'
import { host, request } from '../../host'
import '../../styles/features/hunks.css'

/** Every word the actions show, in one place. */
export const HUNK_WORDS = {
  keep: 'Keep',
  undo: 'Undo',
  keepFile: 'Keep file',
  undoFile: 'Undo file',
  kept: 'Kept',
  show: 'Show',
  hide: 'Hide',
  putBack: 'Put back',
  dismiss: 'Dismiss',
  waits: 'Waits until the agent is done',
  seen: 'Mark seen',
  unseen: 'Mark as new',
  reviewed: (kept: number, all: number) => `${kept} of ${all} kept`,
  undid: (what: string, file: string) => `Undid ${what} in ${file}`,
  undidFile: (file: string) => `Undid the changes to ${file}`,
  putBackDone: (file: string) => `Put back in ${file}`,
}

/**
 * How long after an action's answer the folder's list changing is taken for that action's own
 * write (Changes reads the list again at once after an action; it polls every 4 s otherwise).
 */
const OWN_WRITE_MS = 3000

/** A file's hunks as one string, to tell whether they changed. */
const hunkIds = (file: ReviewFile) => file.hunks.map((hunk) => hunk.id).join()

/** One line over the list: an undo with its Put back, or why an action did nothing. */
export type HunkNote = {
  id: number
  text: string
  /** What puts the undo back (the server's token), while it can. */
  undo?: string
  tone?: 'warn'
}

const EMPTY_NOTES: readonly HunkNote[] = []
/** Per-chat undo/refusal notes kept outside the component so switching chats or closing Changes
    does not lose Put back tokens while the server still holds them. */
const notesByChat = new Map<string, HunkNote[]>()
const busyByChat = new Set<string>()
const noteListeners = new Set<() => void>()
let nextNoteId = 0

/** Matches the server's expired-undo refusal so stale Put back buttons are removed. */
const EXPIRED_UNDO = /can[’']t be put back any more/i

function tellNotes() {
  for (const listener of noteListeners) listener()
}

function subscribeNotes(listener: () => void) {
  noteListeners.add(listener)
  return () => {
    noteListeners.delete(listener)
  }
}

function notesFor(chat: string | null): readonly HunkNote[] {
  return (chat !== null ? notesByChat.get(chat) : undefined) ?? EMPTY_NOTES
}

function updateNotes(chat: string, change: (was: HunkNote[]) => HunkNote[]) {
  const was = notesByChat.get(chat) ?? []
  const next = change(was)
  if (next === was) return
  if (next.length > 0) notesByChat.set(chat, next)
  else notesByChat.delete(chat)
  tellNotes()
}

function pushNote(chat: string, text: string, extra: Partial<HunkNote> = {}) {
  updateNotes(chat, (all) => [...all.slice(-3), { id: ++nextNoteId, text, ...extra }])
}

function dropUndoNotes(chat: string) {
  updateNotes(chat, (all) => {
    const left = all.filter((one) => one.undo === undefined)
    return left.length === all.length ? all : left
  })
}

function setChatBusy(chat: string, on: boolean) {
  if (busyByChat.has(chat) === on) return
  if (on) busyByChat.add(chat)
  else busyByChat.delete(chat)
  tellNotes()
}

let hostListening = false
function watchHost() {
  if (hostListening || typeof host.on !== 'function') return
  hostListening = true
  host.on((message) => {
    if (message.type === 'chat.list') {
      for (const summary of message.chats) {
        if (summary.state === 'running' && notesByChat.has(summary.id)) dropUndoNotes(summary.id)
      }
    } else if (message.type === 'chat.deleted' && message.gone) {
      if (notesByChat.delete(message.chat) || busyByChat.delete(message.chat)) tellNotes()
    }
  })
}

/** Clears kept per-chat review notes (all chats, or one chat). */
export function clearHunkNotes(chat?: string) {
  if (chat === undefined) {
    if (notesByChat.size === 0 && busyByChat.size === 0) return
    notesByChat.clear()
    busyByChat.clear()
  } else {
    const hadNotes = notesByChat.delete(chat)
    const wasBusy = busyByChat.delete(chat)
    if (!hadNotes && !wasBusy) return
  }
  tellNotes()
}

/** `@@ -a,b +c,d @@` as numbers: the host's and the server's headers are matched by them. */
export function hunkSpan(header: string): string | null {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header)
  if (!match) return null
  return `${match[1]},${match[2] ?? 1},${match[3]},${match[4] ?? 1}`
}

/** "lines 20–22" for a hunk: the lines it has now, or, when it only removed lines, the ones it removed. */
export function hunkWhere(header: string): string {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header)
  const removedOnly = Number(match?.[4] ?? 1) === 0
  const start = Number(match?.[removedOnly ? 1 : 3] ?? 0)
  const span = Number(match?.[removedOnly ? 2 : 4] ?? 1)
  return span > 1 ? `lines ${start}–${start + span - 1}` : `line ${start}`
}

/** What Changes needs to draw a file's actions. */
export type FileReview = {
  file: ReviewFile
  /** A hunk of this file by its header's numbers. */
  hunkAt: (header: string) => ReviewHunk | undefined
  /** No hunk actions: a rename or a binary file is one action. */
  whole: boolean
  /** Why nothing can be done now (the agent works), or null. */
  waits: string | null
  busy: boolean
  decide: (decision: ReviewDecision, hunk?: ReviewHunk) => void
}

/**
 * The chat's review for Changes. `chat`: the chat whose folder Changes shows, or null.
 * `changed`: anything that says the folder's changes were read again (they're read again with
 * it, only while a file is open). `running`: the chat's agent works. `onChanged`: an action
 * wrote files, so Changes reads them again.
 */
export function useHunkReview(
  chat: string | null,
  changed: unknown,
  open: boolean,
  running: boolean,
  onChanged: () => void,
) {
  const on = host.engine && chat !== null
  const [files, setFiles] = useState<Map<string, ReviewFile>>(new Map())
  const notes = useSyncExternalStore(subscribeNotes, () => notesFor(chat))
  const busy = useSyncExternalStore(subscribeNotes, () => chat !== null && busyByChat.has(chat))
  /**
   * The lines of files an action changed, as the server read them after writing, with when
   * they came: Changes draws them until its own read of that file, asked after them, arrives.
   */
  const [fresh, setFresh] = useState<
    ReadonlyMap<string, { patch: string; at: number; hunks: string }>
  >(new Map())
  const latest = useRef(0)
  /** When an action that wrote files was answered (its answer carries the list), or 0. */
  const ownWrite = useRef(0)
  const changedRef = useRef(onChanged)
  changedRef.current = onChanged
  const chatRef = useRef(chat)
  chatRef.current = chat

  useEffect(() => {
    watchHost()
  }, [])

  const take = useCallback((next: ReviewFile[] | undefined) => {
    if (next) setFiles(new Map(next.map((file) => [file.path, file])))
  }, [])

  useEffect(() => {
    setFiles(new Map())
    setFresh(new Map())
    ownWrite.current = 0
  }, [chat])

  // Read with the folder's changes, while a file is open to draw them in. An action's answer
  // already is the read after its own write: the change of the folder's list that write
  // causes (onChanged) is not read a second time.
  useEffect(() => {
    if (!on || !open || chat === null) return
    const targetChat = chat
    const answered = ownWrite.current
    ownWrite.current = 0
    if (answered > 0 && performance.now() - answered < OWN_WRITE_MS) return
    const asked = ++latest.current
    void request((id) => ({ type: 'chat.diff', id, chat: targetChat }), 'chat.review').then(
      (answer) => {
        if (asked !== latest.current || chatRef.current !== targetChat) return
        take(answer.files)
        // A file whose hunks are no longer those the lines were sent with changed since: those
        // lines give way (Changes reads the file itself).
        const now = new Map((answer.files ?? []).map((file) => [file.path, hunkIds(file)]))
        if (answer.files)
          setFresh((all) => {
            const stale = [...all].filter(([path, one]) => (now.get(path) ?? '') !== one.hunks)
            if (stale.length === 0) return all
            const next = new Map(all)
            for (const [path] of stale) next.delete(path)
            return next
          })
      },
    )
  }, [on, open, chat, changed, take])

  // A turn starting ends what Put back can do (the server forgets it then).
  useEffect(() => {
    if (running && chat !== null) dropUndoNotes(chat)
  }, [running, chat])

  const act = async (
    make: (id: string) => ClientMessage,
    done: (answer: { undo?: string }, targetChat: string) => void,
    writes: boolean,
    onError?: (error: string, targetChat: string) => void,
  ) => {
    const targetChat = chat
    if (targetChat === null || busyByChat.has(targetChat)) return
    setChatBusy(targetChat, true)
    try {
      const answer = await request(make, 'chat.reviewed')
      const sameChat = chatRef.current === targetChat
      if (sameChat) {
        latest.current++
        take(answer.files)
        const patches = answer.patches
        if (answer.ok && patches) {
          const at = performance.now()
          const listed = new Map((answer.files ?? []).map((file) => [file.path, hunkIds(file)]))
          setFresh((all) => {
            const next = new Map(all)
            for (const [path, patch] of Object.entries(patches))
              next.set(path, { patch, at, hunks: listed.get(path) ?? '' })
            return next
          })
        }
      }
      if (answer.ok) done(answer, targetChat)
      else {
        const message = answer.error ?? 'Nothing was changed.'
        onError?.(message, targetChat)
        pushNote(targetChat, message, { tone: 'warn' })
      }
      if (sameChat) {
        ownWrite.current = answer.ok && writes && answer.files ? performance.now() : 0
        changedRef.current()
      }
    } finally {
      setChatBusy(targetChat, false)
    }
  }

  const review = (file: ReviewFile | undefined): FileReview | undefined => {
    if (!on || !file || chat === null) return undefined
    const targetChat = chat
    const byHeader = new Map(file.hunks.map((hunk) => [hunkSpan(hunk.header), hunk]))
    return {
      file,
      hunkAt: (header) => byHeader.get(hunkSpan(header)),
      whole: file.binary || file.status === 'renamed',
      waits: running ? HUNK_WORDS.waits : null,
      busy,
      decide: (decision, hunk) => {
        void act(
          (id) =>
            hunk
              ? {
                  type: 'chat.reviewHunk',
                  id,
                  chat: targetChat,
                  path: file.path,
                  hunk: hunk.id,
                  decision,
                }
              : { type: 'chat.reviewFile', id, chat: targetChat, path: file.path, decision },
          ({ undo }, forChat) => {
            if (decision !== 'reject') return
            const name = file.path.slice(file.path.lastIndexOf('/') + 1)
            const text = hunk
              ? HUNK_WORDS.undid(hunkWhere(hunk.header), name)
              : HUNK_WORDS.undidFile(name)
            pushNote(forChat, text, undo ? { undo } : {})
          },
          decision === 'reject',
        )
      },
    }
  }

  const putBack = (target: HunkNote) => {
    const undo = target.undo
    if (!undo || chat === null) return
    const targetChat = chat
    void act(
      (id) => ({ type: 'chat.undoReview', id, chat: targetChat, undo }),
      (_answer, forChat) =>
        updateNotes(forChat, (all) => all.filter((one) => one.id !== target.id)),
      true,
      (error, forChat) => {
        if (EXPIRED_UNDO.test(error)) {
          updateNotes(forChat, (all) => all.filter((one) => one.id !== target.id))
        }
      },
    )
  }

  const dismiss = (target: HunkNote) => {
    if (chat === null) return
    updateNotes(chat, (all) => all.filter((one) => one.id !== target.id))
  }

  /** The folder changed, maybe under the same chat: neither its hunks, nor a read of them on
      its way, nor lines an action sent are kept. */
  const forget = useCallback(() => {
    latest.current++
    setFiles((all) => (all.size ? new Map() : all))
    setFresh((all) => (all.size ? new Map() : all))
  }, [])

  /**
   * Changes read `path` itself (or tried to), asked at `askedAt`: lines an action sent before
   * that give way.
   */
  const settle = useCallback((path: string, askedAt: number) => {
    setFresh((all) => {
      const one = all.get(path)
      if (!one || one.at > askedAt) return all
      const next = new Map(all)
      next.delete(path)
      return next
    })
  }, [])

  return {
    /** The server's changed files, by path, as last read. */
    files,
    review: (path: string) => review(files.get(path)),
    notes,
    putBack,
    dismiss,
    /** The lines an action's answer gave for `path`, while Changes hasn't read them since. */
    fresh: (path: string) => fresh.get(path)?.patch,
    settle,
    forget,
    busy,
    running,
  }
}

/** The undos and refusals, over the list. */
export function HunkNotes({
  notes,
  busy,
  running,
  onPutBack,
  onDismiss,
}: {
  notes: readonly HunkNote[]
  busy: boolean
  running: boolean
  onPutBack: (note: HunkNote) => void
  onDismiss: (note: HunkNote) => void
}) {
  return (
    <Gliding className="f-hunk-notes-room" of={notes.map((note) => note.id).join(' ')}>
      {notes.length > 0 && (
        <div className="f-hunk-notes" role="status">
          {notes.map((note) => (
            <div key={note.id} className="f-hunk-note" data-tone={note.tone}>
              <span className="f-hunk-note__text">{note.text}</span>
              {note.undo !== undefined && (
                <button
                  type="button"
                  className="yl-set__btn"
                  disabled={busy || running}
                  title={running ? HUNK_WORDS.waits : undefined}
                  onClick={() => onPutBack(note)}
                >
                  {HUNK_WORDS.putBack}
                </button>
              )}
              <button type="button" className="yl-set__btn" onClick={() => onDismiss(note)}>
                {HUNK_WORDS.dismiss}
              </button>
            </div>
          ))}
        </div>
      )}
    </Gliding>
  )
}

/** Whether you looked at a file, and what changes that (seen.ts). */
export type FileSeen = { on: boolean; toggle: () => void }

/** The whole file's actions, over its diff, with how many hunks are kept. */
export function FileActions({
  review,
  seen,
}: {
  review: FileReview | undefined
  seen?: FileSeen | undefined
}) {
  const seenButton = seen && (
    <button type="button" className="yl-set__btn" onClick={seen.toggle}>
      {seen.on ? HUNK_WORDS.unseen : HUNK_WORDS.seen}
    </button>
  )
  if (!review)
    return (
      <div className="f-hunk-file">
        <span className="yl-side__gap" />
        {seenButton}
      </div>
    )
  const { file, waits, busy } = review
  const hunks = file.hunks.length
  const kept = file.hunks.filter((hunk) => hunk.decision === 'accept').length
  const fileKept = file.decision === 'accept'
  return (
    <div className="f-hunk-file">
      <span className="f-hunk-file__state">
        {fileKept ? HUNK_WORDS.kept : hunks > 1 && kept > 0 ? HUNK_WORDS.reviewed(kept, hunks) : ''}
      </span>
      <span className="yl-side__gap" />
      {seenButton}
      {!fileKept && (
        <button
          type="button"
          className="yl-set__btn"
          disabled={busy || waits !== null}
          title={waits ?? undefined}
          onClick={() => review.decide('accept')}
        >
          {HUNK_WORDS.keepFile}
        </button>
      )}
      <button
        type="button"
        className="yl-set__btn"
        disabled={busy || waits !== null}
        title={waits ?? undefined}
        onClick={() => review.decide('reject')}
      >
        {HUNK_WORDS.undoFile}
      </button>
    </div>
  )
}

/** A hunk's actions, at the end of its header line. */
export function HunkActions({
  review,
  hunk,
  folded,
  onFold,
}: {
  review: FileReview
  hunk: ReviewHunk
  folded: boolean
  onFold: () => void
}) {
  const kept = hunk.decision === 'accept'
  const { waits, busy } = review
  return (
    <span className="f-hunk-acts">
      {kept && <span className="f-hunk-kept">{HUNK_WORDS.kept}</span>}
      {kept && (
        <button type="button" className="yl-set__btn" aria-expanded={!folded} onClick={onFold}>
          {folded ? HUNK_WORDS.show : HUNK_WORDS.hide}
        </button>
      )}
      {!kept && (
        <button
          type="button"
          className="yl-set__btn"
          disabled={busy || waits !== null}
          title={waits ?? undefined}
          onClick={() => review.decide('accept', hunk)}
        >
          {HUNK_WORDS.keep}
        </button>
      )}
      <button
        type="button"
        className="yl-set__btn"
        disabled={busy || waits !== null}
        title={waits ?? undefined}
        onClick={() => review.decide('reject', hunk)}
      >
        {HUNK_WORDS.undo}
      </button>
    </span>
  )
}
