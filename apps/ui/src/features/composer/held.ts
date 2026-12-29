/**
 * A message sent in the first seconds after start, before the agents have all answered (the
 * first full roster, agents.ts): the box doesn't know its agent yet and can't send. Instead of
 * doing nothing (QA round 8, bug 3), the message is held and goes as soon as the box can send
 * it. A hold ends without sending when the box changes first (the words are no longer the
 * ones sent) or when the roster is in and the box still can't send (it says why, as before).
 * When the app's server couldn't start (`failed`) nothing is held: the words stay in the box,
 * and `unsent` says so while the server is down and they stay the same. While there is only no
 * connection to it (`away`) they are held as long as a message in a chat waits for one, and
 * `waits` says so.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react'
import { host } from '../../host'
import { LINE_WAIT_MS } from '../../engine/chat/outbox'
import { patience } from '../../engine/lib/patience'
import type { Part } from '../../message'
import { filesComing, unfinished, wordsOfBox } from '../drafts/kept'

export type ChatReadStatus = { failed: boolean; missing: boolean }
const READ_UNKNOWN: ChatReadStatus = { failed: false, missing: false }
const readStatuses = new Map<string, ChatReadStatus>()
const readListeners = new Set<() => void>()

host.on((message) => {
  if (message.type === 'chat.history') {
    const failed = message.missing === true || message.failed !== undefined
    const missing = message.missing === true
    const prev = readStatuses.get(message.chat)
    if (prev && prev.failed === failed && prev.missing === missing) return
    readStatuses.set(message.chat, { failed, missing })
    for (const listener of readListeners) listener()
  } else if (message.type === 'chat.deleted' && message.gone) {
    if (readStatuses.delete(message.chat)) {
      for (const listener of readListeners) listener()
    }
  }
})

const subscribeRead = (listener: () => void) => {
  readListeners.add(listener)
  return () => {
    readListeners.delete(listener)
  }
}

/** Whether a chat's last history read failed or found the chat missing. */
export const useChatReadStatus = (chat: string | null): ChatReadStatus =>
  useSyncExternalStore(subscribeRead, () =>
    chat ? (readStatuses.get(chat) ?? READ_UNKNOWN) : READ_UNKNOWN,
  )

const keyOf = (parts: readonly Part[]) => JSON.stringify(parts)

/** How long a held message waits for the connection before the box says so. */
export const SAYS_WAITING_MS = 4_000

export function useHeldSend(at: {
  parts: readonly Part[]
  /** The box can send what it holds now. */
  ready: boolean
  /** The first full roster is in: what can't be sent now isn't held. */
  settled: boolean
  form: RefObject<HTMLFormElement | null>
  /** The app's server couldn't start: nothing sent now would go. */
  failed?: boolean
  /** There is no connection to the server now, and the window tries to get one. */
  away?: boolean
  /** The chat's history couldn't be read (or is missing): do not auto-send a held prompt. */
  readFailed?: boolean
}): {
  hold: (sent: readonly Part[]) => void
  unsent: boolean
  waits: boolean
  readUnsent: boolean
} {
  const { parts, ready, settled, form, failed = false, away = false, readFailed = false } = at
  // The words that were sent (as `keyOf` has them), while they wait.
  const [held, setHeld] = useState<string | null>(null)
  // The words that were sent while the server couldn't start, while they stay.
  const [unsent, setUnsent] = useState<string | null>(null)
  // The words that were held while a chat's history read failed, while they stay.
  const [readUnsent, setReadUnsent] = useState<string | null>(null)
  // A message is held for the connection, and has been for a moment.
  const [waits, setWaits] = useState(false)
  const now = keyOf(parts)

  useEffect(() => {
    if (unsent !== null && unsent !== now) setUnsent(null)
  }, [unsent, now])

  useEffect(() => {
    if (readUnsent !== null && readUnsent !== now) setReadUnsent(null)
  }, [readUnsent, now])

  useEffect(() => {
    if (held === null) return
    if (failed) {
      setHeld(null)
      if (held === keyOf(parts)) setUnsent(held)
      return
    }
    if (readFailed) {
      setHeld(null)
      if (held === keyOf(parts)) setReadUnsent(held)
      return
    }
    if (held !== keyOf(parts) || (settled && !ready)) setHeld(null)
    else if (ready) {
      setHeld(null)
      form.current?.requestSubmit()
    }
  }, [held, parts, ready, settled, form, failed, readFailed])

  const waiting = held !== null && away
  useEffect(() => {
    if (!waiting) return
    const says = setTimeout(() => setWaits(true), SAYS_WAITING_MS)
    // Sent long after it was written it may no longer be meant.
    const calledOff = patience(LINE_WAIT_MS, () => {
      setHeld(null)
      setUnsent(held)
    })
    return () => {
      clearTimeout(says)
      calledOff()
      setWaits(false)
    }
  }, [waiting, held])

  return {
    /** `sent`: what the box held as it was sent, which may not be drawn yet. */
    hold: (sent) => {
      if (sent.length === 0) return
      if (failed) setUnsent(keyOf(sent))
      else if (readFailed) setReadUnsent(keyOf(sent))
      else if (!settled) {
        // Sent once more after it was said not to be: it waits again.
        setUnsent(null)
        setHeld(keyOf(sent))
      }
    },
    // Only while the server is down: once it is back the words can simply be sent.
    unsent: (failed || away) && unsent !== null && unsent === now,
    waits,
    readUnsent: readFailed && readUnsent !== null && readUnsent === now,
  }
}

