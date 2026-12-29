/**
 * The microphone, for voice messages and dictation (Voice.tsx): records one clip at a time,
 * reports how loud it is as it goes (for the bar's waveform), and gives the clip as the server
 * takes it: mono 16-bit WAV at 24 kHz, at most two minutes.
 *
 * Moved from the classic client (apps/web `voice-recorder.ts`, `voice-capability.ts`) with its
 * behaviour and its guards, and without React: a recorder is an object the control holds. A
 * start is guarded before the permission prompt is awaited, so two presses can't open two
 * streams and leave one microphone live; a cancel during the prompt stops the stream it was
 * about to get.
 */

/** The server's rate and limit (`voice.transcribe`). */
export const SAMPLE_RATE = 24_000
export const MAX_RECORDING_MS = 120_000
const BUFFER_SIZE = 1_024
/** How often the loudness is told, at most. */
const LEVEL_EVERY_MS = 45

/** A clip as the server takes it: the WAV's bytes, and how long it is. */
export type Recording = { wav: ArrayBuffer; durationMs: number }

export type Recorder = {
  /** Opens the microphone (asking for it the first time) and starts recording. */
  start(): Promise<void>
  /** Stops and gives what was recorded, or nothing if there was no sound to keep. */
  stop(): Promise<Recording | undefined>
  /** Stops and throws what was recorded away; also a start still waiting for the prompt. */
  cancel(): Promise<void>
  /** When recording started (performance.now()), or undefined while it isn't. */
  startedAt(): number | undefined
}

/** Whether this page can record at all. */
export function canRecord(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    navigator.mediaDevices !== undefined &&
    'AudioContext' in globalThis
  )
}

type Live = {
  context: AudioContext
  source: MediaStreamAudioSourceNode
  processor: ScriptProcessorNode
  silent: GainNode
  stream: MediaStream
  chunks: Float32Array[]
  startedAt: number
}

type Starting = { cancelled: boolean; stream?: MediaStream; context?: AudioContext }

async function release(start: Starting) {
  const { stream, context } = start
  delete start.stream
  delete start.context
  for (const track of stream?.getTracks() ?? []) track.stop()
  await context?.close().catch(() => undefined)
}

/** `onLevel`: how loud it is, 0 to 1, a few times a second while recording. */
export function createRecorder(onLevel: (level: number) => void): Recorder {
  let live: Live | null = null
  let starting: Starting | undefined
  let toldAt = 0

  const teardown = async (): Promise<Live | null> => {
    const pending = starting
    starting = undefined
    if (pending) pending.cancelled = true
    const released = pending ? release(pending) : undefined
    const current = live
    live = null
    if (!current) {
      await released
      return null
    }
    current.processor.onaudioprocess = null
    current.source.disconnect()
    current.processor.disconnect()
    current.silent.disconnect()
    for (const track of current.stream.getTracks()) track.stop()
    await current.context.close().catch(() => undefined)
    return current
  }

  return {
    async start() {
      if (live || starting) throw new Error('Already recording.')
      if (!canRecord()) throw new DOMException('No microphone here.', 'SecurityError')
      const pending: Starting = { cancelled: false }
      starting = pending
      let source: MediaStreamAudioSourceNode | undefined
      let processor: ScriptProcessorNode | undefined
      let silent: GainNode | undefined
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        })
        pending.stream = stream
        if (pending.cancelled) throw new DOMException('Cancelled.', 'AbortError')
        const context = new AudioContext()
        pending.context = context
        await context.resume()
        if (pending.cancelled) throw new DOMException('Cancelled.', 'AbortError')
        source = context.createMediaStreamSource(stream)
        processor = context.createScriptProcessor(BUFFER_SIZE, 1, 1)
        silent = context.createGain()
        silent.gain.value = 0
        const current: Live = {
          context,
          source,
          processor,
          silent,
          stream,
          chunks: [],
          startedAt: performance.now(),
        }
        processor.onaudioprocess = (event) => {
          const mono = mixDown(event.inputBuffer)
          current.chunks.push(mono)
          const now = performance.now()
          if (now - toldAt < LEVEL_EVERY_MS) return
          toldAt = now
          onLevel(levelOf(mono))
        }
        source.connect(processor)
        processor.connect(silent)
        silent.connect(context.destination)
        live = current
        delete pending.stream
        delete pending.context
        toldAt = 0
      } catch (error) {
        processor?.disconnect()
        source?.disconnect()
        silent?.disconnect()
        await release(pending)
        throw error
      } finally {
        if (starting === pending) starting = undefined
      }
    },

    async stop() {
      const current = await teardown()
      if (!current) return undefined
      const merged = merge(current.chunks)
      const kept = merged.subarray(
        0,
        Math.min(
          merged.length,
          Math.floor(current.context.sampleRate * (MAX_RECORDING_MS / 1_000)),
        ),
      )
      const samples = resample(kept, current.context.sampleRate, SAMPLE_RATE)
      if (!samples.some(isSound)) return undefined
      return {
        wav: wav(samples, SAMPLE_RATE),
        durationMs: Math.max(1, Math.round((samples.length / SAMPLE_RATE) * 1_000)),
      }
    },

    async cancel() {
      await teardown()
    },

    startedAt: () => live?.startedAt,
  }
}

