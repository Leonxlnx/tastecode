import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/*
 * Windows and Linux have no title bar row any more (stage-sable.css): the
 * window is dragged by the chat header, the sidebar's brand row and the
 * gutter. Electron folds the page's app regions in document order (drag adds,
 * no-drag cuts), so a control that comes earlier in the document than a drag
 * surface it sits on cannot be pressed: the press moves the window. These pin
 * the rules that keep every control off a later drag surface; a headless
 * geometry check of the same thing lives with the design-branch audit.
 */
const css = readFileSync(new URL('./stage-sable.css', import.meta.url), 'utf8')
const sidebarCss = readFileSync(new URL('./sidebar-sable.css', import.meta.url), 'utf8')
const pullRequestsCss = readFileSync(
  new URL('../ui/pull-requests/pull-requests.css', import.meta.url),
  'utf8',
)

function rule(selector: string, source = css): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    source.match(new RegExp(`^${escaped} \\{(?<body>[\\s\\S]*?)\\n\\}`, 'm'))?.groups?.['body'] ??
    ''
  )
}

const px = (body: string, property: string) =>
  Number(new RegExp(`(?:^|\\n)\\s*${property}: (-?[\\d.]+)px;`).exec(body)?.[1] ?? NaN)

describe('window drag regions without a title bar row', () => {
  it('keeps the chat header drag surface off the sidebar toggle and the pane buttons', () => {
    // The toggle stands in the header's left padding; the drag surface starts after it.
    expect(rule('.shell:not(.is-macos) .stagehead')).toContain('padding-left: 46px;')
    const drag = rule('.shell:not(.is-macos) .stagehead__drag-region')
    expect(drag).toContain('-webkit-app-region: drag;')
    expect(drag).toContain('inset: 0 var(--stagehead-end, 0px) 0 46px;')

    // The pane buttons float over the header's end; the room kept for them is
    // the same number the drag surface stops short of.
    const withButtons = rule(
      '.shell:not(.is-macos):has(> .panel-toggles:not(.is-workspace-open)) .stagehead',
    )
    expect(withButtons).toContain('--stagehead-end: calc(var(--caption-w) + 52px);')
    expect(withButtons).toContain('padding-right: var(--stagehead-end);')
    const withTerminal = rule(
      '.shell:not(.is-macos):has(> .panel-toggles:not(.is-workspace-open) > .panel-toggles__terminal)\n  .stagehead',
    )
    expect(withTerminal).toContain('--stagehead-end: calc(var(--caption-w) + 88px);')
  })

  it("keeps the header's end clear of the window controls when the terminal button shows", () => {
    // app.css reserves 80px in this case with a rule exactly as specific as the
    // general one here, and loads later; only this rule outranks it.
    const appCss = readFileSync(new URL('./app.css', import.meta.url), 'utf8')
    expect(appCss).toMatch(
      /\.shell:has\(> \.panel-toggles:not\(\.is-workspace-open\) > \.panel-toggles__terminal\) \.stagehead \{\s*padding-right: 80px;/,
    )
    const withTerminal = rule(
      '.shell:not(.is-macos):has(> .panel-toggles:not(.is-workspace-open) > .panel-toggles__terminal)\n  .stagehead',
    )
    expect(withTerminal).toContain('padding-right: var(--stagehead-end);')
  })

  it('hangs the zoom HUD below the window controls, from the real title bar height', () => {
    // app.css places it from --titlebar-h, which the shell turns into the 8px gutter.
    const appCss = readFileSync(new URL('./app.css', import.meta.url), 'utf8')
    expect(rule('.zoom-hud', appCss)).toContain('top: calc(var(--titlebar-h) + 10px);')
    expect(rule('.shell:not(.is-macos) > .zoom-hud')).toContain(
      'top: calc(env(titlebar-area-height, 34px) + 10px);',
    )
  })

  it('keeps the folded sidebar toggle clear of the brand row the sidebar slides out with', () => {
    // Folded, the toggle box starts one gutter in and holds a 30px button after
    // 8px of padding: it ends 46px from the window's edge.
    const folded = rule(
      '.shell:not(.is-macos).is-narrow > .titlebar,\n.shell:not(.is-macos)[data-rail-fold-preview] > .titlebar',
    )
    expect(folded).toContain('left: var(--pane-gap);')
    expect(rule('.shell:not(.is-macos) > .titlebar')).toContain('padding: 0 0 0 8px;')
    // The brand row (a drag surface, later in the document) sits inside the rail's
    // 14px padding; folded it moves past the toggle's 46px edge.
    expect(sidebarCss).toContain('--side-pad: 14px;')
    expect(rule('.rail .rail__actions', sidebarCss)).toContain('padding: 0 var(--side-pad) 10px;')
    const brand = rule('.shell:not(.is-macos) .rail-slot.is-collapsed .rail__brand', sidebarCss)
    expect(14 + px(brand, 'margin-left')).toBeGreaterThan(46)
  })

  it('gives onboarding back its title strip and keeps Skip setup out of the window controls', () => {
    // onboarding.css lays its bar out under --titlebar-h; inside the shell that
    // became the 8px gutter, which put Skip setup under the caption buttons.
    const onboardingCss = readFileSync(new URL('./onboarding.css', import.meta.url), 'utf8')
    expect(onboardingCss).toMatch(
      /\.onboarding__bar \{[^}]*padding: calc\(var\(--titlebar-h\) \+ 6px\)/,
    )
    const root = rule('.shell:not(.is-macos) .onboarding')
    expect(root).toContain('--titlebar-h: env(titlebar-area-height, 34px);')
    expect(root).toContain('-webkit-app-region: no-drag;')
    expect(rule('.shell:not(.is-macos) .onboarding__bar')).toContain('-webkit-app-region: drag;')
    expect(rule('.shell:not(.is-macos) .onboarding__bar :is(button, a, input)')).toContain(
      '-webkit-app-region: no-drag;',
    )
  })

  it('cuts Settings out of the drag surfaces under it and drags it by its own bar', () => {
    // Settings is later in the document than the brand row and the chat header
    // it covers, so a no-drag on its root removes them under it.
    expect(rule('.shell:not(.is-macos) .settings')).toContain('-webkit-app-region: no-drag;')
    expect(rule('.shell:not(.is-macos) .settings__head')).toContain('-webkit-app-region: drag;')
    expect(
      rule('.shell:not(.is-macos) .settings__head :is(button, a, input, select, textarea)'),
    ).toContain('-webkit-app-region: no-drag;')
  })

  it('starts the pull request list title after the sidebar toggle', () => {
    // The toggle takes the stage's first 46px (the chat header's padding); the
    // list head is padded 18px and its title row moves the rest of the way.
    expect(rule('.pr-list-head', pullRequestsCss)).toContain('padding: 17px 18px 14px;')
    const title = rule('.shell:not(.is-macos) .pr-list-title-row')
    expect(18 + px(title, 'margin-left')).toBeGreaterThanOrEqual(46)
  })

  it('drags the window by the pull request heads and keeps their actions clear of the window controls', () => {
    expect(
      rule('.shell:not(.is-macos) .pr-list-title-row,\n.shell:not(.is-macos) .pr-detail-toolbar'),
    ).toContain('-webkit-app-region: drag;')
    // The list's refresh button and every toolbar control (and an open menu) stay pressable.
    expect(
      rule(
        '.shell:not(.is-macos) .stagehead :is(button, input),\n.shell:not(.is-macos) .pr-list-head :is(button, input)',
      ),
    ).toContain('-webkit-app-region: no-drag;')
    expect(
      rule(
        '.shell:not(.is-macos) .pr-detail-toolbar :is(button, a, input, select, textarea, .menu)',
      ),
    ).toContain('-webkit-app-region: no-drag;')
    // Merge, the rightmost action, used to sit under the native caption buttons.
    expect(css).toMatch(
      /\n\.shell:not\(\.is-macos\) \.pr-detail-toolbar \{\n {2}padding-right: calc\(var\(--caption-w\) \+ 16px\);/,
    )
  })

  it('drags the window by the empty pull request pane top, under a toolbar', () => {
    const strip = rule('.shell:not(.is-macos) .pr-detail-pane::before')
    expect(strip).toContain('-webkit-app-region: drag;')
    expect(strip).toContain('pointer-events: none;')
    expect(px(strip, 'height')).toBeLessThanOrEqual(51) // the toolbar's min-height covers it
    expect(rule('.pr-detail-toolbar', pullRequestsCss)).toContain('min-height: 51px;')
    expect(rule('.pr-detail-toolbar', pullRequestsCss)).toContain('z-index: 4;')
    expect(strip).toContain('z-index: 3;')
  })

  it('keeps the pull request list refresh clear of the window controls on a narrow stage', () => {
    // pull-requests.css gives the list the whole stage below 750px until one is selected.
    expect(pullRequestsCss).toMatch(
      /@container chat-stage \(max-width: 750px\) \{\s*\.pr-workspace\.is-unselected \{\s*grid-template-columns: minmax\(0, 1fr\);/,
    )
    expect(css).toMatch(
      /@container chat-stage \(max-width: 750px\) \{\s*\.shell:not\(\.is-macos\) \.pr-workspace\.is-unselected \.pr-list-title-row \{\s*margin-right: var\(--caption-w\);/,
    )
  })

  it('keeps the toggle at the top-left over the narrow drawer and off its drag surfaces', () => {
    const narrow = (source: string) =>
      source.match(/@media \(max-width: 700px\) \{(?<body>[\s\S]*?)\n\}/)?.groups?.['body'] ?? ''
    const stage = narrow(css)
    // The drawer opens without folding the shell, so the toggle would follow --rail-w.
    expect(stage).toMatch(/\.shell:not\(\.is-macos\) > \.titlebar \{\s*left: var\(--pane-gap\);/)
    // The touch toggle is 34px after 8px padding, one gutter in: it ends at 50px.
    const drag = /\.shell:not\(\.is-macos\) \.stagehead__drag-region \{(?<body>[^}]*)\}/.exec(stage)
      ?.groups?.['body']
    expect(px(drag ?? '', 'left')).toBeGreaterThan(50)
    // The drawer's brand row is 50px tall over a header that starts 9px down.
    expect(9 + px(drag ?? '', 'height')).toBeLessThanOrEqual(50)
    expect(narrow(sidebarCss)).toMatch(
      /\.shell:not\(\.is-macos\) \.rail__brand \{\s*margin-left: 36px;/,
    )
  })

  it('keeps the narrow Settings strip clear of the window controls', () => {
    // Up to 700px Settings lays its sidebar across the window's top (settings.css).
    expect(readFileSync(new URL('./settings.css', import.meta.url), 'utf8')).toMatch(
      /@media \(max-width: 700px\) \{[\s\S]*?\.settings__sidebar \{\s*grid-area: 2 \/ 1 \/ 3 \/ 2;\s*flex-flow: row wrap;/,
    )
    const narrow =
      css.match(/@media \(max-width: 700px\) \{(?<body>[\s\S]*?)\n\}/)?.groups?.['body'] ?? ''
    expect(narrow).toMatch(
      /\.shell:not\(\.is-macos\) \.settings__sidebar \.settings-search \{\s*margin-right: var\(--caption-w\);/,
    )
  })

  it('starts the Inbox sidebar under the toggle when it slides out or is a drawer', () => {
    // The toggle's box is one gutter down and 42px tall; the Inbox column opens
    // with its search field, which must start below it.
    const inbox = '.shell:not(.is-macos) .rail-slot.is-collapsed .inbox-toolbar'
    expect(rule(inbox, sidebarCss)).toContain('padding-top: calc(var(--pane-gap) + 42px);')
    const narrow =
      sidebarCss.match(/@media \(max-width: 700px\) \{(?<body>[\s\S]*?)\n\}/)?.groups?.['body'] ??
      ''
    expect(narrow).toMatch(
      /\.shell:not\(\.is-macos\) \.inbox-toolbar \{\s*padding-top: calc\(var\(--pane-gap\) \+ 42px\);/,
    )
  })
})
