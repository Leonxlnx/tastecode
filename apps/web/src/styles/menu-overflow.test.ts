import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const appCss = readFileSync(new URL('./app.css', import.meta.url), 'utf8')
const shelfMenuCss = readFileSync(new URL('./shelf-menu.css', import.meta.url), 'utf8')
const composerSource = readFileSync(new URL('../ui/Composer.tsx', import.meta.url), 'utf8')

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`^${escaped} \\{(?<body>[\\s\\S]*?)\\n\\}`, 'm'))?.groups?.body ?? ''
}

/*
 * The new-chat project picker was 240px wide and its rows were as wide as the
 * longest path, so paths ran past the panel's edge and it grew a sideways
 * scrollbar.
 */
describe('menu overflow', () => {
  it('lets every menu row shrink to the panel instead of scrolling sideways', () => {
    const menu = rule(appCss, '.menu')

    expect(menu).toContain('grid-template-columns: minmax(0, 1fr);')
    expect(menu).toContain('overflow-x: hidden;')
    expect(menu).toContain('overflow-y: auto;')
  })

  it('gives the shelf menus one width and ends a long name in an ellipsis', () => {
    const shelf = rule(shelfMenuCss, '.menu.menu--shelf')
    const label = rule(shelfMenuCss, '.menu--shelf .menu__label > span')

    expect(shelf).toContain('min-width: 0;')
    expect(shelf).toContain('width: min(248px, calc(100vw - 16px));')
    expect(label).toContain('min-width: 0;')
    expect(label).toContain('text-overflow: ellipsis;')
    expect(label).toContain('white-space: nowrap;')
  })

  it('opens the context-row menus clear of the prompt card border', () => {
    expect(composerSource).toContain('const CONTEXT_MENU_GAP = 2')
    expect(composerSource.match(/gap=\{CONTEXT_MENU_GAP\}/g)).toHaveLength(3)
  })
})
