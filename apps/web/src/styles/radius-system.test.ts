import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const sourceDirectory = fileURLToPath(new URL('../', import.meta.url))
const appCss = readFileSync(new URL('./app.css', import.meta.url), 'utf8')
const settingsCss = readFileSync(new URL('./settings.css', import.meta.url), 'utf8')
const commandPaletteCss = readFileSync(new URL('./command-palette.css', import.meta.url), 'utf8')
const sessionSearchCss = readFileSync(new URL('./session-search.css', import.meta.url), 'utf8')
const rollbackCss = readFileSync(new URL('./rollback.css', import.meta.url), 'utf8')
const sheetCss = readFileSync(new URL('./sheet.css', import.meta.url), 'utf8')
const inboxCss = readFileSync(new URL('./inbox-sidebar.css', import.meta.url), 'utf8')
const resourcePickerCss = readFileSync(
  new URL('./composer-resource-picker.css', import.meta.url),
  'utf8',
)
const modelSelectorCss = readFileSync(new URL('./model-selector.css', import.meta.url), 'utf8')
const modelSelectorMenuCss = readFileSync(
  new URL('./model-selector-menu.css', import.meta.url),
  'utf8',
)
const designBeamCss = readFileSync(new URL('./design-beam.css', import.meta.url), 'utf8')
const tokensCss = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8')
const shelfMenuCss = readFileSync(new URL('./shelf-menu.css', import.meta.url), 'utf8')
const accountCardCss = readFileSync(new URL('./account-card.css', import.meta.url), 'utf8')
const designInputCss = readFileSync(
  new URL('../design-agent/user-input.css', import.meta.url),
  'utf8',
)
const pullRequestsCss = readFileSync(
  new URL('../ui/pull-requests/pull-requests.css', import.meta.url),
  'utf8',
)
const workspaceCss = readFileSync(new URL('../ui/workspace-panel.css', import.meta.url), 'utf8')
const threadCss = readFileSync(new URL('./thread.css', import.meta.url), 'utf8')

function collectFiles(directory: string, extension: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return collectFiles(path, extension)
    return entry.name.endsWith(extension) ? [path] : []
  })
}

// Compared as a whole path: a "/styles/tokens.css" suffix never matched Windows separators.
const tokensPath = fileURLToPath(new URL('./tokens.css', import.meta.url))
const componentCss = collectFiles(sourceDirectory, '.css')
  .filter((path) => path !== tokensPath)
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n')
const componentSources = collectFiles(sourceDirectory, '.tsx')
  .filter((path) => !path.includes('.test.') && !path.includes('.bench.'))
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n')

