// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Visual } from './Visual'
import { places, timeLeft } from './VisualMix'
import { VisualAnswer } from './visualKit'
import { parseVisual, visualMarkdown, type Spec } from './visualSpec'

vi.mock('./store', () => ({ openLink: () => {} }))
vi.mock('../Tip', () => ({ Tip: () => null }))

const spec = (raw: unknown) => parseVisual(JSON.stringify(raw))
const rows = (n: number) => Array.from({ length: n }, (_, i) => [`Row ${i + 1}`, 'pass'])
const small = { type: 'checks', items: rows(2) } as Spec
const wide = { type: 'timeline', items: rows(2) } as Spec

describe('places', () => {
  it('leaves no hole, whatever the tiles are', () => {
    expect(places([small])).toEqual(['whole'])
    expect(places([small, small])).toEqual(['half', 'half'])
    expect(places([small, small, small])).toEqual(['tall', 'half', 'half'])
    expect(places([small, wide, small])).toEqual(['whole', 'whole', 'whole'])
    expect(places([small, small, wide])).toEqual(['half', 'half', 'whole'])
    for (let n = 1; n <= 6; n++) {
      const at = places(Array.from({ length: n }, () => small))
      expect(at).toHaveLength(n)
      const cells = { half: 1, whole: 2, tall: 2 }
      expect(at.reduce((sum, one) => sum + cells[one], 0) % 2, String(n)).toBe(0)
    }
  })

  it('gives a long one all of the width', () => {
    expect(places([{ type: 'checks', items: rows(9) } as Spec, small])).toEqual(['whole', 'whole'])
  })
})

describe('what is read', () => {
  it('leaves out a tile that cannot be drawn, and a mix in a mix', () => {
    const mix = spec({
      type: 'mix',
      items: [small, { type: 'sankey', items: [1] }, { type: 'mix', items: [small] }, 7, wide],
    })
    expect((mix!['items'] as Spec[]).map((one) => one.type)).toEqual(['checks', 'timeline'])
    expect(spec({ type: 'mix', items: [{ type: 'sankey' }] })).toBeNull()
    expect(spec({ type: 'mix', items: 'a' })).toBeNull()
  })

  it('has buttons once, short, and only where nothing else asks', () => {
    expect(spec({ ...small, do: ['Go', 'Go', '', 'x'.repeat(61), 'Later', 'a', 'b'] })?.do).toEqual(
      ['Go', 'Later', 'a'],
    )
    expect(spec({ ...small, do: 'Go' })?.do).toEqual(['Go'])
    expect(spec({ ...small, do: [] })).not.toHaveProperty('do')
    expect(spec({ type: 'choices', items: [['a']], do: ['Go'] })).not.toHaveProperty('do')
    const inner = spec({ type: 'mix', items: [{ ...small, do: ['Go'] }], do: ['Out'] })
    expect((inner!['items'] as Spec[])[0]).not.toHaveProperty('do')
    expect(inner?.do).toEqual(['Out'])
  })

  it('refuses a countdown to no time and a headline of nothing', () => {
    expect(spec({ type: 'countdown', until: 'soon' })).toBeNull()
    expect(spec({ type: 'headline', text: 'x' })).toBeNull()
  })

  it('is copied as words', () => {
    const mix = spec({
      type: 'mix',
      items: [
        { type: 'headline', head: 'Ready', text: 'Now' },
        { ...small, title: 'Checks' },
      ],
    })
    expect(visualMarkdown(mix!)).toBe(
      '**Ready**\n\nNow\n\n**Checks**\n\n- Row 1: passed\n- Row 2: passed',
    )
  })
})

describe('timeLeft', () => {
  it('says the two units that count', () => {
    const minute = 60_000
    expect(timeLeft(-1)).toBe('Now')
    expect(timeLeft(1)).toBe('1 min')
    expect(timeLeft(59 * minute)).toBe('59 min')
    expect(timeLeft(60 * minute)).toBe('1 h')
    expect(timeLeft((27 * 60 + 40) * minute)).toBe('27 h 40 min')
    expect(timeLeft(72 * 60 * minute)).toBe('3 days')
  })
})

describe('the buttons', () => {
  let page: HTMLDivElement
  let root: Root
  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })
  beforeEach(() => {
    page = document.createElement('div')
    document.body.append(page)
    root = createRoot(page)
  })
  afterEach(() => {
    act(() => root.unmount())
    page.remove()
    vi.useRealTimers()
  })
  const show = (raw: unknown, answer?: string) =>
    act(async () =>
      root.render(
        <VisualAnswer value={answer}>
          <Visual source={JSON.stringify(raw)} open={false} />
        </VisualAnswer>,
      ),
    )
  const all = () => [...page.querySelectorAll<HTMLButtonElement>('.yl-vis__do button')]

  it('say what they say for you, once', async () => {
    const heard: unknown[] = []
    page.addEventListener('yl-visual-reply', (e) => heard.push((e as CustomEvent).detail))
    await show({ ...small, do: ['Install it', 'Later'] })
    await act(async () => all()[0]!.click())
    expect(heard).toEqual([{ text: 'Install it' }])
    expect(all()).toHaveLength(0)
    expect(page.querySelector('.yl-vis__did')?.textContent).toBe('Install it')
  })

  it('leave the one you took, and nothing once you said something else', async () => {
    await show({ ...small, do: ['Install it', 'Later'] }, 'Later')
    expect(all()).toHaveLength(0)
    expect(page.querySelector('.yl-vis__did')?.textContent).toBe('Later')
    await show({ ...small, do: ['Install it', 'Later'] }, 'Wait, what is new?')
    expect(page.querySelector('.yl-vis__do')).toBeNull()
    expect(page.querySelector('.yl-vis__foot')?.childElementCount).toBe(0)
  })

  it('stand in the headline a mix starts with, else under it', async () => {
    const head = { type: 'headline', head: 'Ready' }
    await show({ type: 'mix', items: [head, small], do: ['Go'] })
    expect(page.querySelector('.yl-vis__tile[data-type="headline"] .yl-vis__do')).not.toBeNull()
    expect(page.querySelector('.yl-vis__foot')).toBeNull()
    await show({ type: 'mix', items: [small, head], do: ['Go'] })
    expect(page.querySelector('.yl-vis__tile .yl-vis__do')).toBeNull()
    expect(page.querySelector('.yl-vis__foot .yl-vis__do')).not.toBeNull()
  })

  it('a countdown runs down and ends', async () => {
    vi.useFakeTimers({ now: new Date('2027-01-02T23:58:30') })
    await show({ type: 'countdown', until: '2027-01-03T00:00', label: 'left' })
    const time = () => page.querySelector('[role="timer"]')!.textContent
    expect(time()).toBe('2 min')
    await act(async () => vi.advanceTimersByTime(45_000))
    expect(time()).toBe('1 min')
    await act(async () => vi.advanceTimersByTime(60_000))
    expect(time()).toBe('Now')
    expect(vi.getTimerCount()).toBe(0)
  })
})
