// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./GroundCues', () => ({ GroundCues: () => null }))
vi.mock('./Backdrop', () => ({
  Backdrop: ({ surface }: { surface: string }) => <div data-field={surface} />,
}))
vi.mock('./GradientBackdrop', () => ({
  GradientBackdrop: ({ look }: { look: string }) => <div data-ground={look} />,
  GRADIENT_PICTURES: {},
}))

// Transformed while the file is collected, so the first case's timeout does not pay for it.
import './home'

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

async function show(stored: object) {
  localStorage.setItem('yolren.backdrop', JSON.stringify(stored))
  vi.resetModules()
  const { ChatBackdrop } = await import('./home')
  const page = document.createElement('div')
  const root = createRoot(page)
  await act(async () => root.render(<ChatBackdrop />))
  const html = page.innerHTML
  act(() => root.unmount())
  return { html, page }
}

describe('the wallpaper behind a chat', () => {
  it('is nothing until Behind chats is on', async () => {
    expect((await show({ version: 2, source: 'gradient' })).html).toBe('')
    expect((await show({ version: 2, source: 'scene' })).html).toBe('')
    // Or while there is no picture, or no background at all.
    expect((await show({ source: 'picture', behindChats: true })).html).toBe('')
    expect((await show({ source: 'off', behindChats: true })).html).toBe('')
  })

  it('is the background there is, whichever', async () => {
    const { html } = await show({ version: 2, source: 'pattern', amount: 20, behindChats: true })
    expect(html).toContain('data-field="chat"')
  })

  it('is the app’s picture standing, whatever it does on the New chat page', async () => {
    const { html } = await show({ version: 2, source: 'scene', scene: 'syntax', behindChats: true })
    expect(html).toContain('data-kind="scene"')
    expect(html).toContain('syntax-')
    expect(html).not.toContain('canvas')
  })

  it('draws the chosen framing quietly once it is on', async () => {
    const { html } = await show({
      version: 2,
      source: 'gradient',
      look: 'right',
      behindChats: true,
    })
    expect(html).toContain('yl-backdrop-chat')
    expect(html).toContain('data-ground="right"')
  })
})
