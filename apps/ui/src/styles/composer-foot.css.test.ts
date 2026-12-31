import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules themselves: in a narrow chat box nothing in
// the tray or the row runs into a neighbour or into send's column. The layout itself is measured
// in a real browser, at every width.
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

describe('the account and the place beside the box’s other buttons', () => {
  it('are as high as those in the row of a chat, on their base line', () => {
    const chip = rule(/\n\.yl-chat__row > \.yl-chat__group > \.yl-chat__chip/)
    const button = css.match(/\n\.yl-chat__btn \{\s*(height: \d+px);[^}]*(font: [^;]+);/)
    expect(chip).toContain(button?.[1])
    expect(chip).toContain(button?.[2])
  })

  it('have marks as large as the icons on the line under the box', () => {
    expect(rule(/\n\.yl-chat__tray \.yl-chat__chip > \.yl-logo/)).toMatch(/height: 16px;/)
  })
})

describe("the box's row", () => {
  const wordRule = rule(
    /\n\.yl-chat__row > \.yl-chat__group > button > :is\(\.nd-swap, \.yl-chat__word\)/,
  )
  const modeRule = rule(/\n\.yl-chat__row > \.yl-chat__group > \.yl-chat__btn--mode > \.nd-swap/)

  it('never goes to a second line, at any width', () => {
    expect(rule(/\n\.yl-chat__row/)).not.toMatch(/flex-wrap/)
    expect(rule(/\n\.yl-chat__model/)).not.toMatch(/flex-wrap/)
    // No fixed width decides what is shown: names are of any length.
    expect(css).not.toMatch(/@container yl-chat/)
  })

  it('takes a word out whole at the width the row says, in one layout', () => {
    expect(wordRule).toMatch(
      /--yl-room: calc\(\(var\(--yl-row\) - var\(--yl-fit-account, 0px\)\) \* 1000\)/,
    )
    expect(wordRule).toMatch(/max-width: clamp\(0px, var\(--yl-room\), 100cqi\)/)
    expect(wordRule).not.toMatch(/transition/)
    // The access mode's word has a width of its own to go at: after the account's.
    expect(modeRule).toMatch(/--yl-fit-mode/)
    // The gaps go with it: what is left are icons, one group of them, evenly apart.
    expect(rule(/\n\.yl-chat__row/)).toMatch(
      /gap: clamp\(2px, \(var\(--yl-row\) - var\(--yl-fit-mode, 0px\)\) \* 1000, 8px\)/,
    )
  })

  it('has the effort whole or not at all beside a recording', () => {
    const composer = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'features/composer.css'),
      'utf8',
    ).replace(/\s+/g, ' ')
    const beside = '.f-composer-voice[data-state] ~ .yl-chat__model'
    expect(composer).toContain(
      `${beside} > .nd-effort-trigger > .nd-swap { max-width: clamp(0px, var(--yl-leveled), var(--yl-w-effort, 100cqi)); }`,
    )
    // What the two buttons say their own room is, is what they have in the row otherwise.
    const roomOf = (button: string) =>
      [...css.matchAll(new RegExp(`\\n${button} \\{([^}]*)\\}`, 'g'))]
        .map(([, body]) => /padding: 0 (\d+)px 0 (\d+)px/.exec(body!))
        .flatMap((found) => (found ? [Number(found[1]) + Number(found[2])] : []))
    const model = roomOf(String.raw`\.yl-chat__part--model`)
    const effort = roomOf(String.raw`\.yl-chat__model \.nd-effort-trigger`)
    expect([model.length, effort.length]).toEqual([1, 1])
    expect(composer).toContain(`.yl-chat__part--model { --yl-sides: ${model[0]}px`)
    expect(composer).toContain(`.nd-effort-trigger { --yl-sides: ${effort[0]}px`)
  })

  it("cuts what an effort says after its mode's name, the name staying whole", () => {
    expect(css.replace(/\s+/g, ' ')).toContain(
      '.yl-chat__model .nd-effort-trigger > .nd-swap { max-width: max( var(--yl-w-effort, 100cqi), clamp(0px, (var(--yl-row) - var(--yl-fit-effort, 0px)) * 1000, 100cqi) );',
    )
  })

  it("gives up the model's name before the effort's word, cut in a fade", () => {
    expect(rule(/\n\.yl-chat__model > \.yl-chat__part--model/)).toMatch(/flex: 0 100000 auto/)
    expect(rule(/\n\.yl-chat__model > \.nd-effort-trigger/)).toMatch(/flex: 0 1 auto/)
    // What the two keep at the least lets a box of 320px hold every button at once: the row's
    // side, four icons (+, mode, account, dictation) and their gaps, the model, the hairline and
    // its gaps, the effort, then Stop and Send with theirs.
    const least = (part: RegExp) =>
      rule(part)
        ?.match(/min-width: calc\((\d+)px \+ min\((\d+)px/)
        ?.slice(1)
        .reduce((sum, one) => sum + Number(one), 0) ?? NaN
    const model = least(/\n\.yl-chat__model > \.yl-chat__part--model/)
    const effort = least(/\n\.yl-chat__model > \.nd-effort-trigger/)
    expect(8 + 4 * 32 + 4 * 2 + model + 9 + effort + 2 * (34 + 5)).toBeLessThanOrEqual(320)
    expect(css).toMatch(
      /#000 calc\(100% - clamp\(0px, \(var\(--yl-w, 0px\) - 100% - 1px\) \* 4, 16px\)\),\s*transparent/,
    )
  })

  it("keeps the model and its effort out of send's column", () => {
    expect(rule(/\n\.yl-chat__model/)).toMatch(
      /margin-right: calc\(var\(--yl-send\) \+ var\(--yl-send-gap\) \+ var\(--yl-aside, 0px\) - 2px\)/,
    )
    // A second button beside Send: the words give way for it in the same order.
    expect(rule(/\n\.yl-chat__row/)).toMatch(/--yl-row: 100cqi - var\(--yl-aside, 0px\);/)
  })
})
