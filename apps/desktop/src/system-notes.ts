import { createHash } from 'node:crypto'
import type { LuneriNote } from './luneri-ipc.js'

/**
 * The page's notifications in the system: one for each chat, a newer one in the place of the one
 * before, and gone from the system's list too once the chat was seen.
 *
 * Windows says `close` when a banner has had its time, and keeps the notification in its list. The
 * object must stay until it is really gone: a notification whose object was collected does nothing
 * when it is pressed there.
 */

/** What Electron's Notification is asked for here. */
export type SystemNotification = {
  on(event: 'show' | 'click', listener: () => void): unknown
  on(event: 'close', listener: (details?: { reason?: string }) => void): unknown
  on(event: 'failed', listener: (event: unknown, error: string) => void): unknown
  show(): void
  close(): void
}

export type NoteOptions = {
  id: string
  title: string
  body: string
  silent: boolean
  toastXml?: string
}

export type SystemNotesHost = {
  platform: NodeJS.Platform
  /** This Windows knows urgent notifications (`takesUrgent`). */
  urgent: boolean
  create(options: NoteOptions): SystemNotification
  /** Shows it now, or once an agent has let go of the computer (toast-hold.ts). */
  hold(show: () => { close(): void } | undefined): { close(): void } | undefined
  /** Brings the window up, on that chat where there is one. */
  open(tag: string): void
}

/** The first Windows that lets an urgent notification through Do not disturb. */
const URGENT_BUILD = 22546

/** Whether the system knows `scenario="urgent"`; one before it gets an ordinary notification.
    `release`: as Node says it, "10.0.22631". */
export const takesUrgent = (platform: NodeJS.Platform, release: string): boolean =>
  platform === 'win32' && Number(release.split('.')[2]) >= URGENT_BUILD

/** The most kept: a day of chats in Windows' list, whose own limit is 20 for each app. */
const MOST = 100

/** Marks a notification of ours on a system that hands back nothing but its name (macOS). */
const NAME = 'chat:'

/**
 * What the system knows a chat's notification by: the same for the same chat, so that a newer one
 * takes the place of the one before. Windows takes 64 characters at most, and none of XML's own.
 */
export function noteId(tag: string, platform: NodeJS.Platform): string {
  if (platform === 'darwin') return `${NAME}${tag}`
  return createHash('sha256').update(tag).digest('hex').slice(0, 40)
}

/** The chat a notification from an earlier run of the app was about (macOS hands back its name). */
export const tagOfId = (id: string): string | undefined =>
  id.startsWith(NAME) ? id.slice(NAME.length) : undefined

const ESCAPES = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&apos;'],
])
/** As XML's text. What XML has no place for would cost the whole notification. */
const xml = (text: string) =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/[&<>"']/g, (one) => ESCAPES.get(one) ?? '')

/**
 * The notification as Windows is told it. Electron's own says nothing of what it is about, and one
 * from before a restart could then only open the app: `launch` comes back when it is pressed.
 * With an app's first `urgent` one Windows asks the person, once, whether it may send those.
 */
export function toastXml(note: LuneriNote, id: string, urgent = false): string {
  const launch = `type=click&tag=${id}&chat=${encodeURIComponent(note.tag)}`
  const lines = [note.title, note.body].filter((line) => line.trim() !== '')
  return [
    `<toast${urgent ? ' scenario="urgent"' : ''} launch="${xml(launch)}">`,
    '<visual><binding template="ToastGeneric">',
    ...(lines.length ? lines : [' ']).map((line) => `<text>${xml(line)}</text>`),
    '</binding></visual>',
    note.silent === true ? '<audio silent="true"/>' : '',
    '</toast>',
  ].join('')
}

/** The chat in what Windows hands back (`launch`), of any run; nothing where it says none. */
export function tagOfLaunch(launch: string): string | undefined {
  const found = /(?:^|&)chat=([^&]*)/.exec(launch)?.[1]
  if (found === undefined) return undefined
  try {
    return decodeURIComponent(found)
  } catch {
    return undefined
  }
}

type Up = { handle: { close(): void } | undefined }

export type NoteHeard = {
  /** The system took it. */
  shown?(): void
  /** It did not, and says why. */
  failed?(error: string): void
}

export class SystemNotes {
  readonly #up = new Map<string, Up>()
  readonly #host: SystemNotesHost

  constructor(host: SystemNotesHost) {
    this.#host = host
  }

  /** How many are up or in the system's list. */
  get size(): number {
    return this.#up.size
  }

  post(note: LuneriNote, heard: NoteHeard = {}): void {
    const { platform, urgent } = this.#host
    const id = noteId(note.tag, platform)
    // The one before first: closing it later would take this one away, they have one name.
    this.#take(note.tag)
    const one = this.#host.create({
      id,
      title: note.title,
      body: note.body,
      silent: note.silent === true,
      ...(platform === 'win32'
        ? { toastXml: toastXml(note, id, urgent && note.urgent === true) }
        : {}),
    })
    const up: Up = { handle: undefined }
    const gone = () => {
      if (this.#up.get(note.tag) === up) this.#up.delete(note.tag)
    }
    one.on('show', () => heard.shown?.())
    one.on('failed', (_event, error) => {
      gone()
      heard.failed?.(error)
    })
    one.on('close', (details) => {
      // Its banner had its time: Windows has it in its list from here on.
      if (details?.reason !== 'timedOut') gone()
    })
    one.on('click', () => {
      // Windows keeps a pressed one in its list unless it is closed.
      this.#take(note.tag)
      this.#host.open(note.tag)
    })
    this.#up.set(note.tag, up)
    up.handle = this.#host.hold(() => {
      one.show()
      return one
    })
    for (const tag of this.#up.keys()) {
      if (this.#up.size <= MOST) break
      this.#up.delete(tag)
    }
  }

  /** These chats were seen: what the system still shows of them is old. */
  seen(tags: readonly string[]): void {
    for (const tag of tags) this.#take(tag)
  }

  #take(tag: string): void {
    const up = this.#up.get(tag)
    if (!up) return
    this.#up.delete(tag)
    up.handle?.close()
  }
}
