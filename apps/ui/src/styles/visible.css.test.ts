import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Things that lay over each other, ran out of their card or could not be reached. happy-dom lays
// nothing out, so these read the rules that keep them in sight; the places themselves were looked
// at in the built interface.
const here = path.dirname(fileURLToPath(import.meta.url))
const read = (file: string) => readFileSync(path.join(here, file), 'utf8')
const chat = read('chat.css')
const panel = read('panel.css')
const desktop = read('desktop.css')
const code = read('features/code.css')
const rule = (css: string, selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? ''

describe('the rows over the chat box', () => {
  it('scroll in their own cards when there are many, and give up their height before the box does', () => {
    const lists = rule(chat, '.yl-thread__dock :is(.yl-plan__list, .yl-queue__card)')
    expect(lists).toMatch(/max-height:/)
    expect(lists).toMatch(/overflow-y:\s*auto/)
    expect(rule(chat, '.yl-thread__dock > *')).toMatch(/flex-shrink:\s*0/)
    const cards = rule(chat, '.yl-thread__dock > :is(.yl-thread__plan, .yl-thread__queue)')
    expect(cards).toMatch(/flex-shrink:\s*1/)
    expect(cards).toMatch(/min-height:\s*0/)
    // The tasks before the queue, whose line with Send next now would be cut in half.
    expect(rule(chat, '.yl-thread__dock > .yl-thread__plan')).toMatch(/flex-shrink:\s*20/)
  })

  it('keep the tasks a line each, so that the card is as high with a task more done', () => {
    for (const words of ['.yl-plan__now', '.yl-plan__others .yl-plan__text']) {
      expect(rule(chat, words)).toMatch(/white-space:\s*nowrap/)
      expect(rule(chat, words)).toMatch(/text-overflow:\s*ellipsis/)
    }
    // The one that goes up into the line leaves no picture under the row that takes its place.
    expect(rule(chat, '.yl-plan__others > .yl-still')).toMatch(/display:\s*none/)
  })

  it('leave some of the chat in sight', () => {
    expect(rule(chat, '.yl-thread__scroll[data-stacked]')).toMatch(/min-height:/)
  })
})

describe('the find bars', () => {
  it('are two sets of rules with names of their own: the chat’s and the code view’s', () => {
    const bar = readFileSync(path.join(here, '../panel/findPanel.ts'), 'utf8')
    expect(bar).toContain("'yl-edfind'")
    expect(bar).not.toMatch(/yl-find\b/)
    expect(panel).not.toMatch(/^\.yl-find\b/m)
    expect(chat).not.toMatch(/^\.yl-edfind\b/m)
  })

  it('keep Replace in the code view at every width: there is no other way to it', () => {
    const narrow = panel.match(/@container \(max-width: 380px\) \{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(narrow).toContain('.yl-edfind__count')
    expect(narrow).not.toContain('.yl-edfind__more')
  })
})

describe('a one-line code block', () => {
  it('keeps the room for Copy outside the text that scrolls', () => {
    expect(rule(code, '.yl-md__code[data-one] pre')).toMatch(/margin-right:/)
    expect(rule(code, '.yl-md__code[data-one] pre')).toMatch(/padding:\s*9px 0 9px 15px/)
  })

  it('covers the line where Wrap and Download come over it', () => {
    const bar = rule(code, '.yl-md__code[data-one]:is(:hover, :focus-within) > .f-code-bar')
    expect(bar).toMatch(/background:\s*inherit/)
    // Each group of lines is a layer of its own, drawn over the bar unless the bar is raised.
    expect(rule(code, '.f-code-g')).toMatch(/contain:[^;]*paint/)
    expect(bar).toMatch(/z-index:\s*1/)
    expect(rule(code, '.yl-md__code[data-one]')).toMatch(/isolation:\s*isolate/)
  })
})

describe('the quiet words on a pull request’s card', () => {
  it('are in the ink that can be read on its grey: the fainter one had 2.88:1 there', () => {
    expect(rule(desktop, '.yl-prd__where')).toMatch(/\bcolor:\s*var\(--nd-text-2\)/)
  })
})

describe('what an error says', () => {
  it('stays in its card, in its own lines, with its mark whole', () => {
    for (const text of [rule(chat, '.yl-turn__error'), rule(panel, '.yl-side__failed')]) {
      expect(text).toMatch(/overflow-wrap:\s*anywhere/)
      expect(text).toMatch(/white-space:\s*pre-line/)
      expect(text).toMatch(/max-height:/)
      expect(text).toMatch(/overflow-y:\s*auto/)
    }
    expect(rule(chat, '.yl-note')).toMatch(/overflow-wrap:\s*anywhere/)
    expect(rule(chat, ".yl-turn[data-state='failed'] > svg")).toMatch(/flex:\s*none/)
  })
})

describe('a long name', () => {
  it('ends in an ellipsis inside its chip: a sent file’s, a branch’s', () => {
    for (const name of [rule(chat, '.yl-msg__name'), rule(desktop, '.yl-prd__name')]) {
      expect(name).toMatch(/min-width:\s*0/)
      expect(name).toMatch(/overflow:\s*hidden/)
      expect(name).toMatch(/text-overflow:\s*ellipsis/)
    }
    expect(rule(chat, '.yl-msg__chip')).toMatch(/max-width:\s*calc\(100% - 2px\)/)
  })

  it('gives way in Changes, so the change bar and the letter stay in the row', () => {
    expect(rule(panel, '.yl-chg__name')).toMatch(/flex:\s*0 1 auto/)
    expect(rule(panel, '.yl-chg__name')).toMatch(/min-width:\s*0/)
    expect(rule(panel, '.yl-chg__end')).toMatch(/flex:\s*none/)
  })
})

describe('text that swaps letter by letter', () => {
  it('takes its pace from the box, which caps it for a long text', () => {
    for (const css of [desktop, read('swap-text.css')]) {
      expect(css).not.toMatch(/var\(--i\) \* 22ms/)
      expect(css.match(/var\(--i\) \* var\(--yl-swap-step, 22ms\)/g)).toHaveLength(2)
    }
  })
})

describe('the breathing logo of a working agent', () => {
  it('moves in steps while the window is not in use: each picture costs the whole window', () => {
    expect(rule(desktop, 'html[data-away] .yl-working')).toMatch(
      /animation-timing-function:\s*steps\(10\)/,
    )
  })
})
