import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules themselves: in a narrow chat box nothing in
// the tray or the model's line runs into a neighbour or into send's column (QA round 10). The
// layout itself is measured in a real browser (the PR's sweep).
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop.css'),
  'utf8',
)

const rule = (selector: RegExp) => css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1]

describe("the chat box's tray in a narrow box", () => {
  it('lets the folder chip give way before the others, each down to its icon', () => {
    expect(rule(/\n\.yl-chat__tray > \.yl-chat__group/)).toMatch(/flex:\s*0 100000 auto/)
    expect(rule(/\n\.yl-chat__tray > \.yl-chat__group \+ \.yl-chat__group/)).toMatch(
      /flex-shrink:\s*1;/,
    )
    expect(rule(/\n\.yl-chat__tray > \.yl-chat__group:first-child > \.yl-chat__chip/)).toMatch(
      /flex-shrink:\s*100000/,
    )
    expect(rule(/\n\.yl-chat__tray \.yl-chat__chip/)).toMatch(/min-width:\s*33px/)
  })

  it("cuts a chip's word with an ellipsis instead of pushing it past its neighbour", () => {
    const word = rule(/\n\.yl-chat__tray \.yl-chat__chip > \.nd-swap/)
    expect(word).toMatch(/overflow:\s*hidden/)
    expect(word).toMatch(/text-overflow:\s*ellipsis/)
    expect(word).toMatch(/min-width:\s*0/)
  })
})

describe("a tray chip's word", () => {
  it('is readable or absent: short of about four letters it wraps out of the chip', () => {
    const chip = rule(/\n\.yl-chat__tray \.yl-chat__chip/)
    expect(chip).toMatch(/flex-wrap:\s*wrap/)
    expect(chip).toMatch(/overflow:\s*hidden/)
    expect(chip).toMatch(/row-gap:\s*20px/)
    const word = rule(
      /\n\.yl-chat__tray \.yl-chat__group \.yl-chat__chip > \.nd-swap:not\(\[data-easing\]\)/,
    )
    expect(word).toMatch(/flex:\s*1 1 3\.8em/)
    expect(word).toMatch(/max-width:\s*max-content/)
  })
})

describe("the model's line's words", () => {
  it("always show the effort's word: the line wraps before the effort shrinks to its chevron", () => {
    // 19 Dec, 903 px with a panel open: the effort shrank to a bare chevron beside the model.
    expect(rule(/\n\.yl-chat__model > \.nd-effort-trigger/)).toMatch(/flex:\s*none/)
    expect(css).not.toMatch(/\.nd-effort-trigger[^{]*\{[^}]*flex-direction:\s*row-reverse/)
    expect(css).not.toMatch(/\.nd-effort-trigger > \.nd-swap:not\(\[data-easing\]\)/)
    const line = css.match(/\n\.yl-chat__model \{([^}]*flex-wrap[^}]*)\}/)?.[1]
    expect(line).toMatch(/flex-wrap:\s*wrap/)
    expect(line).toMatch(/justify-content:\s*flex-end/)
  })

  it("keep the model's name readable or absent, its chevron staying", () => {
    const model = rule(/\n\.yl-chat__model \.yl-chat__part--model/)
    expect(model).toMatch(/flex-direction:\s*row-reverse/)
    expect(model).toMatch(/flex-wrap:\s*wrap/)
    expect(model).toMatch(/overflow:\s*hidden/)
  })

  it('keep clear of Send in a narrow box too: Send sits on the last line, inside the card', () => {
    // A narrow box used to give the model's line the whole width (Send hung in a notch under the
    // card); with Send inside the card that put it over the effort ("Higl", 19 Dec at 903 px).
    expect(css).not.toContain('@container yl-chat (width < 300px)')
    expect(rule(/\n\.yl-chat__model/)).toMatch(/margin-right:\s*calc\(var\(--yl-send\)/)
  })
})

describe("the model's line in a narrow box", () => {
  it("never reaches into send's column: the model's name gives way", () => {
    const model = css.match(/\n\.yl-chat__model \{([^}]*max-width[^}]*)\}/)?.[1]
    expect(model).toMatch(
      /max-width:\s*calc\(100% - var\(--yl-send\) - var\(--yl-send-gap\) \+ 2px\)/,
    )
    expect(rule(/\n\.yl-chat__model > \.yl-chat__part--model/)).toMatch(/flex:\s*0 1 auto/)
    const name = rule(/\n\.yl-chat__part--model > \.nd-swap/)
    expect(name).toMatch(/text-overflow:\s*ellipsis/)
  })
})

describe('the New chat box on one line', () => {
  it('breaks the line by what the chips need at least (their icons), not by their whole words', () => {
    // 19 Dec: the New chat box was two lines under about 600 px of box width with a project.
    const where = rule(/\n\.yl-chat__where/)
    expect(where).toMatch(/flex:\s*100000 1 0/)
    expect(where).toMatch(/min-width:\s*calc\(var\(--yl-where-n, 1\) \* 35px - 2px\)/)
    expect(where).toMatch(/max-width:\s*max-content/)
    expect(rule(/\n\.yl-chat__row > \.f-composer-voice/)).toMatch(/min-width:\s*min-content/)
  })

  it("shows a chip's word whole or not at all", () => {
    const chip = rule(/\n\.yl-chat__where \.yl-chat__chip/)
    expect(chip).toMatch(/flex-wrap:\s*wrap/)
    expect(chip).toMatch(/row-gap:\s*20px/)
    expect(rule(/\n\.yl-chat__where \.yl-chat__chip > \.nd-swap:not\(\[data-easing\]\)/)).toMatch(
      /flex:\s*1 1 3\.8em/,
    )
  })
})
