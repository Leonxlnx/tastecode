import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const settingsCss = readFileSync(new URL('./settings.css', import.meta.url), 'utf8')
const systemCss = readFileSync(new URL('./settings-system.css', import.meta.url), 'utf8')
const tuningCss = readFileSync(new URL('./provider-tuning.css', import.meta.url), 'utf8')
const generalCss = readFileSync(new URL('./general-settings.css', import.meta.url), 'utf8')
const keybindsCss = readFileSync(new URL('./keybinds.css', import.meta.url), 'utf8')
const labsCss = readFileSync(new URL('./model-lab-section.css', import.meta.url), 'utf8')
const settingsSource = readFileSync(new URL('../ui/Settings.tsx', import.meta.url), 'utf8')
const layoutSource = readFileSync(
  new URL('../ui/settings/SettingsLayout.tsx', import.meta.url),
  'utf8',
)
const accountEmailSource = readFileSync(new URL('../ui/AccountEmail.tsx', import.meta.url), 'utf8')

/** Every component source under ui/, tests excluded, as [path, text]. */
function uiSources(): Array<[string, string]> {
  const root = new URL('../ui/', import.meta.url)
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
    .map((file) => [file, readFileSync(new URL(file.replaceAll('\\', '/'), root), 'utf8')])
}

/** The body of the first rule with exactly this selector at the start of a line. */
function rule(css: string, selector: string): string {
  const at = css.indexOf(`\n${selector} {`)
  return at < 0 ? '' : css.slice(at, css.indexOf('\n}', at))
}

