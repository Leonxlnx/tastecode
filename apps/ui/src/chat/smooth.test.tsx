// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { ChatItem } from '@yolren/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRevealClock, REVEAL_PENDING_ATTRIBUTE, replaceRevealClock } from './reveal-clock'
import { fakeRevealEnvironment, visibleText } from './reveal-clock.fixture'

// React's act() outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Markdown as React draws it, small: a blank line starts a paragraph, `code` becomes a chip, so
// a closing backtick changes the paragraph's nodes the way a closing bold or link does.
vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => (
    <div className="yl-md">
      {text.split('\n\n').map((paragraph, p) => (
        <p key={p}>
          {paragraph
            .split(/(`[^`]+`)/)
            .map((part, i) =>
              part.startsWith('`') && part.endsWith('`') && part.length > 1 ? (
                <code key={i}>{part.slice(1, -1)}</code>
              ) : (
                part
              ),
            )}
        </p>
      ))}
    </div>
  ),
}))

const { SayRow } = await import('./smooth')

type Said = Extract<ChatItem, { kind: 'text' }>
let fake = fakeRevealEnvironment()
let root: Root | null = null
let box: HTMLDivElement

const row = () => box.querySelector<HTMLElement>('.yl-say')!
const shown = () => visibleText(row(), fake.ranges())
const draw = (text: string, live = true) =>
  act(() =>
    root!.render(<SayRow item={{ id: 'x1', kind: 'text', text, live } as Said} chat="c1" />),
  )
const frames = (count: number, dt = 16) => {
  for (let i = 0; i < count; i++) act(() => fake.frame(dt))
}

beforeEach(() => {
  fake = fakeRevealEnvironment()
  replaceRevealClock(createRevealClock(fake.env))
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
})

afterEach(async () => {
  await act(() => root?.unmount())
  root = null
  box.remove()
  replaceRevealClock(undefined)
})

const prose = 'The handler records the event before it charges the card again, and says so. '

describe('a text row while its answer arrives', () => {
  it('shows a finished answer whole, with nothing veiled', async () => {
    await draw(prose, false)
    expect(row().textContent).toBe(prose)
    expect(fake.ranges()).toHaveLength(0)
  })

  it('shows what was there when it was drawn, and lets what comes after out over frames', async () => {
    await draw('Already here. ')
    expect(shown()).toBe('Already here. ')
    await draw('Already here. ' + prose)
    // All of it is laid out at once; the new part is veiled.
    expect(row().textContent).toBe('Already here. ' + prose)
    expect(shown()).toBe('Already here. ')
    const seen: number[] = []
    for (let i = 0; i < 40 && shown().length < row().textContent!.length; i++) {
      frames(1)
      seen.push(shown().length)
    }
    expect(shown()).toBe('Already here. ' + prose)
    // Over several frames, every one moving forward, none taking most of it at once.
    expect(seen.length).toBeGreaterThan(4)
    const steps = seen.map((n, i) => n - (seen[i - 1] ?? 14))
    expect(Math.min(...steps.slice(1, -1))).toBeGreaterThanOrEqual(0)
    expect(Math.max(...steps)).toBeLessThan(prose.length / 2)
  })

  it('finds its place again when React draws the text it stands in anew', async () => {
    await draw('')
    let text = ''
    for (const piece of [
      'Run ',
      '`pnpm',
      ' test`',
      ' and then ',
      '`pnpm build`',
      ' to check it.',
    ]) {
      text += piece
      await draw(text)
      frames(3)
    }
    frames(60)
    expect(shown()).toBe('Run pnpm test and then pnpm build to check it.')
    expect(fake.ranges()).toHaveLength(0)
  })

  it('holds a code chip the veil has not reached, and lets it go with its first character', async () => {
    await draw('So ')
    await draw('So then run `pnpm test` now.')
    const chip = row().querySelector('code')!
    expect(chip.hasAttribute(REVEAL_PENDING_ATTRIBUTE)).toBe(true)
    for (let i = 0; i < 60 && chip.hasAttribute(REVEAL_PENDING_ATTRIBUTE); i++) frames(1)
    expect(chip.hasAttribute(REVEAL_PENDING_ATTRIBUTE)).toBe(false)
    expect(shown().length).toBeGreaterThan('So then run '.length)
    expect(shown().length).toBeLessThanOrEqual('So then run p'.length + 6)
  })

  it('does not hold a chip that is already shown', async () => {
    await draw('Use `npm` here. ')
    await draw('Use `npm` here. More words follow.')
    expect(row().querySelector('code')!.hasAttribute(REVEAL_PENDING_ATTRIBUTE)).toBe(false)
  })

  it('keeps the veil where it was when the row changes without being drawn again', async () => {
    await draw('So ')
    await draw('So ' + prose)
    frames(4)
    const before = shown()
    expect(before.length).toBeGreaterThan('So '.length)
    expect(before.length).toBeLessThan('So '.length + prose.length)
    // What a code block's painting does: the text node is replaced by an equal one.
    const paragraph = row().querySelector('p')!
    await act(async () => {
      paragraph.replaceChildren(document.createTextNode(paragraph.textContent!))
    })
    const veil = fake.ranges()[0]!
    expect(veil.startContainer.isConnected).toBe(true)
    expect(shown()).toBe(before)
    frames(60)
    expect(shown()).toBe('So ' + prose)
  })

  it('shows the first words at once when the row began with markup alone', async () => {
    // A heading's "## " draws nothing: the row holds no text yet.
    await draw('')
    await draw(prose)
    expect(shown()).toBe(prose)
    // What comes after them is paced again.
    await draw(prose + 'More words follow.')
    expect(shown()).toBe(prose)
    frames(60)
    expect(shown()).toBe(prose + 'More words follow.')
  })

  it('lets out paragraph after paragraph, counting only the ones that changed', async () => {
    await draw('')
    let text = ''
    for (let p = 0; p < 6; p++) {
      for (const piece of prose.match(/\S+\s*/g)!) {
        text += piece
        await draw(text)
        frames(1)
      }
      text += '\n\n'
    }
    await draw(text.trimEnd(), false)
    frames(80)
    expect(row().querySelectorAll('p')).toHaveLength(6)
    expect(shown()).toBe(prose.repeat(6).replace(/ $/, ''))
    expect(fake.ranges()).toHaveLength(0)
  })

  it('lets the last piece out over frames when it comes with the end', async () => {
    await draw('')
    await draw('First words. ')
    frames(30)
    await draw('First words. ' + prose, false)
    // Not all at once, though the answer ended in the same render.
    expect(shown().length).toBeLessThan(('First words. ' + prose).length)
    frames(30)
    expect(shown()).toBe('First words. ' + prose)
  })

  it('does not let new text out early when Markdown closing makes the count go down', async () => {
    await draw('')
    await draw('Run `pnpm test')
    frames(40)
    expect(shown()).toBe('Run `pnpm test')
    // The chip closes (two backticks fewer) and more words come in the same render.
    await draw('Run `pnpm test` and then the build, which takes a while.')
    expect(shown().length).toBeLessThanOrEqual('Run pnpm test'.length + 2)
    frames(60)
    expect(shown()).toBe('Run pnpm test and then the build, which takes a while.')
  })

  it('watches nothing and veils nothing when motion is not wanted', async () => {
    fake.setMotion(false)
    await draw('')
    await draw(prose)
    expect(shown()).toBe(prose)
    expect(fake.ranges()).toHaveLength(0)
  })

  it('starts over when an answer that ended goes live again', async () => {
    await draw('')
    await draw('Done here.', false)
    frames(30)
    expect(fake.ranges()).toHaveLength(0)
    await draw('Done here.')
    await draw('Done here. ' + prose)
    expect(shown()).toBe('Done here.')
    frames(60)
    expect(shown()).toBe('Done here. ' + prose)
  })

  it('shows text that does not carry on from what was there at once', async () => {
    await draw('')
    await draw('First words of an answer.')
    frames(1)
    await draw('Something else entirely.')
    expect(shown()).toBe('Something else entirely.')
  })

  it('lets the rest out soon after the answer ends, then nothing is veiled', async () => {
    await draw('')
    await draw(prose.repeat(3))
    frames(2)
    await draw(prose.repeat(3), false)
    frames(20)
    expect(shown()).toBe(prose.repeat(3))
    expect(fake.ranges()).toHaveLength(0)
  })
})
