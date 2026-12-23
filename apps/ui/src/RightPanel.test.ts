// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { loadPages, savePages, withPanel } from './PageTabs'
import { agentTab, linkTab, panelTools, type TabId } from './RightPanel'
import type { BrowserHolds } from './panel/AgentBrowser'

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

describe('the Browser a page opens in', () => {
  const holding = (has: Partial<Record<TabId, BrowserHolds>>) => (tab: TabId) =>
    has[tab] ?? 'nothing'

  it('is one of the agent’s own, never the one with the user’s page', () => {
    const tabs: TabId[] = ['files', 'browser']
    expect(agentTab(tabs, 'browser', true, holding({ browser: 'user' }))).toBe('browser:2')
    expect(agentTab([...tabs, 'browser:2'], 'browser', true, holding({ browser: 'user' }))).toBe(
      'browser:2',
    )
    expect(agentTab(tabs, 'files', true, holding({}))).toBe('browser')
    expect(agentTab([], null, true, holding({}))).toBe('browser')
  })

  it('stays the agent’s for the rest of its commands, which open nothing by themselves', () => {
    const tabs: TabId[] = ['browser', 'browser:2', 'browser:3']
    const has = holding({ browser: 'user', 'browser:2': 'agent' })
    expect(agentTab(tabs, 'browser', true, has)).toBe('browser:2')
    expect(agentTab(tabs, 'browser', false, has)).toBe('browser:2')
    expect(agentTab(tabs, 'browser', false, holding({ browser: 'user' }))).toBeNull()
  })

  it('is, for a chat’s link, the first one that isn’t the agent’s', () => {
    const tabs: TabId[] = ['browser', 'browser:2']
    expect(linkTab(tabs, holding({ browser: 'user' }))).toBe('browser')
    expect(linkTab(tabs, holding({ browser: 'agent' }))).toBe('browser:2')
    expect(linkTab(['browser'], holding({ browser: 'agent' }))).toBe('browser:2')
    expect(linkTab([], holding({}))).toBe('browser')
  })
})
