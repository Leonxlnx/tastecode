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
vi.mock('../features/sidebar/ArchiveSetting', () => ({ ArchiveSetting: () => null }))
vi.mock('./McpServers', () => ({ McpServers: () => null }))
vi.mock('./SkillList', () => ({ SkillList: () => null }))

const { Settings } = await import('../Settings')
const { searchSettings, SEARCH_ENTRIES } = await import('./SettingsSearch')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
HTMLElement.prototype.showPopover ??= () => {}
HTMLElement.prototype.hidePopover ??= () => {}

let root: Root
let page: HTMLElement
let closed = 0
beforeEach(() => {
  closed = 0
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
  act(() => root.render(<Settings section="about" onClose={() => (closed += 1)} />))
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

const field = () => page.querySelector<HTMLInputElement>('input[aria-label="Search settings"]')!
const type = (value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
const press = (key: string) =>
  act(() => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
const rows = () => [...page.querySelectorAll('.yl-set__nav button')].map((one) => one.textContent)
const shown = () => page.querySelector('.yl-set__nav [aria-current="page"]')?.textContent

describe('Settings search', () => {
  it('finds sections by name and controls by label or a related word', () => {
    const sections = [
      { id: 'general' as const, label: 'General' },
      { id: 'github' as const, label: 'GitHub' },
    ]
    expect(searchSettings('dark', sections, SEARCH_ENTRIES)).toEqual([
      { section: 'general', label: 'Appearance', where: 'General' },
    ])
    expect(searchSettings('git', sections, SEARCH_ENTRIES)[0]).toEqual({
      section: 'github',
      label: 'GitHub',
      where: '',
    })
    // Every word has to appear; a page this build doesn't show is never offered.
    expect(searchSettings('drafts pull', sections, SEARCH_ENTRIES)).toHaveLength(1)
    expect(searchSettings('extension', sections, SEARCH_ENTRIES)).toEqual([])
    expect(searchSettings('  ', sections, SEARCH_ENTRIES)).toEqual([])
  })

  it('opens the page of what is picked, and Escape clears the words before closing', () => {
    type('dark mode')
    expect(rows()).toEqual(['General › Appearance'])
    press('Enter')
    expect(field().value).toBe('')
    expect(shown()).toContain('General')

    type('zzzz')
    expect(page.textContent).toContain('Nothing in Settings matches.')
    press('Escape')
    expect(field().value).toBe('')
    expect(closed).toBe(0)
  })
})
