// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ChatSummary } from '@yolren/contracts'
import { afterEach, expect, it, vi } from 'vitest'
import * as store from '../chat/store'
import { keepDraft } from '../features/drafts/kept'
import { NewDesign } from './NewDesign'

vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel() {}, finish() {} })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
})

const chat = (id: string): ChatSummary => ({
  id,
  title: id,
  cwd: '',
  agent: 'codex',
  created: 1,
  updated: 1,
  state: 'idle',
  unread: false,
})

/** The box of the page in front: the one that leaves is still drawn while it fades. */
const box = () =>
  within(document.querySelector<HTMLElement>('.yl-page[data-on]')!).getByRole('textbox', {
    name: 'Message',
  })

it('leaves the focus with the first start’s sheet while that is up', async () => {
  vi.spyOn(store, 'useChats').mockReturnValue([chat('First')])
  vi.spyOn(store, 'useSummary').mockReturnValue(chat('First'))
  const sheet = document.createElement('dialog')
  sheet.className = 'f-onboard'
  sheet.setAttribute('open', '')
  document.body.append(sheet)
  try {
    render(<NewDesign />)
    fireEvent.click(screen.getByText('First'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(document.activeElement).not.toBe(box())
  } finally {
    sheet.remove()
  }
})

it('focuses an opened chat after restoring its draft and when returning to its tab', async () => {
  const chats = [chat('First'), chat('Second')]
  vi.spyOn(store, 'useChats').mockReturnValue(chats)
  vi.spyOn(store, 'useSummary').mockImplementation((id) => chats.find((c) => c.id === id) ?? null)
  keepDraft('First', 'Unfinished')
  render(<NewDesign />)
  fireEvent.click(screen.getByText('First'))
  const first = box()
  expect(document.activeElement).toBe(first)
  expect(first.textContent).toBe('Unfinished')
  expect(window.getSelection()?.getRangeAt(0).startOffset).toBe(first.childNodes.length)
  // The wheel's click opens it in a tab of its own, as in a browser.
  fireEvent(screen.getByText('Second'), new MouseEvent('auxclick', { bubbles: true, button: 1 }))
  expect(document.activeElement).not.toBe(first)
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Message')

  // With reduced motion the tab can still be hidden for the first focus attempt.
  vi.spyOn(first, 'focus').mockImplementationOnce(() => {})
  fireEvent.click(screen.getByRole('tab', { selected: false }))
  await waitFor(() => expect(document.activeElement).toBe(first))
})
