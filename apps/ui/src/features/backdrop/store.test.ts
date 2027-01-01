// @vitest-environment happy-dom
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sent: { type: string }[] = []
const heard = new Set<(message: unknown) => void>()
vi.mock('../../host', () => ({
  host: {
    available: true,
    send: (message: { type: string }) => void sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => void heard.delete(listener)
    },
  },
}))

const KEPT = {
  id: 'one-1',
  where: 'app',
  dim: 30,
  blur: 0,
  focus: { x: 0.2, y: 0.6 },
  size: { width: 2560, height: 1600 },
  tone: { bright: 220, dark: 30, busy: 0.3, mean: [90, 80, 70] },
  sharp: { bright: 240, dark: 10, busy: 0.4, mean: [90, 80, 70] },
  small: 'data:image/webp;base64,AAAA',
  soft: false,
}
const READY = {
  blob: new Blob(['picture'], { type: 'image/webp' }),
  dataUrl: 'data:image/webp;base64,cGljdHVyZQ==',
  size: { width: 3000, height: 2000 },
  tone: { bright: 255, dark: 0, busy: 0.5, mean: [128, 128, 128] as const },
  small: 'data:image/webp;base64,BBBB',
  preview: new Blob(['small'], { type: 'image/webp' }),
  soft: false,
}
const root = document.documentElement
const sheet = () => document.getElementById('yl-picture')?.textContent ?? ''
const kept = () => JSON.parse(localStorage.getItem('yolren.picture') ?? 'null') as typeof KEPT
const grounds = vi.fn()

const fresh = async (from: unknown = KEPT) => {
  vi.resetModules()
  if (from) localStorage.setItem('yolren.picture', JSON.stringify(from))
  const store = await import('./store')
  store.startBackdrop()
  return store
}

beforeEach(() => {
  localStorage.clear()
  sent.length = 0
  heard.clear()
  grounds.mockClear()
  document.getElementById('yl-picture')?.remove()
  delete root.dataset['backdrop']
  vi.stubGlobal('yolren', { grounds, zoom: { get: () => 1 }, frame: {} })
})
afterEach(() => vi.unstubAllGlobals())

