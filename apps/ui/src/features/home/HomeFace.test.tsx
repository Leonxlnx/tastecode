// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Face = import('./face').Face

let root: Root
let host: HTMLElement

function prefersReducedMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

// A fresh module each time: "New chat has shown in this window" starts over.
async function fresh() {
  vi.resetModules()
  return import('./HomeFace')
}

async function mount(HomeFace: () => React.JSX.Element) {
  await act(async () => root.render(<HomeFace />))
  return host.querySelector<HTMLElement>('.f-home-line__text')!
}

/** The letters' file: there from the start, or when `arrive` says so, or never. */
function letters(there: boolean) {
  let arrive!: (faces: string[]) => void
  const coming = new Promise<string[]>((done) => (arrive = done))
  const fonts = { check: () => there, load: vi.fn(() => coming) }
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  return {
    fonts,
    arrive: () =>
      act(async () => {
        there = true
        arrive(['a face'])
        await coming
      }),
  }
}
const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))
const how = () => {
  const { wait, arrive, plain } = host.querySelector<HTMLElement>('.f-home-line__text')!.dataset
  return { wait: wait === 'true', arrive: arrive === 'true', plain: plain === 'true' }
}
const again = async (HomeFace: () => React.JSX.Element) => {
  await act(async () => root.unmount())
  root = createRoot(host)
  await mount(HomeFace)
}

const kept = (): Face => JSON.parse(localStorage.getItem('yolren.home.face')!)
const keep = (face: Partial<Face>) => localStorage.setItem('yolren.home.face', JSON.stringify(face))
const $ = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!
const click = (selector: string) => act(async () => $(selector).click())

// Its first load reads the whole page's files, which can take a busy machine longer than one test
// has: that test ran out, and every one after it with it.
beforeAll(async () => void (await fresh()), 60_000)

beforeEach(() => {
  localStorage.clear()
  prefersReducedMotion(false)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  Reflect.deleteProperty(document, 'fonts')
})

describe('the first time, with its letters', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))

  it('there: arrives at once', async () => {
    letters(true)
    const { HomeFace } = await fresh()
    await mount(HomeFace)
    expect(how()).toEqual({ wait: false, arrive: true, plain: false })
    // The limit has nothing left to say: it has arrived by then, in its own letters.
    await pass(3100)
    expect(how()).toEqual({ wait: false, arrive: false, plain: false })
  })

  it('there soon: waits for them, unseen, and then arrives in them', async () => {
    const file = letters(false)
    const { HomeFace } = await fresh()
    await mount(HomeFace)
    expect(file.fonts.load).toHaveBeenCalledWith(
      expect.stringMatching(/^500 expanded \d+px "Mona Sans Variable"$/),
      '0123456789:',
    )
    await pass(2000)
    expect(how()).toEqual({ wait: true, arrive: false, plain: false })
    await file.arrive()
    expect(how()).toEqual({ wait: false, arrive: true, plain: false })
  })

  it('late: arrives without them after the limit, and does not change when they come', async () => {
    const file = letters(false)
    const { HomeFace } = await fresh()
    await mount(HomeFace)
    await pass(2999)
    expect(how().wait).toBe(true)
    await pass(1)
    expect(how()).toEqual({ wait: false, arrive: true, plain: true })
    await file.arrive()
    expect(how()).toEqual({ wait: false, arrive: true, plain: true })
    // The next time the page opens they are there from the start.
    await again(HomeFace)
    expect(how()).toEqual({ wait: false, arrive: false, plain: false })
  })

  it('never: arrives without them, and is simply there without them after that', async () => {
    const { fonts } = letters(false)
    fonts.load.mockRejectedValue(new Error('no such file'))
    const { HomeFace } = await fresh()
    await mount(HomeFace)
    expect(how()).toEqual({ wait: false, arrive: true, plain: true })
    await again(HomeFace)
    expect(how()).toEqual({ wait: false, arrive: false, plain: true })
  })

  it('and without animations: simply there, and once they are there where they are not yet', async () => {
    prefersReducedMotion(true)
    letters(true)
    const now = await fresh()
    await mount(now.HomeFace)
    expect(how()).toEqual({ wait: false, arrive: false, plain: false })

    const file = letters(false)
    const { HomeFace } = await fresh()
    await again(HomeFace)
    expect(how().wait).toBe(true)
    await file.arrive()
    expect(how()).toEqual({ wait: false, arrive: false, plain: false })
  })

  it('leaves nothing of the arrival behind once it is over', async () => {
    letters(true)
    const { HomeFace } = await fresh()
    await mount(HomeFace)
    await pass(899)
    expect(how().arrive).toBe(true)
    await pass(1)
    expect(how()).toEqual({ wait: false, arrive: false, plain: false })
  })
})

