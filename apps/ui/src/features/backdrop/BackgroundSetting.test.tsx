// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../host', () => ({ host: { available: false, send: () => {}, on: () => () => {} } }))
const prepared = vi.fn()
vi.mock('./picture', async (original) => ({
  ...(await original<typeof import('./picture')>()),
  preparePicture: prepared,
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../Settings', async () => {
  const { Sign } = await import('../../settings/parts')
  return {
    Toggle: (p: {
      label: string
      detail?: string
      info?: string
      on: boolean
      onChange: (on: boolean) => void
    }) => (
      <button role="switch" aria-checked={p.on} onClick={() => p.onChange(!p.on)}>
        <Sign>{null}</Sign>
        <span className="yl-set__label">{p.label}</span>
        <span className="yl-set__about">{p.detail || p.info}</span>
      </button>
    ),
  }
})

const { BackgroundSetting } = await import('./BackgroundSetting')
const { PictureError } = await import('./picture')
const { backdropView, kindOf, removeOwn, takeOut } = await import('./store')
const READY = {
  blob: new Blob(['x'], { type: 'image/webp' }),
  dataUrl: 'data:image/webp;base64,eA==',
  size: { width: 6000, height: 1000 },
  tone: { bright: 200, dark: 40, busy: 0.2, mean: [90, 90, 90] },
  small: '',
  preview: new Blob(['x']),
  soft: false,
}

let root: Root
let page: HTMLElement
const changed = vi.fn()
beforeEach(() => {
  prepared.mockReset().mockResolvedValue(READY)
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<BackgroundSetting onChange={changed} />))
})
afterEach(() => {
  act(() => {
    root.unmount()
    removeOwn()
    takeOut()
  })
  page.remove()
})

const photo = () => new File(['x'], 'photo.jpg', { type: 'image/jpeg' })
const labels = () => [...page.querySelectorAll('.yl-set__label')].map((one) => one.textContent)
const button = (says: string) =>
  [...page.querySelectorAll('button')].find((one) => one.textContent === says)!
/** An event with files in it, as a drop and a paste have them. */
const hand = async (type: 'dragover' | 'drop' | 'paste', files: File[], on: EventTarget = page) => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const data = { files, types: files.length ? ['Files'] : ['text/plain'], dropEffect: 'none' }
  Object.assign(event, { dataTransfer: data, clipboardData: data })
  await act(async () => void on.dispatchEvent(event))
  return event
}

it('takes a picture that is dropped anywhere on the window', async () => {
  const over = await hand('dragover', [photo()], document.body)
  expect(over.defaultPrevented).toBe(true)
  expect(page.textContent).toContain('Let go to use this picture')
  await hand('drop', [photo()], document.body)
  expect(prepared).toHaveBeenCalledTimes(1)
  expect(labels()).toEqual([
    'Picture behind the app',
    'Your own picture',
    'Where it shows',
    'Dim',
    'Blur',
  ])
  expect(changed).toHaveBeenCalledWith('start')
})

it('takes a pasted one, but not out of a field somebody writes in', async () => {
  const field = document.createElement('textarea')
  page.append(field)
  await hand('paste', [photo()], field)
  await hand('paste', [])
  expect(prepared).not.toHaveBeenCalled()
  await hand('paste', [photo()])
  expect(backdropView().backdrop).toBeDefined()
})

it('says in words why one was not taken, and keeps the one there is', async () => {
  await hand('drop', [photo()])
  const before = backdropView().backdrop
  prepared.mockRejectedValueOnce(new PictureError('That file is empty.'))
  await hand('drop', [photo()])
  expect(page.querySelector('[role="alert"]')?.textContent).toBe('That file is empty.')
  prepared.mockRejectedValueOnce(new Error('EncodingError: 0x80'))
  await hand('drop', [photo()])
  expect(page.querySelector('[role="alert"]')?.textContent).toBe(
    'That picture could not be opened.',
  )
  expect(backdropView().backdrop).toBe(before)
})

it('shows the last of two pictures, whichever is ready first', async () => {
  let first!: (ready: typeof READY) => void
  prepared.mockReturnValueOnce(new Promise((done) => (first = done)))
  await hand('drop', [photo()])
  await hand('drop', [photo()])
  const { id } = backdropView().backdrop!
  await act(async () => first(READY))
  expect(backdropView().backdrop!.id).toBe(id)
})

it('asks to drag the picture only where there is something of it to bring into view', async () => {
  await hand('drop', [photo()])
  expect(page.textContent).toContain('Drag to choose what stays in view')
  const size = {
    width: Math.max(innerWidth, screen.width),
    height: Math.max(innerHeight, screen.height),
  }
  vi.stubGlobal('innerWidth', size.width)
  vi.stubGlobal('innerHeight', size.height)
  prepared.mockResolvedValue({ ...READY, size })
  await hand('drop', [photo()])
  expect(page.textContent).toContain('All of it is in view')
  expect(page.querySelector('.f-focus input:not(:disabled)')).toBeNull()
  vi.unstubAllGlobals()
})

const toggle = () => page.querySelector<HTMLButtonElement>('[role="switch"]')!

it('has the clouds at once when it is switched on, with no file to choose', async () => {
  expect(labels()).toEqual(['Picture behind the app'])
  act(() => toggle().click())
  expect(labels().slice(0, 2)).toEqual(['Picture behind the app', 'Clouds'])
  expect(page.querySelector('.f-focus img')?.getAttribute('src')).toBe(backdropView().url)
  expect(button('Clouds').getAttribute('aria-checked')).toBe('true')
  expect(changed).toHaveBeenLastCalledWith('start')
  act(() => toggle().click())
  expect(labels()).toEqual(['Picture behind the app'])
})

it('asks for a file where there is no own picture yet, and goes to and fro once there is', async () => {
  act(() => toggle().click())
  const asked = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  act(() => button('Your own').click())
  expect(asked).toHaveBeenCalledTimes(1)
  // Until one is chosen the clouds stay.
  expect(kindOf(backdropView().backdrop!)).toBe('clouds')
  await hand('drop', [photo()])
  act(() => button('Clouds').click())
  expect(labels()[1]).toBe('Clouds')
  act(() => button('Your own').click())
  expect([labels()[1], asked.mock.calls.length]).toEqual(['Your own picture', 1])
  asked.mockRestore()
})

it('shows the clouds that were chosen while a picture was still being opened', async () => {
  let late!: (ready: typeof READY) => void
  act(() => toggle().click())
  prepared.mockReturnValueOnce(new Promise((done) => (late = done)))
  await hand('drop', [photo()])
  expect(page.textContent).toContain('Opening it…')
  act(() => toggle().click())
  await act(async () => late(READY))
  expect(backdropView().backdrop).toBeUndefined()
})

it('is set by keys as well: where it shows, how strong, what stays in view, and gone', async () => {
  await hand('drop', [photo()])
  const slide = (label: string, value: number) => {
    const input = page.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        String(value),
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  slide('Dim', 35)
  slide('Left to right', 100)
  act(() => button('Everywhere').click())
  const { dim, focus, where } = backdropView().backdrop!
  expect([dim, where]).toEqual([35, 'app'])
  expect(focus.x).toBeGreaterThan(0.8)
  act(() => button('Remove').click())
  expect(kindOf(backdropView().backdrop!)).toBe('clouds')
  expect(backdropView()).toMatchObject({ hasOwn: false, backdrop: { where: 'app' } })
})
