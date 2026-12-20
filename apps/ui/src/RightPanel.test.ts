// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { loadPages, savePages, withPanel } from './PageTabs'
import { panelTools } from './RightPanel'

describe('the right panel tools', () => {
  afterEach(() => localStorage.clear())

  it('are listed by how often a person reaches for them', () => {
    const ids = panelTools().map((tool) => tool.id)
    // The Simulator is a Mac (or server devices) tool; elsewhere it is not offered at all.
    expect(ids.filter((id) => id !== 'simulator')).toEqual([
      'changes',
      'terminal',
      'browser',
      'files',
      'chat',
      'tasks',
      'runs',
      'helpers',
      'info',
    ])
    if (ids.includes('simulator')) expect(ids.at(-1)).toBe('simulator')
  })

  it('keep their keys', () => {
    const keys = Object.fromEntries(panelTools().map((tool) => [tool.id, tool.chord]))
    expect(keys.info).toEqual({ mod: 'primary', key: 'i', shift: false })
    expect(keys.changes).toEqual({ mod: 'primary', key: 'd', shift: true })
    expect(keys.browser).toEqual({ mod: 'primary', key: 'b', shift: true })
    expect(keys.files).toEqual({ mod: 'primary', key: 'f', shift: true })
    expect(keys.terminal).toEqual({ mod: 'primary', key: 'j', shift: false })
    expect(keys.chat).toEqual({ mod: 'primary', code: 'BracketLeft' })
    expect(keys.tasks).toEqual({ mod: 'primary', key: 't', shift: true })
    expect(keys.helpers).toEqual({ mod: 'primary', key: 'h', shift: true })
    expect(keys.runs).toEqual({ mod: 'primary', key: 'u', shift: true })
  })

  it("leave a person's own tab order as they put it", () => {
    const tabs = ['info', 'helpers', 'files:2', 'files', 'changes'] as const
    const pages = loadPages()
    savePages(withPanel(pages, pages.on, { open: true, tabs: [...tabs], pane: 'files' }))
    const back = loadPages()
    expect(back.tabs[0]!.panel?.tabs).toEqual(tabs)
    expect(back.tabs[0]!.panel?.pane).toBe('files')
  })
})