describe('the clock', () => {
  beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 11, 26, 9, 59, 30) }))
  const turned = () =>
    [...host.querySelectorAll<HTMLElement>('.f-wheel')].map((one) =>
      Number(one.style.getPropertyValue('--f-wheel-at')),
    )

  it('is what stands there until another is chosen, with the day over it', async () => {
    keep({ hours24: true })
    const { HomeFace } = await fresh()
    await mount(HomeFace)
    expect($('.f-home-line').dataset.face).toBe('clock')
    expect($('.f-clock__day').textContent).toMatch(/Saturday.*December.*26|26.*December/)
    expect(turned().map((at) => at % 10)).toEqual([0, 9, 5, 9])
  })

  it('rolls up with the minute, on from nine to ten and never back', async () => {
    keep({ hours24: true })
    const { HomeFace } = await fresh()
    await mount(HomeFace)
    await pass(1000)
    const before = turned()
    await pass(30_000)
    const after = turned()
    expect(after.map((at) => at % 10)).toEqual([1, 0, 0, 0])
    expect(after.every((at, i) => at > before[i]!)).toBe(true)
  })

  it('has no nought before the hour on a twelve-hour clock', async () => {
    keep({ hours24: false, day: false })
    const { HomeFace } = await fresh()
    await mount(HomeFace)
    expect($('.f-clock__day').hasAttribute('data-off')).toBe(true)
    expect($('.f-face').hasAttribute('data-day')).toBe(false)
    expect($('.f-wheel').hasAttribute('data-gone')).toBe(true)
  })
})

// Measured by script behind the first-run sheet, nothing had a width: all digits stood on one another.
it('has the page itself make room for each digit, by what it says', async () => {
  keep({ hours24: true })
  const { HomeFace } = await fresh()
  await mount(HomeFace)
  const now = new Date()
  const time = [now.getHours(), now.getMinutes()]
    .map((one) => String(one).padStart(2, '0'))
    .join('')
  const places = [...host.querySelectorAll<HTMLElement>('.f-clock__place')]
  expect(places.map((one) => one.dataset['says']).join('')).toBe(time)
  expect(places.every((one) => !one.style.width)).toBe(true)
  expect(rule(/\.f-clock__place::before/)).toMatch(/content: attr\(data-says\)/)
})