describe('radius system', () => {
  it('tunes every corner by eye against the prompt bar and its 24px controls', () => {
    expect(tokensCss).toContain('--r-xs: 2px;')
    expect(tokensCss).toContain('--r-sm: 5px;')
    expect(tokensCss).toContain('--r-md: 8px;')
    expect(tokensCss).toContain('--r-lg: 12px;')
    expect(tokensCss).toContain('--r-xl: 10px;')
    expect(tokensCss).toContain('--r-card: 16px;')
    expect(tokensCss).toContain('--r-panel: 16px;')
    expect(tokensCss).toContain('--r-dialog: 20px;')
    expect(tokensCss).toContain('--r-2xl: 20px;')
    expect(tokensCss).toContain('--r-popup: var(--r-card);')
    expect(tokensCss).toContain('--r-popup-item: var(--r-lg);')

    expect(appCss).toMatch(/\.rail__search \{[^}]*height: 26px;[^}]*border-radius: var\(--r-md\)/s)
    expect(appCss).toMatch(/\.navitem \{[^}]*border-radius: var\(--r-md\);[^}]*min-height: 26px;/s)
    expect(sessionSearchCss).toMatch(
      /\.session-search__filters \.app-select__trigger \{[^}]*border-radius: var\(--r-md\)/s,
    )
    expect(sessionSearchCss).toMatch(
      /\.session-search__panel \{[^}]*width: min\(520px, 100%\);[^}]*border-radius: var\(--r-panel\)/s,
    )
    expect(inboxCss).toMatch(/\.inbox-card \{[^}]*border-radius: var\(--r-lg\)/s)
    expect(commandPaletteCss).toMatch(
      /\.command-palette__panel \{[^}]*--r-popup-item: var\(--r-lg\);[^}]*border-radius: var\(--r-panel\)/s,
    )
    expect(tokensCss).toContain('--r-composer: var(--r-2xl);')
    expect(appCss).toMatch(/\.composer__box \{[^}]*border-radius: var\(--r-composer\)/s)
    expect(appCss).toMatch(/\.composer__prompt \{[^}]*border-radius: var\(--r-composer\)/s)
    // Attach is a small filled disc; the labelled chips keep the 10px corner.
    expect(appCss).toMatch(
      /\.tools \.composer__add \{[^}]*height: 24px;[^}]*border-radius: var\(--r-circle\)/s,
    )
    expect(appCss).toMatch(
      /\.tools :is\(\.composer__permission, \.composer__design\) \{[^}]*min-height: 24px;[^}]*border-radius: var\(--r-md\)/s,
    )
    expect(appCss).toMatch(/\.icon-btn\.titlebar__toggle \{[^}]*border-radius: var\(--r-md\);/s)
    expect(appCss).toMatch(/\.stage \{[^}]*border-radius: var\(--r-sheet\)/s)
    expect(appCss).toMatch(/\.rail__resize::before \{[^}]*border-top-left-radius: var\(--r-lg\)/s)
    expect(designBeamCss).toMatch(
      /\.composer__design-beam \{[^}]*--design-beam-radius: var\(--r-composer\);[^}]*--design-beam-inner-radius: calc\(var\(--r-composer\) - 1px\);/s,
    )
    expect(appCss).toMatch(/\.composer__design-button-beam \{[^}]*border-radius: var\(--r-md\)/s)
    expect(designBeamCss).toMatch(
      /\.composer__design-button-beam \{[^}]*--design-beam-radius: var\(--r-md\);[^}]*--design-beam-inner-radius: var\(--r-md\);/s,
    )
  })

  it('gives every other prompt bar and dialog the prompt bar corner family', () => {
    expect(pullRequestsCss).toMatch(/\.pr-composer \{[^}]*border-radius: var\(--r-composer\)/s)
    expect(workspaceCss).toMatch(
      /\.workspace-side-chat__composer \{[^}]*border-radius: var\(--r-composer\)/s,
    )
    expect(pullRequestsCss).toMatch(/\.pr-dialog \{[^}]*border-radius: var\(--r-dialog\)/s)
    expect(sheetCss).toMatch(/:where\(\.sheet__panel\) \{[^}]*border-radius: var\(--r-dialog\)/s)
    expect(rollbackCss).toMatch(/\.rollback__sheet \{[^}]*border-radius: var\(--r-dialog\)/s)
    expect(appCss).toMatch(/\.attachment-preview__open \{[^}]*border-radius: var\(--r-xl\)/s)
    // The prompt takes Sable's speech corner: 18px with one tight corner toward its sender.
    expect(threadCss).toMatch(/\.said \{[^}]*border-radius: var\(--r-said\)/s)
    expect(tokensCss).toContain('--r-said: 18px 18px 6px 18px;')
    expect(rollbackCss).toMatch(/\.rollback__prompt \{[^}]*border-radius: var\(--r-lg\)/s)
  })

  it('keeps floating surfaces and their interactive rows on one nested radius system', () => {
    expect(tokensCss).toContain('--menu-bg: var(--composer-surface);')
    expect(tokensCss).toContain('--menu-hover: var(--surface-3);')
    expect(appCss).toMatch(/\.menu \{[^}]*padding: 3px;[^}]*border-radius: var\(--r-popup\);/s)
    expect(appCss).toMatch(
      /\.menu--compact \{[^}]*padding: 3px;[^}]*border-radius: var\(--r-popup\);/s,
    )
    expect(appCss).toMatch(/\.app-select__listbox \{[^}]*border-radius: var\(--r-popup\);/s)
    expect(appCss).toMatch(/\.app-select__option \{[^}]*border-radius: var\(--r-popup-item\);/s)
    expect(appCss).toMatch(
      /\.menu__item \{[^}]*border: 1px solid transparent;[^}]*border-radius: var\(--r-popup-item\);/s,
    )
    expect(commandPaletteCss).toMatch(
      /\.command-palette__item \{[^}]*border-radius: var\(--r-popup-item\);/s,
    )
    expect(commandPaletteCss).toMatch(/\.command-palette__results \{[^}]*padding: 3px;/s)
    expect(sessionSearchCss).toMatch(
      /\.session-search__result \{[^}]*border-radius: var\(--r-popup-item\);/s,
    )
    expect(sessionSearchCss).toMatch(/\.session-search__results \{[^}]*padding: 3px;/s)
    expect(modelSelectorCss).toMatch(
      /\.model-selector__menu \{[^}]*border-radius: var\(--r-popup\);/s,
    )
    expect(modelSelectorMenuCss).toMatch(
      /\.model-selector__model \{[^}]*border-radius: var\(--r-popup-item\);/s,
    )
    expect(designInputCss).toMatch(
      /\.brief-input__option \{[^}]*min-height: 32px;[^}]*border-radius: var\(--r-xl\);/s,
    )
    expect(resourcePickerCss).toMatch(
      /\.composer-resource-picker \{[^}]*border-radius: var\(--r-popup\);/s,
    )
    expect(resourcePickerCss).toMatch(
      /\.composer-resource-picker__option \{[^}]*border-radius: var\(--r-popup-item\);/s,
    )
    expect(pullRequestsCss).toMatch(/\.pr-metadata-menu \{[^}]*border-radius: var\(--r-popup\);/s)
    expect(pullRequestsCss).toMatch(
      /\.pr-picker-option \{[^}]*border-radius: var\(--r-popup-item\);/s,
    )
    expect(workspaceCss).toMatch(
      /\.workspace-tabs__add-button \{[^}]*border-radius: var\(--r-md\);/s,
    )
    expect(appCss).toMatch(
      /\.menu--compact \.menu__item \{[^}]*padding: 4px 7px;[^}]*border-radius: var\(--r-popup-item\);/s,
    )
    expect(appCss).toMatch(
      /\.menu__item:not\(:disabled\):focus-visible \{[^}]*outline: var\(--focus-ring\);[^}]*outline-offset: var\(--focus-ring-inset\);/s,
    )
    expect(shelfMenuCss).toMatch(
      /\.menu--shelf \.menu__item \{[^}]*border-radius: var\(--r-popup-item\);/s,
    )
    expect(shelfMenuCss).toMatch(
      /\.menu--shelf \.menu__label > span \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/s,
    )
  })

  it('gives every popup the prompt bar corner and no popup a tighter one of its own', () => {
    expect(componentCss).not.toMatch(/--r-popup:/)
    expect(accountCardCss).toMatch(/\.menu\.menu--account \{[^}]*border-radius: var\(--r-popup\);/s)
    expect(appCss).toMatch(/\.shelf-control \{[^}]*border-radius: var\(--r-md\);/s)
    expect(appCss).toMatch(/\.menutrigger\.shelf-control \{[^}]*border-radius: var\(--r-md\);/s)
  })

  it('reserves state borders so selection does not change row geometry', () => {
    expect(settingsCss).toMatch(
      /\.settings__nav-item \{[^}]*border: 1px solid transparent;[^}]*border-radius: var\(--r-md\);/s,
    )
    expect(settingsCss.match(/\.settings__nav-item\.is-active \{([^}]*)\}/s)?.[1]).not.toContain(
      'border-radius',
    )
    expect(commandPaletteCss).toMatch(
      /\.command-palette__item \{[^}]*border: 1px solid transparent;/s,
    )
    expect(sessionSearchCss).toMatch(
      /\.session-search__result \{[^}]*border: 1px solid transparent;/s,
    )
  })

  it('keeps every component shorthand and corner longhand tokenized', () => {
    expect(componentCss).not.toMatch(
      /border(?:-(?:top|bottom)-(?:left|right))?-radius:\s*(?:\d+(?:\.\d+)?px|50%)/,
    )
    expect(componentSources).not.toMatch(
      /(?:borderRadius|border(?:Top|Bottom)(?:Left|Right)Radius)\s*[:=]\s*[{"']?(?:\d|50%)/,
    )
  })

  it('does not pass gradient surface tokens into color-mix', () => {
    expect(appCss).not.toMatch(
      /color-mix\([^;\n]*var\(--(?:bg-rail|chrome-raised|chrome-raised-hover|menu-bg|menu-hover)\)/,
    )
  })
})
