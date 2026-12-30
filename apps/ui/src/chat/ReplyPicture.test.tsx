// @vitest-environment happy-dom
import type { ClientMessage } from '@yolren/contracts'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { localPath, picturesOf, PictureChat, ReplyPictures } from './ReplyPicture'

const server = vi.hoisted(() => ({
  engine: true,
  asked: [] as ClientMessage[],
  /** Reads the server refuses before it hands the picture out. */
  refusals: 0,
  /** Data URL returned by the next chat.image response. */
  url: 'data:image/png;base64,SHOT',
}))
vi.mock('../host', () => ({
  host: {
    get engine() {
      return server.engine
    },
  },
  request: async (make: (id: string) => ClientMessage) => {
    server.asked.push(make('ask-1'))
    if (server.refusals > 0) {
      server.refusals -= 1
      return { type: 'chat.image', id: 'ask-1' }
    }
    return { type: 'chat.image', id: 'ask-1', url: server.url }
  },
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))

describe('pictures in a reply', () => {
  it('reads a path on this computer from an image source, never a web address', () => {
    expect(localPath('C:\\shots\\a.png')).toBe('C:\\shots\\a.png')
    expect(localPath('/tmp/a%20b.png')).toBe('/tmp/a b.png')
    expect(localPath('file:///C:/shots/a.png')).toBe('C:/shots/a.png')
    expect(localPath('https://example.com/a.png')).toBeUndefined()
    expect(localPath('//example.com/a.png')).toBeUndefined()
    expect(localPath('a.png')).toBeUndefined()
    // Parts of a path that go up again stay as written; only where they lead is looked at.
    expect(localPath('/work/app/../net/a.png')).toBe('/work/app/../net/a.png')
  })

  it.each([
    '/\\host.example/share/a.png',
    '/%5Chost.example/share/a.png',
    '%5C%5Chost.example%5Cshare%5Ca.png',
    '\\\\host.example\\share\\a.png',
    '\\/host.example/share/a.png',
    '//host.example/share/a.png',
    '%2F%2Fhost.example/share/a.png',
    'file://host.example/share/a.png',
    'file:////host.example/share/a.png',
    'file:///%5Chost.example/share/a.png',
    '/net/host.example/share/a.png',
    '/usr/../net/host.example/a.png',
    '/./net/host.example/a.png',
    '/usr/share/..%2F../net//host.example/a.png',
    'file:///usr/%2E%2E/net/host.example/a.png',
  ])('never asks for a picture on another computer: %s', (source) => {
    expect(localPath(source)).toBeUndefined()
    expect(picturesOf(`![chart](${source})`)).toBeNull()
    expect(picturesOf(`![chart](<${source}>)`)).toBeNull()
  })

  it('keeps spaces and parentheses inside angle brackets, separate from the title', () => {
    expect(
      picturesOf(
        '![Desk](</shots/First Boot (draft)/1 the desk.jpg>)\n' +
          '![Hall](<C:\\Early pictures (2)\\big hall.jpg> "Preview")',
      ),
    ).toEqual([
      { alt: 'Desk', path: '/shots/First Boot (draft)/1 the desk.jpg' },
      { alt: 'Hall', path: 'C:\\Early pictures (2)\\big hall.jpg' },
    ])
    expect(picturesOf('![Desk](</shots/desk.jpg)')).toBeNull()
    expect(picturesOf('![Desk](</shots/desk.jpg>) and more')).toBeNull()
  })

  it('takes a paragraph as pictures only when it is nothing else', () => {
    expect(picturesOf('![The header](C:\\shots\\header.png)')).toEqual([
      { alt: 'The header', path: 'C:\\shots\\header.png' },
    ])
    expect(picturesOf('![a](/s/a.png)\n![](/s/b.png)')).toHaveLength(2)
    expect(picturesOf('Look: ![a](/s/a.png)')).toBeNull()
    expect(picturesOf('![a](https://example.com/a.png)')).toBeNull()
    expect(picturesOf('Just words')).toBeNull()
  })
})

describe('ReplyPictures', () => {
  let page: HTMLDivElement
  let root: Root
  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('IntersectionObserver', undefined)
  })
  beforeEach(() => {
    server.asked = []
    server.refusals = 0
    server.url = 'data:image/png;base64,SHOT'
    page = document.createElement('div')
    document.body.append(page)
    root = createRoot(page)
  })
  afterEach(() => {
    act(() => root.unmount())
    page.remove()
  })

  it("draws a screenshot the reply names, read from the chat's server", async () => {
    await act(async () =>
      root.render(
        <PictureChat value="chat-3">
          <ReplyPictures text="![The header](C:\shots\header.png)">
            <p>words</p>
          </ReplyPictures>
        </PictureChat>,
      ),
    )
    expect(server.asked).toEqual([
      { type: 'chat.image', id: 'ask-1', chat: 'chat-3', path: 'C:\\shots\\header.png' },
    ])
    expect(page.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,SHOT')
    await act(async () => page.querySelector('button')!.click())
    expect(document.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('The header')
  })

  it('draws a picture it read before at once when drawn again', async () => {
    const draw = () =>
      root.render(
        <PictureChat value="chat-4">
          <ReplyPictures text="![Again](C:\shots\again.png)">
            <p>words</p>
          </ReplyPictures>
        </PictureChat>,
      )
    await act(async () => draw())
    expect(page.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,SHOT')
    act(() => root.unmount())
    root = createRoot(page)
    server.asked = []
    // The first frame already has the picture, not its name.
    act(() => draw())
    expect(page.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,SHOT')
  })

  it('keeps its name until the picture can be drawn, then has its place, and at once when drawn again', async () => {
    let ready = () => {}
    const drawn = window.Image
    vi.stubGlobal(
      'Image',
      class {
        src = ''
        naturalWidth = 1600
        naturalHeight = 1000
        decode = () => new Promise<void>((resolve) => (ready = resolve))
      },
    )
    try {
      const draw = () =>
        root.render(
          <PictureChat value="chat-decode">
            <ReplyPictures text="![Slow](C:\shots\slow.png)">
              <p>words</p>
            </ReplyPictures>
          </PictureChat>,
        )
      await act(async () => draw())
      // Read, not decoded: drawn now, it would have no height and then all of it.
      expect(page.querySelector('img')).toBeNull()
      expect(page.querySelector('.yl-glide')).not.toBeNull()
      await act(async () => ready())
      const shot = page.querySelector('img')!
      expect(shot.style.width).toBe('512px')
      expect(shot.style.aspectRatio.replaceAll(' ', '')).toBe('1600/1000')
      expect(shot.parentElement!.hasAttribute('data-came')).toBe(true)
      act(() => root.unmount())
      root = createRoot(page)
      act(() => draw())
      expect(page.querySelector('img')!.style.width).toBe('512px')
      expect(page.querySelector('button')!.hasAttribute('data-came')).toBe(false)
    } finally {
      vi.stubGlobal('Image', drawn)
    }
  })

  it('asks again while the server still refuses, as it does for a reply that is streaming', async () => {
    vi.useFakeTimers()
    server.refusals = 2
    await act(async () =>
      root.render(
        <PictureChat value="chat-5">
          <ReplyPictures text="![Live](C:\shots\live.png)">
            <p>words</p>
          </ReplyPictures>
        </PictureChat>,
      ),
    )
    // Refused: it waits rather than showing the picture as failed.
    expect(page.querySelector('button')!.getAttribute('data-state')).toBe('wait')
    await act(async () => vi.advanceTimersByTimeAsync(1000))
    expect(page.querySelector('img')).toBeNull()
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(server.asked).toHaveLength(3)
    expect(page.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,SHOT')
    vi.useRealTimers()
  })

  it('says that a picture which is gone couldn’t be opened, and where it was', async () => {
    vi.useFakeTimers()
    server.refusals = 6
    await act(async () =>
      root.render(
        <PictureChat value="chat-gone">
          <ReplyPictures text="![The start page](C:\shots\gone.png)">
            <p>words</p>
          </ReplyPictures>
        </PictureChat>,
      ),
    )
    expect(page.textContent).toBe('The start page')
    await act(async () => vi.advanceTimersByTimeAsync(31_000))
    const shot = page.querySelector('button')!
    expect(shot.getAttribute('data-state')).toBe('failed')
    expect(shot.textContent).toBe('The start pageCouldn’t be opened')
    expect(shot.getAttribute('aria-label')).toBe('The start page: couldn’t be opened')
    expect(shot.title).toBe('C:\\shots\\gone.png')
    server.refusals = 0
    vi.useRealTimers()
  })

  it('stays words outside a chat, or with no server', async () => {
    await act(async () =>
      root.render(
        <ReplyPictures text="![a](/s/a.png)">
          <p>words</p>
        </ReplyPictures>,
      ),
    )
    expect(page.innerHTML).toBe('<p>words</p>')
    server.engine = false
    await act(async () =>
      root.render(
        <PictureChat value="chat-3">
          <ReplyPictures text="![a](/s/a.png)">
            <p>words</p>
          </ReplyPictures>
        </PictureChat>,
      ),
    )
    expect(page.innerHTML).toBe('<p>words</p>')
    expect(server.asked).toEqual([])
    server.engine = true
  })

  it('re-reads a retaken screenshot at the same path for a later reply and keeps each reply’s version', async () => {
    server.url = 'data:image/png;base64,SHOT_V1'
    await act(async () =>
      root.render(
        <PictureChat value="chat-retake">
          <div data-item="m1">
            <ReplyPictures text="![Shot](/tmp/shot.png)">
              <p>words</p>
            </ReplyPictures>
          </div>
        </PictureChat>,
      ),
    )
    expect(server.asked).toHaveLength(1)
    expect(page.querySelector('[data-item="m1"] img')!.getAttribute('src')).toBe(
      'data:image/png;base64,SHOT_V1',
    )

    // The agent overwrites /tmp/shot.png and shows it in a second reply.
    server.url = 'data:image/png;base64,SHOT_V2'
    await act(async () =>
      root.render(
        <PictureChat value="chat-retake">
          <div data-item="m1">
            <ReplyPictures text="![Shot](/tmp/shot.png)">
              <p>words</p>
            </ReplyPictures>
          </div>
          <div data-item="m2">
            <ReplyPictures text="![Shot](/tmp/shot.png)">
              <p>words</p>
            </ReplyPictures>
          </div>
        </PictureChat>,
      ),
    )
    expect(server.asked).toHaveLength(2)
    expect(page.querySelector('[data-item="m1"] img')!.getAttribute('src')).toBe(
      'data:image/png;base64,SHOT_V1',
    )
    expect(page.querySelector('[data-item="m2"] img')!.getAttribute('src')).toBe(
      'data:image/png;base64,SHOT_V2',
    )

    // Opening the second reply's picture large shows the new screenshot too, and Download saves it.
    await act(async () => page.querySelector<HTMLButtonElement>('[data-item="m2"] button')!.click())
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,SHOT_V2')
    let savedHref: string | null = null
    let savedName: string | null = null
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      savedHref = this.getAttribute('href')
      savedName = this.getAttribute('download')
    })
    const download = dialog.querySelector<HTMLButtonElement>('[aria-label="Download"]')!
    await act(async () => download.click())
    clickSpy.mockRestore()
    expect(savedHref).toBe('data:image/png;base64,SHOT_V2')
    expect(savedName).toBe('shot.png')

    // Unmounting and remounting (as chat windowing does) restores each reply's cached version
    // immediately without re-asking the server.
    act(() => root.unmount())
    root = createRoot(page)
    server.asked = []
    act(() =>
      root.render(
        <PictureChat value="chat-retake">
          <div data-item="m1">
            <ReplyPictures text="![Shot](/tmp/shot.png)">
              <p>words</p>
            </ReplyPictures>
          </div>
          <div data-item="m2">
            <ReplyPictures text="![Shot](/tmp/shot.png)">
              <p>words</p>
            </ReplyPictures>
          </div>
        </PictureChat>,
      ),
    )
    expect(server.asked).toEqual([])
    expect(page.querySelector('[data-item="m1"] img')!.getAttribute('src')).toBe(
      'data:image/png;base64,SHOT_V1',
    )
    expect(page.querySelector('[data-item="m2"] img')!.getAttribute('src')).toBe(
      'data:image/png;base64,SHOT_V2',
    )
  })
})