describe('its editor', () => {
  const open = async (face: Partial<Face> = {}) => {
    keep(face)
    // The page around it: the box it stands in for, and that the page is the one shown.
    host.className = 'nd-body'
    host.setAttribute('data-on', '')
    const { HomeFace } = await fresh()
    await act(async () =>
      root.render(
        <>
          <HomeFace />
          <div className="yl-chat">
            <div className="yl-chat__field" tabIndex={0} />
          </div>
        </>,
      ),
    )
    await click('.f-home-line__text')
  }
  const isOpen = () => $('.f-home-edit').hasAttribute('data-open')
  const key = (name: string, on: EventTarget = document.activeElement!) =>
    act(async () => {
      on.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
    })
  const chips = () => [...host.querySelectorAll<HTMLInputElement>('.f-say input')]
  const says = () => chips().map((one) => one.value)
  const write = (words: string, nth = 0) =>
    act(async () => {
      const input = chips()[nth]!
      input.focus()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, words)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const press = (on: HTMLElement, type: string, detail: number) =>
    act(async () => {
      on.dispatchEvent(new MouseEvent(type, { detail, bubbles: true, cancelable: true }))
    })

  const tab = (name: string) => click(`[data-tab='${name}']`)
  /** What the face is given to wear, wherever that is written. */
  const worn = (name: string) =>
    [...host.querySelectorAll<HTMLElement>('.f-home-line__text, .f-home-line__text > .f-face')]
      .map((one) => one.style.getPropertyValue(name))
      .find(Boolean)

  it('opens from the keys, on the style that is chosen, and closes with Done', async () => {
    await open()
    expect(isOpen()).toBe(true)
    expect((document.activeElement as HTMLElement).dataset.look).toBe('clock')
    await click('.f-home-edit__done')
    expect(isOpen()).toBe(false)
    expect($('.f-home-edit').hasAttribute('inert')).toBe(true)
  })

  it('opens with a double click on the face or over the box, not with a single one', async () => {
    const { HomeFace } = await fresh()
    await mount(HomeFace)
    expect($('.f-home-line__hint').textContent).toContain('Double-click to edit')
    await press($('.f-home-line__text'), 'click', 1)
    expect(host.querySelector('.f-home-edit')).toBeNull()
    await press($('.f-home-line'), 'dblclick', 2)
    expect(isOpen()).toBe(true)
    // Whoever has found it is not told again.
    await click('.f-home-edit__done')
    expect($('.f-home-line__hint').textContent).not.toContain('Double-click')
  })

  it('shows and keeps each choice at once', async () => {
    await open()
    await click("[data-look='braces']")
    expect($('.f-home-line').dataset.face).toBe('braces')
    expect($('.f-braces__words').textContent).toBe('ship it')
    await tab('colour')
    await click(".f-ink[data-colour='violet']")
    expect(worn('--f-home-ink')).toBe('var(--f-violet)')
    expect(kept()).toMatchObject({ face: 'braces', colour: 'violet' })
  })

  it('has every hue there is, one or two of them, and lets the letters run out or not', async () => {
    await open()
    await tab('colour')
    $('.f-ink[data-colour="ink"]').focus()
    await key('ArrowLeft')
    // Round the end is the person's own.
    expect(kept().colour).toBe('own')
    $('.f-hues__knob').focus()
    await key('ArrowRight')
    const [hue] = kept().hues
    expect(hue).toBe(290)
    await click('.f-colours__row:last-child .f-toggle')
    expect(kept().hues).toHaveLength(2)
    expect(kept().hues[0]).toBe(hue)
    expect(worn('--f-home-ink')).not.toBe(worn('--f-home-ink-to'))
    expect(worn('--f-face-fade')).toBe('1')
    await click('.f-colours__row:first-child .f-toggle')
    expect(worn('--f-face-fade')).toBe('0')
  })

  it('goes through what can be changed with the arrow keys, past what a face has nothing of', async () => {
    await open({ face: 'none' })
    expect($("[data-tab='colour']").hasAttribute('inert')).toBe(true)
    $("[data-tab='style']").focus()
    await key('ArrowRight')
    expect($("[data-tab='make']").getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe($("[data-tab='make']"))
    // What goes is a picture of itself: out of the keys' and the readers' way.
    expect($("[data-panel='style']").hasAttribute('inert')).toBe(true)
  })

  it('goes through the styles with the arrow keys, around the end', async () => {
    await open()
    await key('ArrowRight')
    expect(kept().face).toBe('dots')
    await key('ArrowDown')
    expect(kept().face).toBe('braces')
    await key('ArrowUp')
    await key('ArrowLeft')
    expect(kept().face).toBe('clock')
    await key('ArrowLeft')
    expect(kept().face).toBe('none')
  })

  it('changes the letters’ width and weight on the pad, by keys too, and never past its edge', async () => {
    await open({ width: 124, weight: 880 })
    await tab('letters')
    $('.f-pad').focus()
    await key('ArrowRight')
    await key('ArrowUp')
    expect(kept()).toMatchObject({ width: 125, weight: 900 })
    expect($('.f-face').style.getPropertyValue('--f-face-width')).toBe('125%')
    expect($('.f-pad').getAttribute('aria-valuetext')).toBe('Width 125 percent, weight 900')
  })

  it('says the phrase being written, each in a chip of its own', async () => {
    await open({ face: 'braces' })
    await tab('own')
    expect(says()).toEqual(['ship it', 'fix a bug', 'try an idea', 'clean it up', 'start fresh'])
    await write('make it nice', 1)
    expect($('.f-braces__words').lastChild!.textContent).toBe('make it nice')
    expect(kept().words[1]).toBe('make it nice')
    // Enter goes on to a new one after it.
    await key('Enter')
    expect(document.activeElement).toBe(chips()[2])
    await write('hello', 2)
    expect(says().slice(0, 4)).toEqual(['ship it', 'make it nice', 'hello', 'try an idea'])
  })

  it('takes a list with commas apart, and has its own phrases again without any', async () => {
    await open({ face: 'braces', words: ['one'] })
    await tab('own')
    await write('make it nice, hello')
    expect(says()).toEqual(['make it nice', 'hello'])
    expect(kept().words).toEqual(['make it nice', 'hello'])
    await click('.f-say button')
    expect(kept().words).toEqual(['hello'])
    await click('.f-say button')
    expect(kept().words).toEqual([])
    expect(says()[0]).toBe('ship it')
  })

  it('says no word that has no place there, but leaves it to be written over', async () => {
    await open({ face: 'braces', words: ['one', 'two'] })
    await tab('own')
    // Turned by 13 letters, as the list itself (words-clean.ts).
    const bad = [...'shpx']
      .map((one) => String.fromCharCode(((one.charCodeAt(0) - 97 + 13) % 26) + 97))
      .join('')
    await write(`${bad} it`)
    expect(says()).toEqual([`${bad} it`, 'two'])
    expect(kept().words).toEqual(['two'])
    expect($('.f-say').hasAttribute('data-no')).toBe(true)
    expect($('.f-says__note').textContent).toMatch(/stays off/)
    // Out of the phrase first, and out of the editor with the next.
    await key('Escape')
    expect(isOpen()).toBe(true)
    await key('Escape')
    expect(isOpen()).toBe(false)
  })

  it('offers Reset only where something was changed, and stays on the style', async () => {
    await open({ face: 'dots' })
    const reset = () => $<HTMLButtonElement>('.f-home-edit__reset')
    expect(reset().hasAttribute('inert')).toBe(true)
    await tab('colour')
    await click(".f-ink[data-colour='rose']")
    expect(reset().hasAttribute('inert')).toBe(false)
    await click('.f-home-edit__reset')
    expect(kept()).toMatchObject({ face: 'dots', colour: 'ink' })
    expect(reset().hasAttribute('inert')).toBe(true)
  })

  it('closes with Escape, but leaves the key to what is over it and to other pages', async () => {
    await open()
    const search = document.body.appendChild(document.createElement('input'))
    search.focus()
    await key('Escape')
    expect(isOpen()).toBe(true)
    search.blur()
    host.removeAttribute('data-on')
    await key('Escape', document.body)
    expect(isOpen()).toBe(true)
    host.setAttribute('data-on', '')
    await key('Escape', document.body)
    expect(isOpen()).toBe(false)
  })

  it('closes with a press elsewhere, and gives the caret back to the box', async () => {
    await open()
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      await new Promise((done) => requestAnimationFrame(done))
    })
    expect(isOpen()).toBe(false)
    expect(document.activeElement).toBe($('.yl-chat__field'))
  })

  // What was half written about one stood in the other's field, and would have been asked of it.
  it('keeps what is to change about a drawing with that drawing', async () => {
    const drawn = (id: string) => ({ id, wish: `a ${id}`, svg: '<svg/>', chat: id, state: 'done' })
    localStorage.setItem('yolren.home.drawings', JSON.stringify([drawn('cat'), drawn('sun')]))
    await open({ face: 'drawn', drawing: 'cat' })
    const field = () => $<HTMLTextAreaElement>('.f-panel:not([inert]) .f-wish textarea')
    await tab('own')
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      set.call(field(), 'it with a hat')
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await tab('style')
    await click("[data-look='sun']")
    await tab('own')
    expect(field().value).toBe('')
    await tab('style')
    await click("[data-look='cat']")
    await tab('own')
    expect(field().value).toBe('it with a hat')
  })

  it('stays within reach with no face at all', async () => {
    await open({ face: 'none' })
    expect(host.querySelector('.f-face > *')).toBeNull()
    await click("[data-look='clock']")
    expect(host.querySelector('.f-clock')).not.toBeNull()
  })
})

