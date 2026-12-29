import { afterEach, describe, expect, it, vi } from 'vitest'
import { clock, createRecorder, levelOf, micProblem, resample, wav } from './voice-recorder'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((accept) => (resolve = accept))
  return { promise, resolve }
}

function stream() {
  const stop = vi.fn()
  return { stop, stream: { getTracks: () => [{ stop }] } }
}

describe('the sound, as the server takes it', () => {
  it('goes from the microphone’s rate to 24 kHz', () => {
    const input = Float32Array.from({ length: 48_000 }, (_, at) => at / 48_000)
    const output = resample(input, 48_000, 24_000)
    expect(output).toHaveLength(24_000)
    expect(output[12_000]).toBeCloseTo(0.5, 3)
    expect(resample(new Float32Array(), 48_000, 24_000)).toHaveLength(0)
    expect(resample(input, 0, 24_000)).toHaveLength(0)
  })

  it('is a mono 16-bit PCM WAV', () => {
    const file = new DataView(wav(new Float32Array(24_000), 24_000))
    const ascii = (offset: number, length: number) =>
      String.fromCharCode(...new Uint8Array(file.buffer, offset, length))
    expect(ascii(0, 4)).toBe('RIFF')
    expect(ascii(8, 4)).toBe('WAVE')
    expect(file.getUint16(22, true)).toBe(1)
    expect(file.getUint32(24, true)).toBe(24_000)
    expect(file.getUint16(34, true)).toBe(16)
    expect(file.getUint32(40, true)).toBe(48_000)
  })

  it('says how loud a stretch is, 0 to 1', () => {
    expect(levelOf(new Float32Array(64))).toBe(0)
    expect(levelOf(Float32Array.from({ length: 64 }, () => 1))).toBe(1)
    expect(levelOf(Float32Array.from({ length: 64 }, () => 0.1))).toBeCloseTo(0.32, 5)
  })
})

describe('the words around a recording', () => {
  it('writes a length as m:ss', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(7_400)).toBe('0:07')
    expect(clock(65_500)).toBe('1:05')
  })

  it('says why the microphone didn’t open, and what to do', () => {
    const named = (name: string) => Object.assign(new Error('x'), { name })
    expect(micProblem(named('NotAllowedError'))).toMatch(/isn’t allowed\. Allow it/)
    expect(micProblem(named('NotFoundError'))).toMatch(/No microphone was found/)
    expect(micProblem(named('NotReadableError'))).toMatch(/busy/)
    expect(micProblem(new DOMException('x', 'SecurityError'))).toMatch(/can’t be used here/)
    expect(micProblem('nonsense')).toBe('The microphone couldn’t be opened.')
  })
})

describe('the recorder', () => {
  it('gives what was recorded, and nothing when only silence came through', async () => {
    const processor = { connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null as unknown }
    const node = { connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } }
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn(async () => stream().stream) },
    })
    vi.stubGlobal(
      'AudioContext',
      class {
        sampleRate = 24_000
        resume = async () => {}
        close = async () => {}
        createMediaStreamSource = () => node
        createScriptProcessor = () => processor
        createGain = () => node
      },
    )
    const recorded = async (sample: number) => {
      const recorder = createRecorder(() => undefined)
      await recorder.start()
      const samples = new Float32Array(2_400).fill(sample)
      const inputBuffer = { length: 2_400, numberOfChannels: 1, getChannelData: () => samples }
      ;(processor.onaudioprocess as (event: unknown) => void)({ inputBuffer })
      return recorder.stop()
    }
    expect(await recorded(0.2)).toMatchObject({ durationMs: 100 })
    // A muted microphone, or one the system keeps from the app.
    expect(await recorded(0)).toBeUndefined()
  })

  it('lets go of a microphone the prompt gives after a cancel', async () => {
    const permission = deferred<ReturnType<typeof stream>['stream']>()
    const AudioContext = vi.fn()
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(() => permission.promise) } })
    vi.stubGlobal('AudioContext', AudioContext)
    const { stop, stream: live } = stream()
    const recorder = createRecorder(() => undefined)
    const started = recorder.start().catch((error: unknown) => error)
    await recorder.cancel()
    permission.resolve(live)
    expect(await started).toMatchObject({ name: 'AbortError' })
    expect(stop).toHaveBeenCalledOnce()
    expect(AudioContext).not.toHaveBeenCalled()
    expect(recorder.startedAt()).toBeUndefined()
  })

  it('opens one microphone for two presses', async () => {
    const permission = deferred<ReturnType<typeof stream>['stream']>()
    const getUserMedia = vi.fn(() => permission.promise)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    vi.stubGlobal('AudioContext', vi.fn())
    const recorder = createRecorder(() => undefined)
    const first = recorder.start().catch((error: unknown) => error)
    await expect(recorder.start()).rejects.toThrow('Already recording.')
    expect(getUserMedia).toHaveBeenCalledOnce()
    await recorder.cancel()
    permission.resolve(stream().stream)
    await first
  })

  it('closes the stream and the audio when a cancel wins the race to start', async () => {
    const resumed = deferred<void>()
    const { stop, stream: live } = stream()
    const close = vi.fn(() => Promise.resolve())
    const createMediaStreamSource = vi.fn()
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: vi.fn(() => Promise.resolve(live)) },
    })
    vi.stubGlobal(
      'AudioContext',
      vi.fn(function () {
        return { close, createMediaStreamSource, resume: () => resumed.promise }
      }),
    )
    const recorder = createRecorder(() => undefined)
    const started = recorder.start().catch((error: unknown) => error)
    // Past the prompt, waiting for the audio to resume.
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
    await recorder.cancel()
    resumed.resolve()
    expect(await started).toMatchObject({ name: 'AbortError' })
    expect(stop).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(createMediaStreamSource).not.toHaveBeenCalled()
  })

  it('says there is no microphone where the page can’t record', async () => {
    vi.stubGlobal('navigator', {})
    const recorder = createRecorder(() => undefined)
    await expect(recorder.start()).rejects.toMatchObject({ name: 'SecurityError' })
    expect(await recorder.stop()).toBeUndefined()
  })
})