describe('a background of one’s own', () => {
  it('costs nothing while there is none', async () => {
    const { backdropView } = await fresh(null)
    expect(backdropView().backdrop).toBeUndefined()
    expect([sheet(), root.dataset['backdrop'], sent.length]).toEqual(['', undefined, 0])
  })

  it('is there at the start, from the shell, without asking anybody for it', async () => {
    const { backdropView } = await fresh()
    expect(backdropView().url).toBe('tastecode-attachment://background/one-1-0')
    expect(root.dataset['backdrop']).toBe('app')
    expect(sheet()).toMatch(/data-theme='dark'[^}]*--bd-ground: rgb\(9 9 9 \/ 0\.\d+\)/)
    expect(sheet()).toMatch(/data-theme='light'[^}]*--bd-chat: rgb\(255 255 255 \/ 0\.\d+\)/)
    expect(sent).toEqual([])
  })

  it('takes nothing kept that is broken, and closes the veil over what was never measured', async () => {
    const { backdropIn } = await fresh(null)
    for (const broken of [null, 3, {}, { id: 'a' }, { ...KEPT, id: '../x' }, { ...KEPT, size: 0 }])
      expect(backdropIn(broken)).toBeUndefined()
    const odd = backdropIn({ ...KEPT, where: 'moon', dim: 900, blur: 'x', focus: null, tone: 1 })!
    expect(odd).toMatchObject({ where: 'start', dim: 100, blur: 0, focus: { x: 0.5, y: 0.5 } })
    expect(odd.tone).toMatchObject({ bright: 255, dark: 0 })
    expect(backdropIn({ ...KEPT, small: 'url(https://a.b/c.png)' })!.small).toBe('')
  })

  it('shows and keeps what is set, and tells the window its colour', async () => {
    const { setBackdrop, backdropView } = await fresh()
    const share = () => Number(/--bd-ground: rgb\(9 9 9 \/ ([\d.]+)/.exec(sheet())![1])
    const before = share()
    setBackdrop({ dim: 90 })
    expect(share()).toBeGreaterThan(before)
    expect(kept().dim).toBe(90)
    expect(grounds).toHaveBeenLastCalledWith({
      dark: expect.stringMatching(/^#[\da-f]{6}$/i),
      light: expect.stringMatching(/^#[\da-f]{6}$/i),
    })
    setBackdrop({ where: 'start', focus: { x: 1, y: 0 } })
    expect(root.dataset['backdrop']).toBe('start')
    expect(backdropView().backdrop).toMatchObject({ focus: { x: 1, y: 0 }, dim: 90 })
    // Alone on New chat, a window's edge has the page's own colour.
    expect(grounds).toHaveBeenLastCalledWith({})
    expect(localStorage.getItem('yolren.picture.sheet')).toBe(sheet())
  })

  it('covers it as the sharp picture needs until a blur it was closed in the middle of is made', async () => {
    const weak = { bright: 60, dark: 200, busy: 0, mean: [90, 80, 70] }
    const share = () => Number(/--bd-ground: rgb\(9 9 9 \/ ([\d.]+)/.exec(sheet())![1])
    await fresh({ ...KEPT, blur: 40 })
    const sharp = share()
    // Made and kept: its own measure counts, and nobody is asked for the picture.
    await fresh({ ...KEPT, blur: 40, tone: weak })
    expect(share()).toBeLessThan(sharp)
    expect(sent).toEqual([])
    const { setBackdrop } = await fresh({ ...KEPT, tone: weak, sharp: KEPT.tone })
    setBackdrop({ blur: 40 })
    await fresh(kept())
    expect(share()).toBe(sharp)
    await vi.waitFor(() => expect(sent).toContainEqual({ type: 'background.watch' }))
  })

  it('tells the window its colour again at the start, after the themes told theirs', async () => {
    await fresh()
    expect(grounds).toHaveBeenLastCalledWith({
      dark: expect.stringMatching(/^#[\da-f]{6}$/i),
      light: expect.stringMatching(/^#[\da-f]{6}$/i),
    })
  })

  it('hands a new picture to the host once, and keeps where it shows', async () => {
    const { putPicture, setBackdrop, backdropView } = await fresh()
    putPicture(READY)
    expect(sent).toEqual([{ type: 'background.save', picture: READY.dataUrl }])
    expect(backdropView().backdrop).toMatchObject({ where: 'app', dim: 30, blur: 0 })
    expect(backdropView().backdrop!.id).not.toBe('one-1')
    expect(backdropView().url).toMatch(/^blob:/)
    // Its place and its veil are no reason to write or read it again.
    setBackdrop({ dim: 10, focus: { x: 0, y: 0 } })
    expect(sent).toHaveLength(1)
  })

  it('is only not shown after Reset, and Undo has it back as it was', async () => {
    const { putPicture, setBackdrop, takeOut, backdropView } = await fresh(null)
    putPicture(READY)
    setBackdrop({ dim: 40, where: 'app' })
    const before = backdropView()
    const back = takeOut()
    expect(backdropView()).toMatchObject({ backdrop: undefined, hasOwn: true })
    expect([sheet(), root.dataset['backdrop'], kept()]).toEqual(['', undefined, null])
    back!()
    expect(backdropView()).toEqual(before)
    expect(root.dataset['backdrop']).toBe('app')
    // The file in the app's folder was never touched.
    expect(sent).toEqual([{ type: 'background.save', picture: READY.dataUrl }])
  })

  it('outlives a Reset that comes while it is switched off, and the next start', async () => {
    const first = await fresh()
    first.switchBackdrop(false)
    first.takeOut()
    const next = await fresh(null)
    expect(next.backdropView()).toMatchObject({ backdrop: undefined, hasOwn: true })
    // As the app came: the clouds are first, and the picture is beside them.
    next.switchBackdrop(true)
    expect(next.kindOf(next.backdropView().backdrop!)).toBe('clouds')
    next.showKind('own')
    expect(next.backdropView().backdrop).toMatchObject({ id: 'one-1', dim: 30 })
    expect(next.backdropView().url).toContain('background/one-1')
    expect(sent).toEqual([])
  })

  it('falls back to the plain page when the kept file is gone', async () => {
    const { pictureFailed, backdropView } = await fresh()
    pictureFailed('tastecode-attachment://background/another-0')
    expect(backdropView().lost).toBe(false)
    pictureFailed(backdropView().url!)
    expect(backdropView()).toMatchObject({ lost: true, url: undefined })
    expect([sheet(), root.dataset['backdrop']]).toEqual(['', undefined])
  })

  it('is on the page before any of the interface runs, but not in the setup window', async () => {
    const { setBackdrop } = await fresh()
    setBackdrop({ dim: 20 })
    const start = sheet()
    const script = readFileSync(
      path.join(import.meta.dirname, '..', '..', '..', 'public', 'theme-start.js'),
      'utf8',
    )
    const again = () => {
      document.getElementById('yl-picture')?.remove()
      delete root.dataset['backdrop']
      new Function(script)()
    }
    again()
    expect([sheet(), root.dataset['backdrop']]).toEqual([start, 'app'])
    location.hash = '#setup'
    again()
    expect([sheet(), root.dataset['backdrop']]).toEqual(['', undefined])
    location.hash = ''
    delete root.dataset['setup']
  })
})

describe('the clouds behind the app', () => {
  const both = () => ['dark', 'light'] as const
  const clouds = (look: string) => `./backdrop/clouds-${look}.webp`
  /** Settings' slider, and what it takes: pictures are neither opened nor drawn here. */
  const withPictures = () => {
    const close = vi.fn()
    const opened: string[] = []
    vi.stubGlobal(
      'Image',
      class {
        src = ''
        decode = async () => void opened.push(this.src)
      },
    )
    vi.stubGlobal('createImageBitmap', async () => ({ width: 2560, height: 1600, close }))
    const context = {
      drawImage: () => {},
      clearRect: () => {},
      getImageData: () => ({ data: new Uint8ClampedArray(4 * 4).fill(90) }),
    }
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext = () => context
        convertToBlob = async () => new Blob(['soft'], { type: 'image/webp' })
      },
    )
    return { opened, close }
  }

  it('are there at once when the background is switched on, dark and light, and asked of nobody', async () => {
    const { switchBackdrop, backdropView, kindOf } = await fresh(null)
    expect(backdropView().backdrop).toBeUndefined()
    switchBackdrop(true)
    for (const look of both()) {
      const { backdrop, url, preview, lost, hasOwn } = backdropView(look)
      expect([kindOf(backdrop!), url, preview, lost, hasOwn]).toEqual([
        'clouds',
        clouds(look),
        clouds(look),
        false,
        false,
      ])
      expect(existsSync(path.join(import.meta.dirname, '../../../public', url!))).toBe(true)
    }
    expect(backdropView().backdrop).toMatchObject({ where: 'start', dim: 0, blur: 0 })
    expect(root.dataset['backdrop']).toBe('start')
    expect(sent).toEqual([])
    switchBackdrop(false)
    expect([sheet(), root.dataset['backdrop']]).toEqual(['', undefined])
  })

  it('stay off for who has nothing on, and a picture of one’s own stays', async () => {
    expect((await fresh(null)).backdropView().backdrop).toBeUndefined()
    localStorage.clear()
    const { backdropView, kindOf } = await fresh()
    expect(kindOf(backdropView().backdrop!)).toBe('own')
    expect(backdropView().url).toBe('tastecode-attachment://background/one-1-0')
  })

  it('are one press away from a picture of one’s own, and that one press from them', async () => {
    const { showKind, setBackdrop, backdropView, kindOf } = await fresh()
    showKind('clouds')
    expect(backdropView().url).toBe(clouds('light'))
    expect(backdropView()).toMatchObject({ hasOwn: true, backdrop: { where: 'app', dim: 0 } })
    setBackdrop({ dim: 15, where: 'start' })
    showKind('own')
    // Its own strength and place as before; where it shows is asked once for both.
    expect(backdropView().backdrop).toMatchObject({
      id: 'one-1',
      dim: 30,
      focus: KEPT.focus,
      where: 'start',
    })
    expect(backdropView().url).toBe('tastecode-attachment://background/one-1-0')
    showKind('clouds')
    expect(backdropView().backdrop!.dim).toBe(15)
    expect(kindOf(backdropView().backdrop!)).toBe('clouds')
    // The picture never left the computer's folder, so nothing was sent or asked.
    expect(sent).toEqual([])
  })

  it('come back after a start, with the other picture waiting, and after off and on again', async () => {
    const first = await fresh()
    first.showKind('clouds')
    first.setBackdrop({ dim: 20, focus: { x: 0.2, y: 0.4 } })
    const second = await fresh(null)
    expect(second.backdropView('dark')).toMatchObject({
      url: clouds('dark'),
      hasOwn: true,
      backdrop: { dim: 20, focus: { x: 0.2, y: 0.4 } },
    })
    second.switchBackdrop(false)
    const third = await fresh(null)
    expect([third.backdropView().backdrop, sheet()]).toEqual([undefined, ''])
    third.switchBackdrop(true)
    expect(third.backdropView().backdrop).toMatchObject({ dim: 20, where: 'app' })
    third.showKind('own')
    expect(third.backdropView().backdrop!.id).toBe('one-1')
    third.switchBackdrop(false)
    third.switchBackdrop(true)
    expect(third.backdropView().backdrop!.id).toBe('one-1')
  })

  it('take the place of a picture that is removed for good', async () => {
    const { removeOwn, backdropView, kindOf } = await fresh()
    removeOwn()
    expect(kindOf(backdropView().backdrop!)).toBe('clouds')
    expect(backdropView()).toMatchObject({ hasOwn: false, backdrop: { where: 'app' } })
    expect(sent).toEqual([{ type: 'background.save', picture: null }])
  })

  it('leave without a trace with Reset, and come back with Undo', async () => {
    const { switchBackdrop, setBackdrop, takeOut, backdropView } = await fresh(null)
    switchBackdrop(true)
    setBackdrop({ dim: 25 })
    const back = takeOut()
    expect([backdropView().backdrop, localStorage.length]).toEqual([undefined, 0])
    back!()
    expect(backdropView().backdrop?.dim).toBe(25)
    expect(sent).toEqual([])
  })

  it('leave the dark page open and cover the sidebar, until the light is brought up to the words', async () => {
    const { switchBackdrop, setBackdrop } = await fresh(null)
    switchBackdrop(true)
    const share = (token: string) =>
      Number(
        new RegExp(`data-theme='dark'[^}]*--${token}: rgb\\([\\d ]+/ ([\\d.]+)`).exec(sheet())![1],
      )
    const [open, rail] = [share('bd-ground'), share('bd-rail')]
    expect(open).toBeLessThan(0.35)
    expect(1 - (1 - open) * (1 - rail)).toBeGreaterThan(0.68)
    setBackdrop({ focus: { x: 0.5, y: 0.9 } })
    expect(share('bd-ground')).toBeGreaterThan(0.68)
    expect(share('bd-rail')).toBe(0)
  })

  it('are blurred once for each look in Settings, with nothing kept of it but how it was measured', async () => {
    const { opened, close } = withPictures()
    const store = await fresh(null)
    store.switchBackdrop(true)
    const done = store.editBackdrop()
    store.setBackdrop({ blur: 40 })
    // Until they are made a small copy stands there, which is as soft.
    expect(store.backdropView('dark').url).toMatch(/^data:image\/webp/)
    await vi.waitFor(() => expect(store.backdropView().backdrop!.made).toBe(true))
    for (const look of both()) expect(store.backdropView(look).url).toMatch(/^blob:/)
    expect(new Set(opened)).toEqual(new Set(both().map(clouds)))
    expect(opened).toHaveLength(2)
    done()
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(2))
    // Nobody keeps them: the next start makes the one it shows.
    opened.length = 0
    const next = await fresh(null)
    expect(next.backdropView('light').url).toMatch(/^data:/)
    await vi.waitFor(() => expect(next.backdropView('light').url).toMatch(/^blob:/))
    expect(opened).toEqual([clouds('light')])
    expect(sent).toEqual([])
    next.setBackdrop({ blur: 0 })
    await vi.waitFor(() => expect(next.backdropView('light').url).toBe(clouds('light')))
  })

  it('are asked for before any of the interface runs', async () => {
    const { switchBackdrop } = await fresh(null)
    switchBackdrop(true)
    const start = sheet()
    const asked: string[] = []
    vi.stubGlobal(
      'Image',
      class {
        set src(of: string) {
          asked.push(of)
        }
      },
    )
    localStorage.setItem('yolren.theme', 'dark')
    document.getElementById('yl-picture')?.remove()
    new Function(
      readFileSync(path.join(import.meta.dirname, '../../../public/theme-start.js'), 'utf8'),
    )()
    expect(asked).toEqual([clouds('dark')])
    expect(sheet()).toBe(start)
  })
})
