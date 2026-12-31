// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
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

  it('is gone without a trace, and Undo has it back as it was', async () => {
    const { putPicture, setBackdrop, takeOut, backdropView } = await fresh(null)
    putPicture(READY)
    setBackdrop({ dim: 40 })
    const back = await takeOut()
    expect(backdropView().backdrop).toBeUndefined()
    expect([sheet(), root.dataset['backdrop'], localStorage.length]).toEqual(['', undefined, 0])
    expect(sent.at(-1)).toEqual({ type: 'background.save', picture: null })
    back!()
    await vi.waitFor(() => expect(backdropView().backdrop?.dim).toBe(40))
    expect(sent.at(-1)).toEqual({ type: 'background.save', picture: READY.dataUrl })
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
