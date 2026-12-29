/**
 * The recordings of voice messages, to play and to draw: read from TasteCode's server by the
 * path the chat's message names (`chat.voice`), or, for one just sent, the recording this
 * window made, until the server's path for it comes. A few are kept, so one that is drawn
 * again (a turn that comes back into the page) has its sound at once.
 */
import { VOICE_MESSAGE_MAX_MS, VOICE_MESSAGE_MIME } from '@harness/contracts/voice-message'
import { request } from '../../host'

export type Recording = {
  /** A `blob:` URL to play. */
  url: string
  /** How loud each stretch is, 0 to 1, one for each bar (`barsFor`). */
  levels: number[]
}

const KEEP = 24
/** A WAV's header, as the recorder writes it (voice-recorder.ts). */
const HEADER = 44
const FEWEST = 18
const MOST = 44
/** A message this long has the most bars. */
const LONG_MS = 60_000

/** How many bars a message this long is drawn with: a longer one is wider, up to a minute. */
export const barsFor = (ms: number) =>
  Math.round(FEWEST + (MOST - FEWEST) * Math.min(1, ms / Math.min(LONG_MS, VOICE_MESSAGE_MAX_MS)))

/** How loud each of `bars` stretches of a mono 16-bit WAV is, against its loudest. */
export function levelsOf(wav: ArrayBuffer, bars: number): number[] {
  const sound = new DataView(wav, Math.min(HEADER, wav.byteLength))
  const samples = Math.floor(sound.byteLength / 2)
  const levels = Array.from({ length: bars }, (_, bar) => {
    const from = Math.floor((bar * samples) / bars)
    const to = Math.floor(((bar + 1) * samples) / bars)
    let squares = 0
    for (let at = from; at < to; at += 1) squares += (sound.getInt16(at * 2, true) / 0x8000) ** 2
    return Math.sqrt(squares / Math.max(1, to - from))
  })
  // Silence stays flat instead of its noise filling the height.
  const loudest = Math.max(0.01, ...levels)
  return levels.map((level) => level / loudest)
}

const made = (wav: ArrayBuffer, ms: number): Recording => ({
  url: URL.createObjectURL(new Blob([wav], { type: VOICE_MESSAGE_MIME })),
  levels: levelsOf(wav, barsFor(ms)),
})

/** Those this window just sent, by the name they went under. */
const sent = new Map<string, Recording>()
const kept = new Map<string, Promise<Recording | null>>()

/** Keeps a recording that is being sent, so its message shows and plays at once. */
export function keepSent(name: string, wav: ArrayBuffer, ms: number) {
  sent.set(name, made(wav, ms))
}

export const sentNow = (name: string) => sent.get(name)

function trim() {
  for (const [key, old] of kept) {
    if (kept.size <= KEEP) break
    kept.delete(key)
    void old.then((recording) => recording && URL.revokeObjectURL(recording.url))
  }
}

/** The recording at `path` of a chat's message (`name`: what it was sent under); null when it
    can't be read (gone from the disk). */
export function recordingOf(
  chat: string,
  path: string,
  name: string,
  ms: number,
): Promise<Recording | null> {
  const key = `${chat}\n${path}`
  const has = kept.get(key)
  if (has) {
    // Used again: the last to go.
    kept.delete(key)
    kept.set(key, has)
    return has
  }
  const own = sent.get(name)
  sent.delete(name)
  const read = own
    ? Promise.resolve(own)
    : request((id) => ({ type: 'chat.voice', id, chat, path }), 'chat.voice').then(({ data }) => {
        if (!data) return null
        const binary = atob(data)
        const bytes = new Uint8Array(binary.length)
        for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at)
        return made(bytes.buffer, ms)
      })
  const asked = read.catch(() => null)
  kept.set(key, asked)
  void asked.then((recording) => {
    if (!recording && kept.get(key) === asked) kept.delete(key)
  })
  trim()
  return asked
}
