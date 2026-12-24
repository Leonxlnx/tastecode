// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PictureChip } from './chat/Lightbox'
import { PictureChat, ReplyPictures } from './chat/ReplyPicture'
import { copyImage } from './clipboard'
import { ImagePeek } from './ImagePeek'

vi.mock('./clipboard', () => ({ copyImage: vi.fn(async () => {}) }))
vi.mock('./running', () => ({ drawRunning: () => () => {} }))
vi.mock('./menu', () => ({ light: () => {} }))
vi.mock('./host', () => ({
  host: { engine: true },
  request: async () => ({ type: 'chat.image', url: 'data:image/png;base64,FULL' }),
}))

const full = 'data:image/png;base64,FULL'
const thumb = 'data:image/jpeg;base64,SMALL'
const picture = { image: 'photo.png', path: '/tmp/photo.png', thumb }

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.mocked(copyImage).mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function rightClick(element: Element) {
  expect(fireEvent.mouseDown(element, { button: 2 })).toBe(false)
  expect(fireEvent.contextMenu(element, { button: 2, clientX: 100, clientY: 75 })).toBe(false)
  return screen.getByRole('option', { name: 'Copy image' })
}

describe('Copy image', () => {
  it('copies the full attachment from a chip without opening it', async () => {
    render(
      <div className="nd">
        <PictureChip chat="chip" picture={picture} n={1} />
      </div>,
    )
    const chip = screen.getByRole('button')
    expect(fireEvent.mouseDown(chip, { button: 0, ctrlKey: true })).toBe(false)
    expect(fireEvent.mouseDown(chip, { button: 0 })).toBe(true)
    const choice = rightClick(chip.querySelector('img')!)
    await act(async () => {
      fireEvent.click(choice)
    })
    expect(copyImage).toHaveBeenCalledExactlyOnceWith(full)
    expect(document.querySelector('.f-code-lb')).toBeNull()
  })

  it('keeps the lightbox open and restores zoom keys when the menu closes', async () => {
    render(
      <div className="nd">
        <PictureChip chat={undefined} picture={picture} n={1} />
      </div>,
    )
    fireEvent.click(screen.getByRole('button'))
    const viewer = screen.getByRole('dialog', { name: picture.image })
    const img = viewer.querySelector('img')!
    expect(img.getAttribute('draggable')).toBe('false')
    rightClick(img)
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Image actions' }), { key: 'Escape' })
    expect(viewer.hasAttribute('data-closing')).toBe(false)
    expect(document.activeElement).toBe(viewer)
    fireEvent.keyDown(viewer, { key: '+' })
    expect(viewer.querySelector('output')?.textContent).toBe('125%')
    fireEvent.click(rightClick(img))
    expect(copyImage).toHaveBeenCalledExactlyOnceWith(thumb)
    expect(viewer.hasAttribute('data-closing')).toBe(false)
  })

  it('keeps the menu on the clicked reply image and reports a refused copy', async () => {
    vi.mocked(copyImage).mockRejectedValueOnce(new Error('refused'))
    render(
      <div className="nd">
        <PictureChat value="test-reply">
          <ReplyPictures text="![Desk](</tmp/1 the desk.jpg>)">text</ReplyPictures>
        </PictureChat>
      </div>,
    )
    const img = await screen.findByRole('img', { name: 'Desk' })
    expect(img.getAttribute('draggable')).toBe('false')
    fireEvent.click(rightClick(img))
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Couldn’t copy image')
    expect(document.querySelector('.f-code-lb')).toBeNull()
  })

  it('handles the composer preview and leaves text context menus alone', async () => {
    render(
      <div className="nd">
        <ImagePeek />
        <span data-peek={thumb}>Attachment</span>
        <p>Text</p>
      </div>,
    )
    expect(fireEvent.contextMenu(screen.getByText('Text'))).toBe(true)
    fireEvent.click(screen.getByText('Attachment'))
    const viewer = screen.getByRole('dialog', { name: 'Image' })
    rightClick(viewer.querySelector('img')!)
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Image actions' }), { key: 'Escape' })
    expect(viewer.hasAttribute('data-closing')).toBe(false)
    fireEvent.click(rightClick(viewer.querySelector('img')!))
    expect(copyImage).toHaveBeenCalledExactlyOnceWith(thumb)
    expect(viewer.hasAttribute('data-closing')).toBe(false)
  })
})