describe('the words', () => {
  beforeEach(() => void vi.useFakeTimers())

  it('go on to the next by themselves, but not while someone writes in the box', async () => {
    keep({ face: 'braces', words: ['one', 'two'] })
    host.className = 'nd-body'
    host.setAttribute('data-on', '')
    const { HomeFace } = await fresh()
    await act(async () =>
      root.render(
        <>
          <HomeFace />
          <div className="yl-chat__field" />
        </>,
      ),
    )
    await pass(1000)
    const said = () => $('.f-braces__words').lastChild!.textContent
    expect(said()).toBe('one')
    await pass(9000)
    expect(said()).toBe('two')
    $('.yl-chat__field').textContent = 'a prompt'
    await pass(9000)
    expect(said()).toBe('two')
  })
})

// happy-dom lays nothing out and runs no container queries, so these read the rules themselves.
const css = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../../styles/features/home.css'),
  'utf8',
)
const rule = (selector: RegExp) =>
  css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

const PAGE = '.nd-body:has(> .f-home-line):not(:has(> .f-agentset-welcome))'
const plain = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
const page = (rest: string) => plain.split(`${PAGE}${rest} { `)[1]?.split('}')[0] ?? ''

// Letters whose ink is their background, and all under a mask, are painted in their box only. How
// far the font's own go, in em, is measured over every width and weight it has.
describe('its letters are whole', () => {
  const em = (text: string, name: string) =>
    Number(new RegExp(`(?:^|[\\s;{])${name}:\\s*(-?[\\d.]+)em`).exec(text)?.[1])
  /** What a "j" and an "Î" reach past their place. */
  const BESIDE = 0.1
  /** An "Å" over the line the letters stand on, and a "Ç" under it. */
  const [OVER, UNDER] = [1.02, 0.27]
  /** That line in a line box: the font's own ascent and descent, in the middle of it. */
  const baseline = (line: number) => (line - (1.09 + 0.32)) / 2 + 1.09

  // The user circled it: the lower dot of the colon had no foot.
  it('has the colon in all of its line, not in the shorter row of the digits', () => {
    const time = rule(/\n\.f-clock__time/)
    const colon = rule(/\n\.f-clock__colon/)
    const line = em(time, 'line-height')
    const raised = Number(/margin:\s*-([\d.]+)em/.exec(colon)?.[1])
    const stretched = !/align-self:\s*(?:start|flex-start|baseline|end)/.test(colon)
    const tall = stretched ? em(time, 'height') + raised : line
    // The dots go 0.016 em under the line they stand on.
    expect(tall).toBeGreaterThan(baseline(line) + 0.016)
  })

  it('has room beside a letter for what is wider than its place, and takes none for it', () => {
    const beside = rule(/\n\.f-clock__colon,\n\.f-letter/)
    expect(em(beside, '--beside')).toBeGreaterThan(BESIDE)
    expect(beside).toMatch(/padding-inline: var\(--beside\);/)
    expect(beside).toMatch(/margin-inline: calc\(-1 \* var\(--beside\)\);/)
    // Between the braces the first and the last one are clear of the soft edge, too.
    const words = rule(/\n\.f-braces__words/)
    expect(Number(/padding:\s*0 ([\d.]+)em/.exec(words)?.[1])).toBeGreaterThan(BESIDE)
  })

  it('has the mask go on under the dots, as far as those of a "g" hang down', () => {
    expect(rule(/\n\.f-face/)).not.toMatch(/no-clip/)
    expect(em(rule(/\n\.f-face\[data-face='dots'\]/), '--f-home-under')).toBeGreaterThanOrEqual(
      -em(rule(/\n\.f-dots/), 'margin-bottom'),
    )
  })

  it('has rows of dots for the highest letter and for the lowest one', () => {
    const source = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'DotsFace.tsx'),
      'utf8',
    )
    const value = (name: string) =>
      Number(new RegExp(`const ${name} = ([\\d.]+)`).exec(source)?.[1])
    const [pitch, rows, under] = [value('PITCH'), value('ROWS'), value('ROWS_UNDER')]
    expect((rows - under) * pitch).toBeGreaterThan(OVER)
    expect(under * pitch).toBeGreaterThan(UNDER)
  })
})

