// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { kindOf, PAGE_KINDS, shownOf } from './pageKinds'
import { loadPages, savePages } from './PageTabs'

beforeEach(() => localStorage.clear())

describe('the kinds of top tab', () => {
  it('know every page a tab can hold, and nothing else', () => {
    expect(kindOf('new-chat')?.id).toBe('new-chat')
    expect(kindOf('chat:abc-1')?.id).toBe('chat')
    expect(kindOf('settings')?.id).toBe('settings')
    expect(kindOf('pull-requests')?.id).toBe('pull-requests')
    expect(kindOf('chat:')).toBeUndefined()
    expect(kindOf(`chat:${'x'.repeat(65)}`)).toBeUndefined()
    expect(kindOf('nowhere')).toBeUndefined()
  })

  it('own each page once', () => {
    for (const page of ['new-chat', 'chat:a', 'settings', 'pull-requests'])
      expect(PAGE_KINDS.filter((kind) => kind.owns(page))).toHaveLength(1)
  })

  it('say which pages stay mounted once visited: all but Settings', () => {
    expect(PAGE_KINDS.filter((kind) => !kind.stays).map((kind) => kind.id)).toEqual(['settings'])
  })

  it('name their tabs, a chat by its title', () => {
    expect(shownOf('new-chat', undefined, []).label).toBe('New chat')
    expect(shownOf('settings', undefined, []).label).toBe('Settings')
    expect(shownOf('pull-requests', undefined, []).label).toBe('Pull requests')
    expect(shownOf('chat:a', undefined, []).label).toBe('Chat')
    expect(shownOf('nowhere', undefined, []).label).toBe('New chat')
  })

  it('drop a saved state that no kind reads back', () => {
    localStorage.setItem(
      'yolren.tabs',
      JSON.stringify({ tabs: [{ page: 'chat:a', state: { url: 'https://example.com' } }], on: 0 }),
    )
    const pages = loadPages()
    expect(pages.tabs[0]!.state).toBeUndefined()
    savePages(pages)
    expect(localStorage.getItem('yolren.tabs')).toBe('{"tabs":[{"page":"chat:a"}],"on":0}')
  })
})
