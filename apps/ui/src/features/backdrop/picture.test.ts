// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientMessage, HostMessage } from '@yolren/contracts'

const sent: ClientMessage[] = []
const listeners = new Set<(message: HostMessage) => void>()
const fakeHost = { available: true }
vi.mock('../../host', () => ({
  host: {
    get available() {
      return fakeHost.available
    },
    send: (message: ClientMessage) => sent.push(message),
    on: (listener: (message: HostMessage) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  },
}))

const fromHost = (message: HostMessage) => {
  for (const listener of listeners) listener(message)
}

beforeEach(() => {
  sent.length = 0
  listeners.clear()
  fakeHost.available = true
  localStorage.clear()
  vi.resetModules()
})
afterEach(() => vi.restoreAllMocks())

const load = () => import('./picture')
const PNG = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]

describe('which files may be a background picture', () => {
  it('takes PNG, JPEG and WebP up to the limit, and nothing empty, bigger or of another kind', async () => {
    const { pictureProblem, PICTURE_FILE_MAX } = await load()
    expect(pictureProblem({ type: 'image/png', size: 10 })).toBeUndefined()
    expect(pictureProblem({ type: 'image/jpeg', size: PICTURE_FILE_MAX })).toBeUndefined()
    expect(pictureProblem({ type: 'image/webp', size: 1 })).toBeUndefined()
    expect(pictureProblem({ type: 'image/svg+xml', size: 10 })).toMatch(/PNG, JPEG or WebP/)
    expect(pictureProblem({ type: 'image/gif', size: 10 })).toMatch(/PNG, JPEG or WebP/)
    expect(pictureProblem({ type: '', size: 10 })).toMatch(/PNG, JPEG or WebP/)
    expect(pictureProblem({ type: 'image/png', size: 0 })).toMatch(/empty/)
    expect(pictureProblem({ type: 'image/png', size: PICTURE_FILE_MAX + 1 })).toMatch(/50 MB/)
  }, 20_000) // the first case pays for loading the module; slow on a busy machine

  it('goes by the bytes, not the name', async () => {
    const { looksLikePicture } = await load()
    expect(looksLikePicture(new Uint8Array(PNG))).toBe(true)
    expect(looksLikePicture(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe(true)
    const webp = new TextEncoder().encode('RIFF\u0001\u0000\u0000\u0000WEBP')
    expect(looksLikePicture(webp)).toBe(true)
    expect(looksLikePicture(new TextEncoder().encode('<svg xmlns="http://www.w3.org'))).toBe(false)
    expect(looksLikePicture(new TextEncoder().encode('GIF89a'))).toBe(false)
    expect(looksLikePicture(new Uint8Array())).toBe(false)
  })

  it('refuses a file of the wrong kind or a broken one before anything is kept', async () => {
    const { preparePicture, PictureError } = await load()
    const svg = new File(['<svg/>'], 'sky.svg', { type: 'image/svg+xml' })
    await expect(preparePicture(svg)).rejects.toBeInstanceOf(PictureError)
    const lying = new File(['not a picture at all'], 'sky.png', { type: 'image/png' })
    await expect(preparePicture(lying)).rejects.toThrow('That picture could not be opened.')
    const broken = new File([new Uint8Array([...PNG, 1, 2, 3])], 'sky.png', { type: 'image/png' })
    vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('decode')))
    await expect(preparePicture(broken)).rejects.toThrow('That picture could not be opened.')
    vi.unstubAllGlobals()
    expect(sent).toEqual([])
  })

  it('scales down to fit a screen, never up', async () => {
    const { fitWithin, PICTURE_EDGE } = await load()
    expect(fitWithin(8000, 6000, PICTURE_EDGE)).toEqual({ width: 2560, height: 1920 })
    expect(fitWithin(3000, 9000, PICTURE_EDGE)).toEqual({ width: 853, height: 2560 })
    expect(fitWithin(903, 600, PICTURE_EDGE)).toEqual({ width: 903, height: 600 })
  })
})

describe('how the picture shows', () => {
  it('starts at the default, keeps steps within 0-100 and remembers them', async () => {
    const picture = await load()
    expect(picture.pictureLook()).toEqual(picture.DEFAULT_PICTURE_LOOK)
    picture.setPictureLook({ amount: 140, blur: -3 })
    expect(picture.pictureLook()).toEqual({ amount: 100, blur: 0 })
    expect(JSON.parse(localStorage.getItem('yolren.backdrop.picture')!)).toEqual({
      amount: 100,
      blur: 0,
    })
    vi.resetModules()
    expect((await load()).pictureLook()).toEqual({ amount: 100, blur: 0 })
  })

  it('drops what is not a number', async () => {
    const { normalizePictureLook, DEFAULT_PICTURE_LOOK } = await load()
    expect(normalizePictureLook({ amount: 'x', blur: null, more: 1 })).toEqual(DEFAULT_PICTURE_LOOK)
    expect(normalizePictureLook(null)).toEqual(DEFAULT_PICTURE_LOOK)
  })
})

describe('the kept picture', () => {
  const url = 'data:image/png;base64,iVBORw0KGgo='

  it('is unknown until the host answers, and asks the host once when first wanted', async () => {
    const { keptPicture, onKeptPicture } = await load()
    expect(sent).toEqual([])
    // What useKeptPicture subscribes with.
    onKeptPicture(() => {})
    onKeptPicture(() => {})
    const seen = keptPicture
    expect(sent).toEqual([{ type: 'background.watch' }])
    expect(seen()).toEqual({ known: false })
    fromHost({ type: 'background.state', picture: url })
    expect(seen()).toEqual({ known: true, picture: url })
    fromHost({ type: 'background.state' })
    expect(seen()).toEqual({ known: true })
  })

  it('sends a chosen picture to the host and null to remove it', async () => {
    const { savePicture } = await load()
    savePicture(url)
    savePicture(null)
    expect(sent).toEqual([
      { type: 'background.save', picture: url },
      { type: 'background.save', picture: null },
    ])
  })

  it('is none to stand behind anything while it is turned all the way down', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const { act, createElement } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { usePictured, savePicture, setPictureLook } = await load()
    savePicture(url)
    const seen: boolean[] = []
    const Seen = () => {
      seen.push(usePictured())
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Seen)))
    await act(async () => setPictureLook({ amount: 0 }))
    await act(async () => setPictureLook({ amount: 40 }))
    await act(async () => root.unmount())
    expect(seen).toEqual([true, false, true])
  })

  it('without a host, lives in the page only', async () => {
    fakeHost.available = false
    const { savePicture, keptPicture, onKeptPicture } = await load()
    onKeptPicture(() => {})
    const seen = keptPicture
    expect(seen()).toEqual({ known: true })
    savePicture(url)
    expect(seen()).toEqual({ known: true, picture: url })
    expect(sent).toEqual([])
  })
})