describe('where it stands', () => {
  it('is not shown while the first-run sheet is up, and the page keeps its own layout then', () => {
    expect(plain).toContain('.nd-body:has(> .f-agentset-welcome) > .f-home-line { display: none; }')
    // Every rule that lays the page out says "with the face, and without the sheet".
    expect(plain).not.toMatch(/\.nd-body:has\(> \.f-home-line\) \{/)
  })

  // The user: "why is it not centered (chatbox)". The two were in the middle as a pair.
  it('has the box in the middle whatever the face, and the box grows downwards from there', () => {
    // The room over the box is reckoned without the face and without the box's own height.
    const room = rule(/\n\.f-home-line,\n\.f-home-edit/).replace(/\s+/g, ' ')
    expect(room).toContain('--f-home-free: calc(100cqh - var(--f-home-gap) - var(--f-home-box))')
    expect(room).toContain(
      '--f-home-centred: calc((100cqh - var(--f-home-box)) / 2 - var(--f-home-gap))',
    )
    expect(room).toContain(
      '--f-home-room: max(var(--f-home-centred), min(72px, var(--f-home-free)))',
    )
    expect(css).toContain('height: calc(var(--f-home-room) + var(--f-home-gap));')
    expect(page('')).toMatch(/container: f-home \/ size/)
    // That room gives way only once the box has none left below.
    expect(page('')).toMatch(/grid-template-rows: minmax\(0, auto\) auto minmax\(0, 1fr\)/)
    expect(page('')).toMatch(/padding-block: 24px;/)
    expect(page(' > :is(.yl-chat, .f-home-edit)')).toMatch(/grid-row: 2/)
  })

  it('has the box’s note under the box, with room of its own, not between it and the face', () => {
    expect(page(' > .yl-chat .yl-chat__note')).toMatch(/top: calc\(100% \+ 14px\); bottom: auto/)
    expect(page(':has(.yl-chat__note)')).toMatch(/minmax\(32px, 1fr\)/)
  })

  it('is left out only where the box alone fills the page', () => {
    expect(plain).toMatch(/@container f-home \(height < 216px\) \{ \.f-home-line \{ display: none/)
  })

  it('is written in its own font from the first paint: never in another one first', () => {
    expect(rule(/@font-face/)).toMatch(/font-display:\s*block/)
    expect(rule(/@font-face/)).toMatch(/mona-sans-latin-wdth-normal\.woff2/)
  })

  it('gets smaller than its least size before a long line loses its ends in a narrow page', () => {
    expect(plain).toContain(
      '--f-home-size: max( min(26px, (100cqw - 8px) / var(--f-face-wide)), var(--f-home-low)',
    )
  })

  it('has colors that follow the look, none of them chosen by a theme for the page alone', () => {
    const own = rule(/\n\.f-home-line__text/)
    for (const name of ['text', 'faint'])
      expect(own).toMatch(
        new RegExp(
          `light-dark\\(var\\(--th-${name}-light, #\\w+\\), var\\(--th-${name}-dark, #\\w+\\)\\)`,
        ),
      )
    expect(own).not.toMatch(/--th-(text|text-faint)[,)]/)
  })

  it('arrives by opacity and transform only, within 900 ms, and not under reduced motion', () => {
    const frames = css.match(/@keyframes f-home-line-in\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(frames).toMatch(/opacity/)
    expect(frames.replace(/opacity|transform|from|translateY\([^)]*\)|[\s{}:;0-9.]/g, '')).toBe('')
    expect(Number(plain.match(/f-home-line-in (\d+)ms/)?.[1])).toBeLessThanOrEqual(900)
    const [, first, each] = plain.match(/calc\((\d+)ms \+ var\(--at\) \* (\d+)ms\)/) ?? []
    expect(Number(first) + 3 * Number(each)).toBeLessThanOrEqual(900)
    expect(plain).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{ \.f-face, [^{}]*\.f-home-line__text\[data-arrive\] > \.f-face \{ animation: none/,
    )
  })
})
