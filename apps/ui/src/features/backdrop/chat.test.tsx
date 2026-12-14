// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// No field here: the canvas and its worker are DitherField's (DitherField.test.tsx).
vi.mock('./Backdrop', () => ({
  Backdrop: ({ working }: { working: boolean }) => <i data-field data-working={String(working)} />,
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  localStorage.clear()
  vi.resetModules()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function show(stored: object | null, working = false) {
  if (stored) localStorage.setItem('yolren.backdrop', JSON.stringify(stored))
  const { ChatBackdrop } = await import('./chat')
  await act(async () => root.render(<ChatBackdrop working={working} />))
  await act(async () => {})
}

describe('the band behind a chat', () => {
  it('draws nothing by default', async () => {
    await show(null)
    expect(host.querySelector('.f-chat-band')).toBeNull()
  })

  it('draws nothing while the background is off, whatever its amount', async () => {
    await show({ source: 'off', chatAmount: 40 })
    expect(host.querySelector('.f-chat-band')).toBeNull()
  })

  it('draws the band once it has an amount, lit while the agent works', async () => {
    await show({ source: 'pattern', chatAmount: 30 }, true)
    expect(host.querySelector('.f-chat-band')?.getAttribute('aria-hidden')).toBe('true')
    expect(host.querySelector('[data-field]')?.getAttribute('data-working')).toBe('true')
  })
})

describe('its amount in the config', () => {
  it('is 0 by default, kept within 0-100, and not part of a preset', async () => {
    const config = await import('./config')
    expect(config.DEFAULT_BACKDROP.chatAmount).toBe(0)
    expect(config.normalizeBackdrop({ chatAmount: 140 }).chatAmount).toBe(100)
    const quiet = config.BACKDROP_PRESETS[0]!.config
    expect(config.presetOf({ ...quiet, chatAmount: 30 })?.id).toBe('quiet')
  })
})
