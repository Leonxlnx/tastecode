import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

// The generator is a plain Node script (apps/ui/scripts); its functions are tested here.
const script = path.join(__dirname, '../../../scripts/dark-theme.mjs')
type Generator = {
  OUT: string
  generate(): string
  darkColour(text: string, kind: string): string | undefined
  darkValue(prop: string, value: string): string | undefined
  darkSelector(selector: string, strength?: 'step' | 'strong'): string | undefined
  CARD: number[]
}
const load = async () => (await import(pathToFileURL(script).href)) as Generator

describe('the dark layer', () => {
  it('is up to date with the light CSS (run node apps/ui/scripts/dark-theme.mjs)', async () => {
    const gen = await load()
    expect(readFileSync(gen.OUT, 'utf8')).toBe(gen.generate())
  })

  it('says it is a proposal for the designer', async () => {
    const gen = await load()
    expect(gen.generate()).toContain('A PROPOSAL FOR LUNERI')
  })
})

describe('the palette rule', () => {
  it('turns his white card into the dark card and steps his greys up from it', async () => {
    const { darkColour } = await load()
    expect(darkColour('#fff', 'bg')).toBe('#19191b')
    const hover = darkColour('#f3f4f6', 'bg')!
    const edge = darkColour('#dcdde2', 'edge')!
    // Further from white in light, further from the card in dark: lighter.
    expect(parseInt(hover.slice(1, 3), 16)).toBeGreaterThan(0x19)
    expect(parseInt(edge.slice(1, 3), 16)).toBeGreaterThan(parseInt(hover.slice(1, 3), 16))
  })

  it('keeps text readable as it was: primary light, muted dimmer, white on ink the card', async () => {
    const { darkColour } = await load()
    const text = darkColour('#1f1f22', 'fg')!
    const muted = darkColour('#8a8a90', 'fg')!
    expect(parseInt(text.slice(1, 3), 16)).toBeGreaterThan(0xe0)
    expect(parseInt(muted.slice(1, 3), 16)).toBeLessThan(parseInt(text.slice(1, 3), 16))
    expect(darkColour('#fff', 'fg')).toBe('#19191b')
  })

  it('turns black veils white, strengthens shadows, and leaves black art alone', async () => {
    const { darkColour, darkValue } = await load()
    expect(darkColour('rgb(0 0 0 / 5%)', 'bg')).toBe('rgb(255 255 255 / 5%)')
    expect(darkColour('rgb(0 0 0 / 10%)', 'shadow')).toBe('rgb(0 0 0 / 25%)')
    expect(darkColour('#000', 'bg')).toBeUndefined()
    // A ring in a shadow list is an edge.
    expect(darkValue('box-shadow', '0 0 0 0.5px rgb(0 0 0 / 10%), 0 2px 6px rgb(0 0 0 / 6%)')).toBe(
      '0 0 0 0.5px rgb(255 255 255 / 10%), 0 2px 6px rgb(0 0 0 / 15%)',
    )
  })
})

describe('selectors', () => {
  it('adds one type selector to his rule and scopes it to dark', async () => {
    const { darkSelector } = await load()
    expect(darkSelector('.yl-dd__card')).toBe("html:where([data-theme='dark']) .yl-dd__card")
    expect(darkSelector(':root .nd')).toBe("html:root:where([data-theme='dark']) .nd")
    expect(darkSelector(":root[data-theme='light'] .nd")).toBe(
      "html:root:where([data-theme='dark'])[data-theme='dark'] .nd",
    )
    expect(darkSelector("html:not([data-material='none']) body")).toBe(
      "html:is(html):where([data-theme='dark']):not([data-material='none']) body",
    )
  })

  it('makes token rules stronger than his old dark blocks, and leaves those alone', async () => {
    const { darkSelector } = await load()
    expect(darkSelector('.nd', 'strong')).toBe("html:root[data-theme='dark'] .nd")
    expect(darkSelector(":root[data-theme='dark'] .nd")).toBeUndefined()
  })
})
