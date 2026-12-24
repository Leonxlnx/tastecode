// @vitest-environment happy-dom
import type { ClientMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PictureChip } from './Lightbox'

// The server's answer to `chat.image`, and whether there's a server at all.
const server = vi.hoisted(() => ({
  engine: false,
  asked: [] as ClientMessage[],
  url: 'data:image/png;base64,FULL' as string | undefined,
}))
vi.mock('../host', () => ({
  host: {
    get engine() {
      return server.engine
    },
  },
  request: async (make: (id: string) => ClientMessage) => {
    const message = make('ask-1')
    server.asked.push(message)
    return { type: 'chat.image', id: 'ask-1', ...(server.url ? { url: server.url } : {}) }
  },
}))
vi.mock('../icons', () => ({
  DuplicateIcon: () => null,
  PlusIcon: () => null,
  RunningIcon: () => null,
}))
vi.mock('../Tip', () => ({ Tip: () => null }))

let page: HTMLDivElement
let root: Root

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('IntersectionObserver', undefined)
})

beforeEach(() => {
  server.engine = false
  server.asked = []
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
  vi.useRealTimers()
})

const draw = (node: React.ReactNode) => act(async () => root.render(node))
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const key = (el: Element, name: string) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
  })

describe('PictureChip', () => {
  it('stays the plain chip when there is nothing to show', async () => {
    await draw(<PictureChip chat="c" picture={{ image: 'a.png' }} n={1} />)
    expect(page.querySelector('button')).toBeNull()
    expect(page.textContent).toBe('Image 1')
  })

  it('opens its preview large, sizes it in steps, and closes with Escape', async () => {
    const thumb = 'data:image/jpeg;base64,THUMB'
    await draw(<PictureChip chat="c" picture={{ image: 'shot.png', thumb }} n={2} />)
    const chip = page.querySelector('button')!
    expect(chip.textContent).toBe('Image 2')
    await act(async () => chip.click())
    const sheet = dialog()!
    expect(sheet.getAttribute('aria-label')).toBe('shot.png')
    expect(sheet.querySelector('img')!.getAttribute('src')).toBe(thumb)
    expect(sheet.querySelector('output')!.textContent).toBe('100%')
    await key(sheet, '+')
    await key(sheet, '+')
    expect(sheet.querySelector('output')!.textContent).toBe('150%')
    await key(sheet, '-')
    expect(sheet.querySelector('output')!.textContent).toBe('125%')
    await key(sheet, '0')
    expect(sheet.querySelector('output')!.textContent).toBe('100%')
    vi.useFakeTimers()
    await key(sheet, 'Escape')
    expect(sheet.hasAttribute('data-closing')).toBe(true)
    await act(() => vi.advanceTimersByTimeAsync(120))
    expect(dialog()).toBeNull()
  })

  it("reads a picture from before the window opened from the chat's server", async () => {
    server.engine = true
    await draw(<PictureChip chat="chat-9" picture={{ image: 'a.png', path: '/s/a.png' }} n={1} />)
    expect(server.asked).toEqual([
      { type: 'chat.image', id: 'ask-1', chat: 'chat-9', path: '/s/a.png' },
    ])
    expect(page.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,FULL')
    await act(async () => page.querySelector('button')!.click())
    expect(dialog()!.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,FULL')
  })

  it('says so when the picture cannot be read', async () => {
    server.engine = true
    server.url = undefined
    await draw(
      <PictureChip chat="chat-8" picture={{ image: 'gone.png', path: '/s/gone.png' }} n={1} />,
    )
    await act(async () => page.querySelector('button')!.click())
    expect(dialog()!.textContent).toContain('It couldn’t be opened.')
    server.url = 'data:image/png;base64,FULL'
  })

  it('reads a reused path separately for a later message', async () => {
    server.engine = true
    server.url = 'data:image/png;base64,FIRST'
    await draw(
      <div data-item="u1">
        <PictureChip chat="chat-10" picture={{ image: 'shot.png', path: '/tmp/shot.png' }} n={1} />
      </div>,
    )
    expect(page.querySelector('[data-item="u1"] img')!.getAttribute('src')).toBe(
      'data:image/png;base64,FIRST',
    )

    server.url = 'data:image/png;base64,SECOND'
    await draw(
      <>
        <div data-item="u1">
          <PictureChip
            chat="chat-10"
            picture={{ image: 'shot.png', path: '/tmp/shot.png' }}
            n={1}
          />
        </div>
        <div data-item="u2">
          <PictureChip
            chat="chat-10"
            picture={{ image: 'shot.png', path: '/tmp/shot.png' }}
            n={1}
          />
        </div>
      </>,
    )
    expect(server.asked).toHaveLength(2)
    expect(page.querySelector('[data-item="u1"] img')!.getAttribute('src')).toBe(
      'data:image/png;base64,FIRST',
    )
    expect(page.querySelector('[data-item="u2"] img')!.getAttribute('src')).toBe(
      'data:image/png;base64,SECOND',
    )

    // With a preview thumb, opening Lightbox from a second message also fetches fresh by message.
    const thumb = 'data:image/jpeg;base64,THUMB'
    server.url = 'data:image/png;base64,FULL_V1'
    await draw(
      <>
        <div key="u3" data-item="u3">
          <PictureChip
            chat="chat-10"
            picture={{ image: 'shot.png', thumb, path: '/tmp/retake.png' }}
            n={1}
          />
        </div>
        <div key="u4" data-item="u4">
          <PictureChip
            chat="chat-10"
            picture={{ image: 'shot.png', thumb, path: '/tmp/retake.png' }}
            n={1}
          />
        </div>
      </>,
    )
    await act(async () => page.querySelector<HTMLButtonElement>('[data-item="u3"] button')!.click())
    expect(dialog()!.querySelector('img')!.getAttribute('src')).toBe(
      'data:image/png;base64,FULL_V1',
    )
    vi.useFakeTimers()
    await key(dialog()!, 'Escape')
    await act(() => vi.advanceTimersByTimeAsync(120))
    vi.useRealTimers()

    server.url = 'data:image/png;base64,FULL_V2'
    await act(async () => page.querySelector<HTMLButtonElement>('[data-item="u4"] button')!.click())
    expect(dialog()!.querySelector('img')!.getAttribute('src')).toBe(
      'data:image/png;base64,FULL_V2',
    )
    server.url = 'data:image/png;base64,FULL'
  })
})
