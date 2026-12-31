// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { loadPages, savePages, withPanel } from './PageTabs'
import {
  agentTab,
  linkTab,
  loadPanel,
  savedTabs,
  PANEL_WIDTH,
  panelTools,
  paneWidth,
  useChosen,
  type TabId,
} from './RightPanel'
import type { BrowserHolds } from './panel/AgentBrowser'

describe('what is up beside a tab', () => {
  it('was chosen when it was brought up there, not when it came with the tab', () => {
    const { result, rerender } = renderHook(
      ({ owner, up }: { owner: string; up: TabId | null }) => useChosen(owner, up),
      { initialProps: { owner: 'a', up: 'terminal' as TabId | null } },
    )
    const is = (owner: string, up: TabId | null) => {
      rerender({ owner, up })
      return result.current
    }
    // As the app starts.
    expect(result.current).toBe(false)
    // Another tool, and the panel shut and opened again.
    expect(is('a', 'files')).toBe(true)
    expect(is('a', null)).toBe(false)
    expect(is('a', 'terminal')).toBe(true)
    expect(is('a', 'terminal')).toBe(true)
    // Another tab, and back to this one.
    expect(is('b', null)).toBe(false)
    expect(is('a', 'terminal')).toBe(false)
    expect(is('b', 'terminal')).toBe(false)
  })

  it('resets when another chat is picked in the same tab (sidebar switch)', () => {
    const { result, rerender } = renderHook(
      ({ owner, up, chat }: { owner: string; up: TabId | null; chat: string | null }) =>
        useChosen(owner, up, chat),
      { initialProps: { owner: 'a', up: null as TabId | null, chat: 'c1' as string | null } },
    )
    const is = (owner: string, up: TabId | null, chat: string | null) => {
      rerender({ owner, up, chat })
      return result.current
    }
    // Opening Terminal on chat c1 was explicitly chosen.
    expect(is('a', 'terminal', 'c1')).toBe(true)
    // Clicking chat c2 in the sidebar keeps the same tab and pane, so Terminal must not steal focus.
    expect(is('a', 'terminal', 'c2')).toBe(false)
    // Back to chat c1 in the same tab: still not explicitly chosen.
    expect(is('a', 'terminal', 'c1')).toBe(false)
    // Switching away and explicitly picking Terminal again on chat c1: chosen.
    expect(is('a', 'files', 'c1')).toBe(true)
    expect(is('a', 'terminal', 'c1')).toBe(true)
  })
})

describe('how wide the panel is', () => {
  afterEach(() => localStorage.clear())

  it('is more with a page in it than with anything else, unless both were set', () => {
    const start = { width: PANEL_WIDTH.start }
    expect(paneWidth(start, 'files')).toBe(440)
    expect(paneWidth(start, null)).toBe(440)
    expect(paneWidth(start, 'browser')).toBe(640)
    expect(paneWidth(start, 'browser:2' as TabId)).toBe(640)
    // Never narrower for a page than the panel already is.
    expect(paneWidth({ width: 800 }, 'browser')).toBe(800)
    expect(paneWidth({ width: 800, browser: 500 }, 'browser')).toBe(500)
  })

  it('keeps a page’s own width over a restart, within what the panel can be', () => {
    const kept = { open: false, tabs: [], pane: null, wide: false }
    localStorage.setItem('yolren.panel', JSON.stringify({ ...kept, width: 500, browser: 5000 }))
    expect(loadPanel()).toMatchObject({ width: 500, browser: PANEL_WIDTH.max })
    localStorage.setItem('yolren.panel', JSON.stringify({ ...kept, width: 500, browser: 'x' }))
    expect(loadPanel()).not.toHaveProperty('browser')
  })
})

describe('the right panel tools', () => {
  afterEach(() => localStorage.clear())

  it('are listed by how often a person reaches for them', () => {
    expect(panelTools().find((tool) => tool.id === 'tasks')?.label).toBe('Agents and tasks')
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
    expect(keys.runs).toEqual({ mod: 'primary', key: 'u', shift: true })
  })

  it('have what was in the tab Subagents in Tasks, also where that was up', () => {
    const saved = { open: true, tabs: ['files', 'helpers', 'tasks'], pane: 'helpers' }
    expect(savedTabs(saved)).toEqual({ tabs: ['files', 'tasks'], pane: 'tasks' })
    localStorage.setItem('yolren.panel', JSON.stringify(saved))
    expect(loadPanel()).toMatchObject({ tabs: ['files', 'tasks'], pane: 'tasks' })
    expect(savedTabs({ tabs: ['files'], pane: 'gone' })).toEqual({ tabs: ['files'], pane: 'files' })
    expect(savedTabs({})).toEqual({ tabs: [], pane: null })
  })

  it("leave a person's own tab order as they put it", () => {
    const tabs = ['info', 'tasks', 'files:2', 'files', 'changes'] as const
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