/** How long a send waits for the files of a kept draft before the box says so. */
export const FILES_WAIT_MS = 10_000

type Waiting = {
  box: HTMLElement
  arrival: Promise<boolean>
  words: string
  again: () => void
  late: boolean
}

/** The words a send is known by. Not what is after the last one: a line break counts only once a
    file follows it (partsOf). */
const wordsIn = (box: HTMLElement) => wordsOfBox(box).trimEnd()

/**
 * A message sent before the files of its kept draft are back in the box (features/drafts): it would
 * go without them, and nothing would say so. It waits for them instead, and is sent `again` once
 * they are in, unless its words change first. Files that take too long are said to (`say`), and
 * then the next send goes without them. A box that goes while a send waits (another chat is opened
 * in its tab) goes on with it once it is drawn again with the same words (`key`: what its draft is
 * kept under). The answer: whether this send waits.
 */
export function useFilesFirst(at: {
  key: string
  field: RefObject<HTMLElement | null>
  form: RefObject<HTMLFormElement | null>
  say: (late: boolean) => void
}) {
  const { key, field, form, say } = at
  const waiting = useRef<Waiting | null>(null)

  // As the box goes: another drawn in its place takes what it holds at once (Composer.tsx).
  useLayoutEffect(
    () => () => {
      const wait = waiting.current
      waiting.current = null
      if (wait && !wait.late && wordsIn(wait.box) === wait.words) unfinished.set(key, wait.words)
    },
    [key],
  )

  // Once the box holds its draft again, whose files may be on their way as before.
  useEffect(() => {
    const words = unfinished.get(key)
    unfinished.delete(key)
    if (words !== undefined && field.current && wordsIn(field.current) === words)
      form.current?.requestSubmit()
  }, [key, field, form])

  return (box: HTMLElement, again: () => void): boolean => {
    const arrival = filesComing(box)
    if (!arrival) return false
    const was = waiting.current
    if (was?.arrival === arrival) {
      if (was.late) return false
      // Sent once more while it waits, perhaps with other words: these are the ones.
      Object.assign(was, { words: wordsIn(box), again })
      return true
    }
    const wait: Waiting = { box, arrival, words: wordsIn(box), again, late: false }
    waiting.current = wait
    const timer = setTimeout(() => {
      wait.late = true
      say(true)
    }, FILES_WAIT_MS)
    void arrival.then((there) => {
      clearTimeout(timer)
      if (waiting.current === wait) waiting.current = null
      say(false)
      if (there && !wait.late && wordsIn(box) === wait.words) wait.again()
    })
    return true
  }
}