/** What went wrong opening the microphone, in words for the chat box. */
export function micProblem(error: unknown): string {
  const name = error instanceof Error || error instanceof DOMException ? error.name : ''
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'The microphone isn’t allowed. Allow it in your system’s settings, then try again.'
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'No microphone was found. Connect one and try again.'
    case 'NotReadableError':
    case 'TrackStartError':
      return 'The microphone is busy. Close other apps using it and try again.'
    case 'SecurityError':
      return 'The microphone can’t be used here.'
    default:
      return 'The microphone couldn’t be opened.'
  }
}

/** A clip's length as m:ss. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1_000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/* ---------- The sound itself ---------- */

function mixDown(input: AudioBuffer): Float32Array {
  const mono = new Float32Array(input.length)
  for (let channel = 0; channel < input.numberOfChannels; channel += 1) {
    const data = input.getChannelData(channel)
    for (let at = 0; at < data.length; at += 1) mono[at] = (mono[at] ?? 0) + (data[at] ?? 0)
  }
  const channels = Math.max(1, input.numberOfChannels)
  for (let at = 0; at < mono.length; at += 1) mono[at] = (mono[at] ?? 0) / channels
  return mono
}

/** A muted microphone, or one the system keeps from the app, gives samples that are all zero:
    a real one is never that still. */
const isSound = (sample: number) => Math.abs(sample) > 1 / 0x8000

/** How loud a stretch is, 0 to 1 (its RMS, lifted so speech reaches the top). */
export function levelOf(samples: Float32Array): number {
  let squares = 0
  for (const sample of samples) squares += sample * sample
  return Math.min(1, Math.sqrt(squares / Math.max(1, samples.length)) * 3.2)
}

function merge(chunks: Float32Array[]): Float32Array {
  const merged = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return merged
}

/** From one rate to another by straight lines between neighbouring samples. */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (!Number.isFinite(from) || from <= 0 || samples.length === 0) return new Float32Array()
  if (from === to) return samples.slice()
  const ratio = from / to
  const out = new Float32Array(Math.max(1, Math.round(samples.length / ratio)))
  for (let at = 0; at < out.length; at += 1) {
    const source = at * ratio
    const left = Math.floor(source)
    const right = Math.min(samples.length - 1, left + 1)
    const a = samples[left] ?? 0
    out[at] = a + ((samples[right] ?? a) - a) * (source - left)
  }
  return out
}

/** A mono 16-bit PCM WAV file. */
export function wav(samples: Float32Array, rate: number): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2))
  const ascii = (offset: number, text: string) => {
    for (let at = 0; at < text.length; at += 1) view.setUint8(offset + at, text.charCodeAt(at))
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let at = 0; at < samples.length; at += 1) {
    const sample = Math.max(-1, Math.min(1, samples[at] ?? 0))
    view.setInt16(44 + at * 2, Math.round(sample * (sample < 0 ? 0x8000 : 0x7fff)), true)
  }
  return view.buffer
}

export function base64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}
