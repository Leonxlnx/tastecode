import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const markdownCss = readFileSync(new URL('./markdown.css', import.meta.url), 'utf8')

const CONTROLS = String.raw`\.md \[data-streamdown='table-wrapper'\] > div:first-child:not\(:last-child\)`

/** The combined bodies of every rule whose selector ends on its own line with `selector`. */
function rule(selector: string): string {
  return [...markdownCss.matchAll(new RegExp(`(?:^|\\n)${selector} \\{([\\s\\S]*?)\\n\\}`, 'g'))]
    .map((match) => match[1] ?? '')
    .join('\n')
}

describe('markdown tables', () => {
  it('render directly as a card without a redundant "table" label row', () => {
    expect(markdownCss).not.toContain("[data-streamdown='table-wrapper']::before")
    expect(markdownCss).not.toContain("content: 'table';")
    expect(markdownCss).not.toContain('min-height: 26px')
    expect(rule(String.raw`\.md \[data-streamdown='table-wrapper'\]`)).toContain(
      'margin: 10px 0 14px;',
    )
  })

  it('floats the actions in the card corner on hover or focus and hides them while empty', () => {
    const controls = rule(CONTROLS)
    expect(controls).toMatch(/^\s*position: absolute;\s*top: 4px;\s*right: 4px;/)
    expect(controls).toContain('opacity: 0;')
    expect(controls).toContain('pointer-events: none;')
    expect(controls).toContain('transition: opacity var(--dur-hover) var(--ease-out);')
    expect(controls).toMatch(/&:empty \{\s*display: none;\s*\}/)
    expect(markdownCss).toMatch(
      new RegExp(
        String.raw`\[data-streamdown='table-wrapper'\]:is\(:hover, :focus-within\)\s*> div:first-child:not\(:last-child\) \{\s*opacity: 1;\s*pointer-events: auto;`,
      ),
    )
    expect(markdownCss).toMatch(
      new RegExp(
        String.raw`@media \(hover: none\) \{\s*${CONTROLS} \{[\s\S]*?position: static;[\s\S]*?opacity: 1;\s*pointer-events: auto;`,
      ),
    )
  })

  it('draws the actions as the same ghost buttons as a code block', () => {
    const controls = rule(CONTROLS)
    const button = /> button,\s*> div > button \{([\s\S]*?)\n {4}svg/.exec(controls)?.[1] ?? ''
    expect(button).toMatch(/width: 28px;\s*height: 28px;/)
    expect(button).toContain('background: transparent;')
    expect(button).toContain('border: 0;')
    expect(button).not.toContain('opacity')
    expect(button).toMatch(
      /&:hover,\s*&:focus-visible \{\s*background: var\(--menu-hover\);\s*color: var\(--text-2\);/,
    )
    expect(controls).toMatch(/svg \{\s*width: 15px;\s*height: 15px;\s*stroke-width: 1\.7;/)
  })

  it('sets the copy and download menus in the app font', () => {
    expect(rule(CONTROLS)).toMatch(/> div > div \{[\s\S]*?button \{[^}]*font: inherit;/)
  })

  it('puts the table in a rounded card that scrolls inside its edge', () => {
    const card = rule(String.raw`\.md \[data-streamdown='table-wrapper'\] > div:last-child`)
    expect(card).toContain('overflow-x: auto;')
    expect(card).toContain('border: 1px solid var(--line);')
    expect(card).toContain('border-radius: var(--r-lg);')
  })

  it('draws only inner cell lines inside the card', () => {
    expect(rule(String.raw`\.md \[data-streamdown='table-wrapper'\] :is\(th, td\)`)).toMatch(
      /border: 0;\s*border-bottom: 1px solid var\(--line\);/,
    )
    expect(
      rule(String.raw`\.md \[data-streamdown='table-wrapper'\] :is\(th, td\):not\(:first-child\)`),
    ).toContain('border-left: 1px solid var(--line);')
    expect(
      rule(
        String.raw`\.md \[data-streamdown='table-wrapper'\] table > :last-child > tr:last-child > :is\(th, td\)`,
      ),
    ).toContain('border-bottom: 0;')
  })
})