describe('settings viewport CSS', () => {
  it('keeps both panes scrollable inside short windows', () => {
    expect(settingsCss).toMatch(/\.settings__sidebar \{[^}]*min-height: 0;[^}]*overflow-y: auto;/s)
    expect(settingsCss).toMatch(/\.settings__main \{[^}]*min-height: 0;[^}]*overflow-y: auto;/s)
  })

  it('keeps the content column in place whether or not the tab scrolls', () => {
    expect(settingsCss).toMatch(/\.settings__main \{[^}]*scrollbar-gutter: stable;/s)
  })

  it('frames the stage as the chat pane is framed, with a strip that fills in on scroll', () => {
    // The window is the rail's colour; the stage is the page's, inside one hairline.
    expect(rule(settingsCss, '.settings')).toContain('background: var(--bg-rail);')
    const head = rule(settingsCss, '.settings__head')
    expect(head).toContain('height: 43px;')
    expect(head).toContain('background: var(--bg);')
    expect(head).toContain('border-top: 1px solid var(--line);')
    expect(head).toContain('border-left: 1px solid var(--line);')
    expect(head).toContain('border-top-left-radius: var(--r-lg);')
    // At a page's top the strip is empty: no rule, no title.
    expect(head).toContain('border-bottom: 1px solid transparent;')
    expect(rule(settingsCss, '.settings__head[data-scrolled]')).toContain(
      'border-bottom-color: var(--line);',
    )
    expect(rule(settingsCss, '.set-page__bar-title')).toContain('opacity: 0;')
    expect(rule(settingsCss, '.settings__head[data-titled] > .set-page__bar-title')).toContain(
      'opacity: 1;',
    )
    // The scroller marks both on the element; a scroll must not render Settings.
    expect(layoutSource).toContain("head.toggleAttribute('data-scrolled', scrollTop > 6)")
    expect(layoutSource).toContain("head.toggleAttribute('data-titled', scrollTop > 44)")
    expect(settingsSource).toContain(
      'const sync = () => markSettingsHead(headSlot, scroller.scrollTop)',
    )
    const main = rule(settingsCss, '.settings__main')
    expect(main).toContain('background: var(--bg);')
    expect(main).toContain('border-left: 1px solid var(--line);')
    // The rail draws no divider of its own.
    expect(rule(settingsCss, '.settings__sidebar')).not.toMatch(/border|background/)
  })

  it('opens a page on its title, in one column as wide as the new chat card', () => {
    expect(settingsCss).toMatch(
      /\.settings__content \{[^}]*width: min\(calc\(var\(--composer-new-w\) \+ 64px\), 100%\);[^}]*margin: 0 auto;/s,
    )
    // The title is the new chat heading's voice at a page's size.
    expect(settingsCss).toMatch(
      /\.settings__title \{[^}]*color: var\(--text\);[^}]*font-size: calc\(var\(--t-xl\) \+ 2px\);[^}]*font-weight: 450;[^}]*letter-spacing: -0\.028em;/s,
    )
    // Title and actions share a line; the description runs under both.
    expect(settingsCss).toMatch(
      /\.settings \.set-page__head \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto;[^}]*padding: 0 var\(--set-inset\);/s,
    )
    expect(settingsCss).toMatch(
      /\.settings \.set-page__actions \{[^}]*grid-column: 2;[^}]*grid-row: 1;/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-page__description \{[^}]*grid-column: 1 \/ -1;[^}]*grid-row: 2;[^}]*color: var\(--text-3\);[^}]*font-size: var\(--set-type\);/s,
    )
  })

  it('draws the rail in the sidebar’s rows', () => {
    // One 26px row for the way back, the search and every category.
    expect(settingsCss).toMatch(
      /\.settings__back,\s*\.settings__nav-item,\s*\.settings-search \{[^}]*height: 26px;[^}]*padding: 0 7px;[^}]*color: var\(--rail-text\);[^}]*font-size: 14px;/s,
    )
    // The open page rests on the rail's raised surface, as the open chat does.
    expect(rule(settingsCss, '.settings__nav-item.is-active')).toContain(
      'background: var(--rail-raised);',
    )
    // Search has no box of its own until it is typed into.
    expect(rule(settingsCss, '.settings .settings-search__input')).toMatch(
      /background: none;[^}]*border: 0;/s,
    )
  })

  it('has no wrapper rows or groups: a card is the rows themselves', () => {
    expect(settingsCss).not.toMatch(/settings__(row|group)/)
    for (const [file, source] of uiSources()) {
      expect(/settings__(row|group)\b/.test(source), file).toBe(false)
    }
  })

  it('lays every row out as a name over its note, beside the value, at the prompt bar’s size', () => {
    expect(systemCss).toMatch(
      /\.settings \.set-row \{[^}]*grid-template-columns: minmax\(30%, 1fr\) minmax\(0, auto\);[^}]*align-content: center;[^}]*align-items: center;[^}]*min-height: 42px;[^}]*padding: 8px var\(--set-inset\);[^}]*font-size: var\(--set-type\);/s,
    )
    // 13px and 12px at the default scale, from the type tokens.
    expect(rule(settingsCss, '.settings')).toContain('--set-type: calc(var(--t-sm) - 0.5px);')
    expect(rule(settingsCss, '.settings')).toContain('--set-fine: calc(var(--t-xs) - 0.5px);')
    // The note sits under the name; the value spans both only when there is a note.
    expect(systemCss).toMatch(
      /\.settings \.set-row__value \{[^}]*grid-column: 2;[^}]*grid-row: 1;/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-row:has\(> \.set-row__note\) > \.set-row__value \{[^}]*grid-row: 1 \/ span 2;/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-row__note \{[^}]*grid-column: 1;[^}]*grid-row: 2;[^}]*color: var\(--text-3\);[^}]*font-size: var\(--set-fine\);/s,
    )
    // The span between name and value keeps its place in the markup and draws nothing.
    expect(systemCss).toMatch(/\.settings \.set-row > \.set-leader \{[^}]*display: none;/s)
    expect(systemCss).not.toMatch(/radial-gradient\(/)
  })

  it('joins the rows that follow one another into one card, with no outline', () => {
    // A card is a soft fill on the page; nothing in Settings draws an edge around one.
    expect(rule(settingsCss, '.settings')).toContain(
      '--set-card: color-mix(in srgb, var(--text) 4%, var(--bg));',
    )
    for (const css of [settingsCss, systemCss, generalCss, labsCss, keybindsCss]) {
      expect(css).not.toMatch(/--set-edge/)
    }
    // Every row is a segment of that fill, and paints the rule above itself,
    // inset to the text edge, so a card needs no wrapper.
    expect(systemCss).toMatch(
      /\.settings :is\(\.set-row, \.set-entity\) \{[^}]*background-color: var\(--set-card\);[^}]*background-image: linear-gradient\(var\(--set-rule\), var\(--set-rule\)\);[^}]*background-position: var\(--set-inset\) 0;[^}]*background-size: calc\(100% - 2 \* var\(--set-inset\)\) 1px;/s,
    )
    expect(rule(systemCss, '.settings :is(.set-row, .set-entity)')).not.toMatch(/border/)
    // The first of a run has no rule and takes the top corners, the last the bottom ones.
    expect(systemCss).toMatch(
      /\.settings :is\(\.set-row, \.set-entity\):not\(:is\(\.set-row, \.set-entity\) \+ \*\) \{[^}]*background-image: none;[^}]*border-top-left-radius: var\(--set-radius\);[^}]*border-top-right-radius: var\(--set-radius\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings :is\(\.set-row, \.set-entity\):not\(:has\(\+ :is\(\.set-row, \.set-entity\)\)\) \{[^}]*border-bottom-right-radius: var\(--set-radius\);[^}]*border-bottom-left-radius: var\(--set-radius\);/s,
    )
  })

  it('spaces pages by the section step, headings on the cards’ text edge', () => {
    expect(systemCss).toMatch(
      /\.settings \.set-section \+ \.set-section,\s*\.settings :is\(\.set-row, \.set-entity\) \+ \.set-section \{[^}]*margin-top: 32px;/s,
    )
    // The rail's section heading, starting where a card's text starts.
    expect(systemCss).toMatch(
      /\.settings \.set-section__head \{[^}]*padding: 0 var\(--set-inset\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-section__title \{[^}]*color: var\(--text-3\);[^}]*font-size: var\(--t-xs\);[^}]*font-weight: 500;/s,
    )
  })

  it('sets General as one card, a rule between two settings', () => {
    expect(generalCss).toMatch(
      /\.general \{[^}]*background: var\(--set-card\);[^}]*border-radius: var\(--set-radius\);/s,
    )
    expect(rule(generalCss, '.general')).not.toMatch(/border:/)
    // The settings rows' inset rule.
    expect(generalCss).toMatch(
      /\.general-setting \+ \.general-setting \{[^}]*linear-gradient\(var\(--set-rule\), var\(--set-rule\)\) var\(--set-inset\) 0/s,
    )
    expect(generalCss).toMatch(
      /\.general-setting__name \{[^}]*color: var\(--text\);[^}]*font-size: var\(--set-type\);[^}]*line-height: 1\.4;/s,
    )
    expect(generalCss).toMatch(
      /\.general-setting__note \{[^}]*color: var\(--text-3\);[^}]*font-size: var\(--set-fine\);[^}]*line-height: 1\.45;/s,
    )
    expect(generalCss).toMatch(/\.general-option__label \{[^}]*font-size: var\(--set-fine\);/s)
    // Letter-spacing belongs to the rail's rows only.
    expect(generalCss).not.toMatch(/letter-spacing/)
  })

  it('keeps narrow categories on the horizontal axis', () => {
    expect(settingsCss).toMatch(
      /@media \(max-width: 700px\) \{[\s\S]*?\.settings__nav \{[^}]*overflow-x: auto;/s,
    )
    // One column: the rail's strip, the header bar, then the page.
    expect(settingsCss).toMatch(
      /@media \(max-width: 700px\) \{[\s\S]*?\.settings \{[^}]*grid-template-columns: minmax\(0, 1fr\);/s,
    )
  })

  it('compacts appearance from its usable pane width', () => {
    expect(settingsCss).toMatch(
      /\.settings__content \{[^}]*container: settings-content \/ inline-size;/s,
    )
    expect(settingsCss).toMatch(
      /@container settings-content \(max-width: 560px\) \{[\s\S]*?\.theme-picker \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/s,
    )
  })

  it('lays Appearance out on the shared rows and sections', () => {
    // Its private row, leader and section copies are gone.
    expect(settingsCss).not.toMatch(/appearance-row|appearance-section|--appearance-leader/)
    expect(settingsSource).not.toContain('AppearanceRow')
    expect(settingsSource).not.toContain('appearance-section')
    // The previews share a card and start on its text edge.
    expect(settingsCss).not.toMatch(/\.theme-picker \{[^}]*justify-content/s)
    expect(settingsCss).toMatch(
      /\.theme-picker \{[^}]*padding: 16px var\(--set-inset\) 12px;[^}]*background: var\(--set-card\);[^}]*border: 0;[^}]*border-radius: var\(--set-radius\);/s,
    )
    expect(settingsCss).toMatch(/\.theme-option__label \{[^}]*font-size: var\(--set-fine\);/s)
    // Reset colors is the section's quiet action, its label on the card's text edge.
    expect(systemCss).toMatch(/\.settings \.set-section__action \{[^}]*margin-block: -3px;/s)
    expect(systemCss).toMatch(
      /\.settings \.set-section__action > \.set-button--quiet:last-child \{[^}]*margin-right: -10px;/s,
    )
  })

  it('lays Keybinds out on the shared rows, with the keys as a chip', () => {
    expect(keybindsCss).not.toMatch(/radial-gradient\(|--keybind-wire/)
    expect(keybindsCss).not.toMatch(
      /keybind-row__leader|keybind-group|keybind-settings__(header|intro|restore|empty)/,
    )
    // The row keeps the span between its name and its keys; the whole line is the target.
    expect(keybindsCss).toMatch(
      /\.settings \.set-row\.keybind-row \{[^}]*grid-template-columns: minmax\(0, max-content\) minmax\(24px, 1fr\) max-content;[^}]*min-height: 36px;/s,
    )
    expect(keybindsCss).toMatch(
      /\.settings \.set-row\.keybind-row > \.set-leader \{[^}]*display: block;/s,
    )
    // Recording runs a line along it towards the keys, unless refused.
    expect(keybindsCss).toMatch(
      /\.keybind-row\[data-recording\]:not\(\[data-tone='error'\]\) \.set-leader \{[^}]*linear-gradient\(90deg, var\(--set-leader\) 50%, transparent 50%\)[^}]*animation: keybind-wire-flow/s,
    )
    expect(keybindsCss).toMatch(
      /\.keybind-row\[data-landed\] \.set-leader \{[^}]*keybind-wire-draw/s,
    )
    // The shortcut keeps the last column, so an open row's detail still spans the whole row.
    expect(keybindsCss).toMatch(/\.keybind-recorder \{[^}]*grid-column: -2 \/ -1;/s)
    expect(keybindsCss).toMatch(
      /\.keybind-shortcut \{[^}]*background: var\(--set-fill\);[^}]*border-radius: var\(--r-sm\);[^}]*font-size: var\(--set-fine\);/s,
    )
    // The search is the settings field with room for its glyph.
    expect(keybindsCss).toMatch(
      /\.settings \.keybind-settings__search \.set-input \{[^}]*padding-left: 32px;/s,
    )
  })

  it('keeps provider model bulk actions compact, on the segmented track', () => {
    expect(settingsCss).toMatch(/\.model-visibility__bulk-actions button \{[^}]*min-width: 40px;/s)
    expect(systemCss).toMatch(
      /:is\(\.set-segmented, \.settings \.model-visibility__bulk-actions\) \{[^}]*display: inline-flex;[^}]*height: 26px;[^}]*padding: 2px;/s,
    )
  })

  it('lays Models out as sections on the shared rows', () => {
    expect(settingsCss).not.toMatch(
      /\.model-settings \{|\.model-visibility \{|model-visibility__(source|models|search|empty)|model-settings__empty/,
    )
    expect(settingsSource).not.toContain('function SettingsPanel')
    expect(settingsCss).toMatch(/\.settings \.model-settings__sources \{[^}]*margin-top: 32px;/s)
    // The source heading keeps the heading's line height, so no descender is clipped.
    expect(settingsCss).toMatch(
      /\.settings \.set-section__title \.source-identity \{[^}]*line-height: inherit;/s,
    )
    expect(settingsCss).toMatch(
      /\.settings \.model-settings \.set-section__head \{[^}]*align-items: center;/s,
    )
    // Model rows run denser than the 40px rhythm: a long list of switches.
    // No rule between two of them either: a list, not a table.
    expect(settingsCss).toMatch(
      /\.settings \.set-row\.model-visibility__model \{[^}]*min-height: 34px;[^}]*padding-block: 4px;[^}]*background-image: none;/s,
    )
    // A model left out of the picker is a muted row whose name steps back.
    expect(systemCss).toMatch(
      /\.settings \.set-row\[data-tone='muted'\] \.set-row__name \{[^}]*color: var\(--text-2\);/s,
    )
    // A big source's labs share one card, whichever of them are open.
    expect(labsCss).toMatch(
      /\.settings \.model-lab:not\(\.model-lab \+ \.model-lab\) > \.set-row\.model-lab__head \{[^}]*border-top-left-radius: var\(--set-radius\);/s,
    )
  })

  it('draws one segmented control: a 26px track that is a well, the chosen option raised', () => {
    // The track was the soft fill; it is now Sable's track, a darker well with
    // one faint hairline (--seg-track is the soft fill again on light paper).
    expect(systemCss).toMatch(
      /:is\(\.set-segmented, \.settings \.model-visibility__bulk-actions\) \{[^}]*height: 26px;[^}]*padding: 2px;[^}]*background: var\(--seg-track\);[^}]*border-radius: var\(--r-md\);[^}]*box-shadow: var\(--press-well\);/s,
    )
    expect(systemCss).toMatch(
      /:is\(\.set-segmented__option, \.settings \.model-visibility__bulk-actions button\) \{[^}]*padding: 0 9px;[^}]*border-radius: var\(--r-sm\);[^}]*color: var\(--text-3\);/s,
    )
    // Outside Settings (the provider context panel) the raised look falls back to its own mix.
    expect(systemCss).toMatch(
      /\.set-segmented \.set-segmented__option\[aria-checked='true'\] \{[^}]*background: var\(--set-raised, [^;]*\);[^}]*color: var\(--text\);/s,
    )
    expect(tuningCss).not.toMatch(/tune-segmented/)
  })

  it('crossfades the private email blur and morphs its reveal icon', () => {
    expect(settingsCss).toMatch(
      /\.settings__email-clip::before \{[^}]*backdrop-filter: blur\(2\.75px\);[^}]*opacity: 1;[^}]*transition: opacity var\(--dur-reveal\) var\(--ease-out\);/s,
    )
    expect(accountEmailSource).toContain('<IconMorph active={revealed ? 1 : 0}>')
    expect(accountEmailSource).toContain('className="settings__email-eye--show"')
    expect(accountEmailSource).toContain('className="settings__email-eye--hide"')
  })

  it('gives each added provider a card, and joins the picker’s rows into one', () => {
    expect(settingsCss).toMatch(
      /\.provider-settings__entry \{[^}]*background: var\(--set-card\);[^}]*border-radius: var\(--set-radius\);/s,
    )
    expect(rule(settingsCss, '.provider-settings__entry')).not.toMatch(/border:/)
    expect(settingsCss).toMatch(/\.provider-roster \{[^}]*gap: 10px;/s)
    expect(settingsCss).toMatch(
      /\.settings \.provider-picker \.provider-row:not\(\.provider-row \+ \.provider-row\) \{[^}]*background-image: none;[^}]*border-top-left-radius: var\(--set-radius\);/s,
    )
    expect(settingsCss).toMatch(
      /\.settings \.provider-picker \.provider-row:not\(:has\(\+ \.provider-row\)\) \{[^}]*border-bottom-right-radius: var\(--set-radius\);/s,
    )
    // Removing is the last thing in what it removes, and waits for the pointer or focus.
    expect(settingsCss).toMatch(
      /\.provider-roster__remove \{[^}]*position: absolute;[^}]*right: 8px;[^}]*bottom: 6px;[^}]*width: 26px;[^}]*height: 26px;[^}]*opacity: 0;/s,
    )
    expect(settingsCss).toMatch(
      /\.provider-settings__entry:is\(:hover, :focus-within\) > \.provider-roster__remove,\s*\.provider-account-entry:is\(:hover, :focus-within\) > \.provider-roster__remove,\s*\.provider-roster__remove:focus-visible \{[^}]*opacity: 1;/s,
    )
    // A touch screen has no pointer to wait for.
    expect(settingsCss).toMatch(
      /@media \(hover: none\) \{\s*\.provider-roster__remove \{[^}]*opacity: 1;/s,
    )
  })

  it('sets a provider’s account under its name, its actions at the far edge', () => {
    expect(settingsCss).toMatch(
      /\.settings \.provider-row \{[^}]*grid-template-columns: max-content minmax\(0, max-content\) minmax\(0, 1fr\) max-content max-content;[^}]*grid-template-rows: auto auto;[^}]*gap: 0;/s,
    )
    expect(settingsCss).toMatch(
      /\.provider-row__status \{[^}]*grid-column: 2 \/ 4;[^}]*grid-row: 2;[^}]*min-width: 0;/s,
    )
    // The actions sit level with the middle of the two lines.
    expect(settingsCss).toMatch(
      /\.provider-row__primary,\s*\.provider-row__secondary \{[^}]*grid-row: 1 \/ 3;/s,
    )
    expect(settingsCss).toMatch(
      /\.provider-row__secondary \{[^}]*grid-column: 4;[^}]*\}\s*\.provider-row__primary \{[^}]*grid-column: 5;/s,
    )
    // Slots space themselves, so an empty action column collapses to nothing.
    expect(settingsCss).toMatch(
      /\.provider-row__primary:empty,\s*\.provider-row__secondary:empty \{[^}]*display: none;/s,
    )
    expect(settingsCss).not.toMatch(/@container \(max-width/)
    expect(settingsCss).not.toMatch(/settings__group--providers/)
  })

  it('runs a read-only entity row to the card’s text edge', () => {
    // An empty controls box would keep its margin beside the status.
    expect(systemCss).toMatch(/\.settings \.set-entity__actions:empty \{[^}]*display: none;/s)
    expect(systemCss).toMatch(
      /\.settings \.set-entity__actions > \.set-button--quiet:last-child \{[^}]*margin-right: -10px;/s,
    )
  })

  it('draws every settings button from one 26px set, on a fill instead of an outline', () => {
    expect(systemCss).toMatch(
      /\.settings \.set-button \{[^}]*height: 26px;[^}]*padding: 0 10px;[^}]*background: var\(--set-fill\);[^}]*border: 0;[^}]*border-radius: var\(--r-md\);[^}]*font-size: var\(--set-type\);[^}]*font-weight: 500;/s,
    )
    // Primary is the send button's slab.
    expect(systemCss).toMatch(
      /\.settings \.set-button--primary \{[^}]*background: var\(--composer-orb\);[^}]*color: var\(--composer-on-orb\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-button--danger:hover:not\(:disabled\) \{[^}]*color: var\(--error\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-button--quiet \{[^}]*background: none;[^}]*color: var\(--text-3\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-button--quiet:hover:not\(:disabled\) \{[^}]*background: var\(--set-ghost-hover\);[^}]*color: var\(--text\);/s,
    )
    expect(systemCss).toMatch(/\.settings \.set-button--icon \{[^}]*width: 26px;[^}]*padding: 0;/s)
    // The old per-feature button looks and their alias are gone.
    const alias = /(?<![\w-])settings__action\b/
    expect(settingsCss).not.toMatch(alias)
    expect(systemCss).not.toMatch(alias)
    for (const [file, source] of uiSources()) expect(alias.test(source), file).toBe(false)
  })

  it('draws every form field from one 28px text field', () => {
    // A well in the page's own colour, so it reads on a card as well as off one.
    expect(rule(settingsCss, '.settings')).toContain('--set-field: var(--bg);')
    expect(systemCss).toMatch(
      /\.settings \.set-input \{[^}]*height: 28px;[^}]*padding: 0 9px;[^}]*background: var\(--set-field\);[^}]*border: 1px solid var\(--set-field-edge\);[^}]*border-radius: var\(--r-md\);[^}]*font-size: var\(--set-type\);/s,
    )
    expect(systemCss).toMatch(/\.settings textarea\.set-input \{[^}]*min-height: 72px;/s)
    // Focus steps the hairline up, as the prompt bar does, with no ring.
    expect(systemCss).toMatch(
      /\.settings \.set-input:focus \{\s*border-color: color-mix\(in srgb, var\(--text\) 30%, transparent\);\s*\}/s,
    )
    expect(settingsCss).not.toMatch(/\.provider-form input/)
    expect(settingsCss).not.toMatch(/\.mcp-editor input/)
    expect(systemCss).not.toMatch(/\.mcp-editor (input|textarea)/)
    expect(settingsCss).not.toMatch(/\.avatar-lab__field input/)
  })

  it('draws every settings form as one card of labelled fields', () => {
    expect(systemCss).toMatch(
      /\.settings \.set-form \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);[^}]*padding: var\(--set-inset\);[^}]*background: var\(--set-card\);[^}]*border-radius: var\(--set-radius\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings :is\(\.set-form label, \.set-form__field\) \{[^}]*display: grid;[^}]*color: var\(--text-2\);[^}]*font-size: var\(--set-fine\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-form__actions \{[^}]*display: flex;[^}]*justify-content: flex-end;/s,
    )
    // One column in a narrow pane.
    expect(systemCss).toMatch(
      /@container settings-content \(max-width: 560px\) \{\s*\.settings \.set-form \{[^}]*grid-template-columns: minmax\(0, 1fr\);/s,
    )
  })

  it('has two select looks: a field for forms, a chip for rows and a page’s title line', () => {
    expect(systemCss).toMatch(
      /\.settings \.app-select__trigger \{[^}]*height: 28px;[^}]*background: var\(--set-field\);[^}]*border-color: var\(--set-field-edge\);[^}]*font-size: var\(--set-type\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.menutrigger\.set-select \{[^}]*height: 28px;[^}]*background: var\(--set-field\);[^}]*border: 1px solid var\(--set-field-edge\);[^}]*border-radius: var\(--r-md\);/s,
    )
    // Beside a page's title a select is a chip on the soft fill, like the buttons there.
    expect(systemCss).toMatch(
      /\.settings \.set-page__actions \.app-select__trigger \{[^}]*height: 26px;[^}]*background: var\(--set-fill\);[^}]*border-color: transparent;/s,
    )
    expect(systemCss).toMatch(
      /\.settings :is\(\.set-select--inline > \.app-select__trigger, \.menutrigger\.set-select--inline\) \{[^}]*--control-pressed: transparent;[^}]*height: 26px;[^}]*padding: 0 6px 0 8px;[^}]*background: none;[^}]*border: 0;[^}]*font-size: inherit;/s,
    )
    // The chip's step past the card's text edge belongs to the box around the
    // trigger: taken from the trigger itself, it would cut the value short.
    expect(systemCss).toMatch(
      /\.settings :is\(\.app-select\.set-select--inline, \.menuwrap:has\(> \.menutrigger\.set-select--inline\)\) \{[^}]*margin-right: -6px;/s,
    )
    expect(
      rule(
        systemCss,
        '.settings :is(.set-select--inline > .app-select__trigger, .menutrigger.set-select--inline)',
      ),
    ).not.toContain('margin')
    // The appearance select and the provider defaults trigger no longer draw their own.
    expect(settingsCss).not.toMatch(/appearance-select/)
    expect(tuningCss).not.toMatch(/\.menutrigger\.provider-tune__trigger \{/)
    expect(settingsCss).not.toMatch(/\.provider-form__select \{[^}]*height:/s)
    expect(settingsSource).not.toContain('appearance-select')
    // Appearance's interface and code fonts, Background work's model, effort and speed.
    expect(settingsSource.match(/className="set-select--inline"/g)).toHaveLength(5)
    expect(settingsCss).not.toMatch(/background-model-settings|settings__select/)
  })

  it('sizes every settings switch 30x18 with a 12px thumb, in one place', () => {
    expect(systemCss).toMatch(
      /:is\(\.settings, \.tune-panel\) \.switch \{[^}]*width: 30px;[^}]*height: 18px;/s,
    )
    expect(systemCss).toMatch(
      /:is\(\.settings, \.tune-panel\) \.switch__thumb \{[^}]*width: 12px;[^}]*height: 12px;/s,
    )
    expect(systemCss).toMatch(
      /:is\(\.settings, \.tune-panel\) \.switch\.is-on \.switch__thumb \{[^}]*translateX\(12px\)/s,
    )
    // No tab or panel sizes its own switch any more.
    for (const css of [settingsCss, systemCss, tuningCss]) {
      expect(css.match(/\.switch \{[^}]*width:/g) ?? []).toHaveLength(css === systemCss ? 1 : 0)
    }
  })

  it('runs a line along a provider’s row only while work is in flight', () => {
    // The span between the name and the account draws nothing at rest.
    expect(settingsCss).toMatch(
      /\.settings \.provider-row > \.set-leader \{[^}]*grid-column: 3;[^}]*height: 1px;/s,
    )
    expect(rule(settingsCss, '.settings .provider-row > .set-leader')).not.toContain('background')
    expect(settingsCss).not.toMatch(/provider-row::after|--provider-wire|provider-wire-draw/)
    expect(settingsCss).toMatch(
      /\.settings \.provider-row\[data-live\] > \.set-leader \{[^}]*linear-gradient\([^}]*animation: provider-wire-flow/s,
    )
    expect(settingsCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.settings \.provider-row > \.set-leader \{[^}]*animation: none !important;/s,
    )
    // A failure reads in the account's own words.
    expect(settingsCss).toMatch(
      /\.settings \.provider-row\[data-link\]\[data-fault\] \.provider-row__status \{[^}]*color: var\(--error\);/s,
    )
  })

  it('sets providers in the entity and sub-row roles', () => {
    expect(systemCss).toMatch(
      /\.settings \.set-entity__name \{[^}]*color: var\(--text\);[^}]*font-size: var\(--set-type\);[^}]*font-weight: 500;/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-entity__status \{[^}]*color: var\(--text-3\);[^}]*font-size: var\(--set-fine\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-subrow \{[^}]*grid-template-columns: minmax\(0, max-content\) minmax\(16px, 1fr\) minmax\(0, max-content\);[^}]*min-height: 28px;[^}]*font-size: var\(--set-type\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-subrow__name \{[^}]*color: var\(--text-3\);[^}]*font-weight: 400;/s,
    )
    // The defaults sit in the provider's card as a list: names in one column
    // under the provider's own, and every value starting on one line.
    expect(tuningCss).not.toMatch(/provider-tune__(label|leader|value)/)
    expect(tuningCss).not.toMatch(/\.provider-tune__row::(before|after)/)
    expect(tuningCss).toMatch(
      /\.provider-tune \{[^}]*padding: 0 var\(--set-inset\) 4px calc\(var\(--set-inset\) \+ 28px\);/s,
    )
    expect(tuningCss).toMatch(
      /\.settings \.provider-tune__row \{[^}]*grid-template-columns: 76px minmax\(0, 1fr\);/s,
    )
    expect(tuningCss).toMatch(
      /\.settings \.provider-tune__row > \.set-subrow__value \{[^}]*justify-content: flex-start;/s,
    )
    expect(settingsCss).not.toMatch(/\.provider-row \.settings__row-title/)
  })

  it('lists skills on the shared entity rows, joined into a card', () => {
    expect(systemCss).toMatch(
      /\.settings \.set-entity \{[^}]*grid-template-columns: minmax\(0, 1fr\) max-content;[^}]*padding: 9px var\(--set-inset\);/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-entity__head \{[^}]*grid-template-columns: minmax\(0, max-content\) minmax\(12px, 1fr\) minmax\(0, max-content\);[^}]*min-height: 26px;/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-entity__detail \{[^}]*color: var\(--text-3\);[^}]*font-size: var\(--set-fine\);/s,
    )
    // A skill's details span the row, under its switch too, and a long
    // description holds to two lines until opened.
    expect(systemCss).toMatch(/\.settings \.set-entity__details \{[^}]*grid-column: 1 \/ -1;/s)
    expect(systemCss).toMatch(
      /\.settings \.set-entity__details > \.set-entity__detail \{[^}]*max-width: none;/s,
    )
    expect(systemCss).toMatch(
      /\.settings \.set-entity__detail--clamped \{[^}]*overflow: hidden;[^}]*-webkit-line-clamp: 2;/s,
    )
    // Show more is reached from the keyboard and shows the system focus ring.
    expect(systemCss).toMatch(
      /\.settings \.set-entity__more:focus-visible \{\s*outline: var\(--focus-ring\);\s*outline-offset: var\(--focus-ring-offset\);/s,
    )
    // In a narrow pane the status drops under the name's line.
    expect(systemCss).toMatch(
      /@container settings-content \(max-width: 560px\) \{[\s\S]*?\.settings \.set-entity__head \{[^}]*grid-template-columns: minmax\(0, max-content\) minmax\(0, 1fr\);/s,
    )
    expect(settingsCss).not.toMatch(/skills-settings|skill-row/)
  })

  it('lists MCP servers on the same rows, with the editor on the shared form', () => {
    // No header, empty card, message box, inherited header or editor grid of its own.
    expect(settingsCss).not.toMatch(
      /mcp-settings__(header|actions|empty|message|scope-note)|mcp-inherited|\.mcp-row(__heading|__actions|__transport|__failure)? \{|\.mcp-editor \{/,
    )
    // Only the tool list under a server is its own.
    expect(settingsCss).toMatch(
      /\.settings \.mcp-row__details \{[^}]*font-size: var\(--set-fine\);/s,
    )
  })

  it('keeps the shared provider form without an API connections section', () => {
    expect(settingsCss).not.toMatch(/\.provider-roster \+ \.set-section/)
    // The form is the shared one; its old grid, written twice, and the inset heading are gone.
    expect(settingsCss).not.toMatch(
      /\.provider-form \{|provider-form__(field|wide|actions|error)|settings__group-title--inside|provider-settings__(status|actions)/,
    )
    expect(settingsCss.match(/\.provider-form__select \{/g)).toHaveLength(1)
    expect(settingsSource).not.toContain('settings__group-title')
  })

  it('draws the provider updates line from quiet buttons at the note size', () => {
    expect(settingsCss).toMatch(
      /\.settings \.provider-updates-check \{[^}]*padding: 0 var\(--set-inset\);[^}]*font-size: var\(--set-fine\);/s,
    )
  })

  it('keeps the settings titlebar draggable without overlapping sibling no-drag regions', () => {
    const titlebar = settingsCss.match(/^\.settings__titlebar \{[^}]*\}/m)?.[0] ?? ''
    const macTitlebar =
      settingsCss.match(/^\.shell\.is-macos \.settings__titlebar \{[^}]*\}/m)?.[0] ?? ''
    const sidebar = settingsCss.match(/^\.settings__sidebar \{[^}]*\}/m)?.[0] ?? ''
    const main = settingsCss.match(/^\.settings__main \{[^}]*\}/m)?.[0] ?? ''

    expect(titlebar).toContain('-webkit-app-region: drag;')
    expect(macTitlebar).not.toContain('left: var(--rail-w);')
    expect(sidebar).not.toContain('-webkit-app-region: no-drag;')
    expect(main).not.toContain('-webkit-app-region: no-drag;')
    // Only the way back is cut out of the strip over the page.
    expect(settingsCss).toMatch(
      /\.settings__head \.set-page__back \{[^}]*-webkit-app-region: no-drag;/s,
    )
  })
})
