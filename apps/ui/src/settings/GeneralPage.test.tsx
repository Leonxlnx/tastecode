// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../host', () => ({
  host: { available: true, engine: true, demo: false, send: () => {}, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../system', () => ({ WINDOWS: true }))
vi.mock('../features/sidebar/ArchiveSetting', () => ({ ArchiveSetting: () => null }))
vi.mock('../chat/store', async (original) => ({
  ...(await original<object>()),
  testNotification: () => Promise.resolve(true),
}))

const { Settings } = await import('../Settings')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

let root: Root
let page: HTMLElement
beforeEach(() => {
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<Settings section="general" onClose={() => {}} />))
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

describe('Settings › General: Try a notification', () => {
  it('says where Windows shows the notification', async () => {
    await act(async () =>
      [...page.querySelectorAll('button')]
        .find((one) => one.textContent?.trim() === 'Send')!
        .click(),
    )
    expect(page.querySelector('[role="status"]')?.textContent).toBe(
      'Sent, at the bottom right of your screen.',
    )
  })
})
