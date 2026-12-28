// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  askFor,
  askToChangeThis,
  drawingIn,
  followsTime,
  pictureOf,
  ratioOf,
  withValues,
} from './drawing'

const NOW = new Date(2026, 11, 26, 9, 5, 30)
const svg = (inside = '<circle r="4"/>', open = 'viewBox="0 0 20 10"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${open}>${inside}</svg>`
const answer = (one: string) => `Here it is.\n\n\`\`\`svg\n${one}\n\`\`\`\n`

describe('what an agent is asked', () => {
  it('is the wish as it was written, with how it will be shown and what day it is', () => {
    const asked = askFor('a sleeping pixel cat', NOW)
    expect(asked).toContain('I want a sleeping pixel cat.')
    expect(asked).toContain('```svg')
    expect(asked).toContain('Today is 2026-12-26.')
  })

  it('has the drawing in it where another chat is to change it', () => {
    const asked = askToChangeThis(svg(), 'a cat', 'a hat on it', NOW)
    expect(asked).toContain(svg())
    expect(asked).toContain('I want a hat on it.')
  })
})

describe('the drawing in an answer', () => {
  it('is the last one in it, in a block of its own or bare', () => {
    const two = answer(svg('<g id="a"/>')) + answer(svg('<g id="b"/>'))
    expect(drawingIn(two).svg).toContain('id="b"')
    expect(drawingIn(`Look: ${svg()} Nice?`).svg).toContain('<circle')
  })

  it('needs no namespace written out, and takes its size from the page', () => {
    const { svg: taken } = drawingIn(answer('<svg width="40" height="20"><g/></svg>'))
    expect(taken).toContain('http://www.w3.org/2000/svg')
    expect(taken).toContain('viewBox="0 0 40 20"')
    expect(taken).not.toMatch(/\swidth=/)
  })

  it('has nothing in it that runs or leads away', () => {
    const { svg: taken } = drawingIn(answer(svg('<script>alert(1)</script><a href="#x"/><g/>')))
    expect(taken).not.toMatch(/<script|<a\b/)
    expect(taken).toMatch(/<g\b/)
  })

  it('says what is wrong with one that can’t be shown, for the agent to put right', () => {
    expect(drawingIn('I can’t draw.').problem).toMatch(/no svg/)
    expect(drawingIn('```svg\n<svg viewBox="0 0 1 1"><g>').problem).toMatch(/ends before/)
    expect(drawingIn(answer(svg('<g/>', ''))).problem).toMatch(/viewBox/)
    expect(drawingIn(answer(svg('<use href="https://x.example/a.svg"/>'))).problem).toMatch(/web/)
    expect(drawingIn(answer(svg('<g/>'.repeat(1600)))).problem).toMatch(/elements/)
    expect(drawingIn(answer(svg(`<path d="${'M0 0'.repeat(20_000)}"/>`))).problem).toMatch(/KB/)
  })
})

describe('what has no place there', () => {
  it('is told to the agent before it draws, with how to say no', () => {
    const asked = askFor('a cat', new Date())
    expect(asked).toMatch(/NO DRAWING/)
    expect(drawingIn('NO DRAWING')).toEqual({ refused: true })
    // Only said, not done: with a drawing in the answer it is the drawing that counts.
    expect(drawingIn(`Not "NO DRAWING": ${svg()}`).svg).toContain('<svg')
  })

  it('is not shown where it is written into the drawing', () => {
    const bad = [...'cbea']
      .map((one) => String.fromCharCode(((one.charCodeAt(0) - 97 + 13) % 26) + 97))
      .join('')
    expect(drawingIn(svg(`<text>${bad}</text>`)).problem).toBeTruthy()
    expect(drawingIn(svg('<text>ship it</text>')).svg).toContain('ship it')
  })
})

describe('how it is shown', () => {
  it('has the shape of its viewBox', () => {
    expect(ratioOf(svg())).toBe(2)
    expect(ratioOf('<svg/>')).toBe(1)
  })

  it('has the time and the days written in, and is drawn again only where that changes', () => {
    const said = withValues('{{hours}}:{{minutes}}:{{seconds}} {{days-to:2027-01-01}} {{who}}', NOW)
    expect(said).toBe('09:05:30 6 ')
    expect(withValues('{{days-to:2020-01-01}}', NOW)).toBe('0')
    expect(followsTime('{{ time }}')).toBe(true)
    expect(followsTime('{{seconds}} plain')).toBe(false)
  })

  it('has the app’s letters in it where it uses them, and only there', async () => {
    const inks = {
      ink: '#111',
      paper: '#fff',
      violet: '#75e',
      rose: '#c4a',
      blue: '#36d',
      'ink-2': '#222',
    }
    const says = svg('<text font-family="Mona Sans">{{time}}</text>')
    expect(await (await pictureOf(says, NOW, inks, false)).text()).toMatch(
      /@font-face\{font-family:"Mona Sans";[^}]*src:url\(data:font\/woff2;base64,/,
    )
    expect(await (await pictureOf(svg(), NOW, inks, false)).text()).not.toContain('@font-face')
  })

  it('wears the page’s colours and stands still without motion', async () => {
    const inks = {
      ink: '#111',
      paper: '#fff',
      violet: '#75e',
      rose: '#c4a',
      blue: '#36d',
      'ink-2': '#222',
    }
    const text = await (await pictureOf(svg(), NOW, inks, true)).text()
    expect(text).toContain('--ink:#111')
    expect(text).toContain('fill="currentColor"')
    expect(text).toContain('animation:none!important')
    expect(await (await pictureOf(svg(), NOW, inks, false)).text()).not.toContain('animation:none')
  })
})
