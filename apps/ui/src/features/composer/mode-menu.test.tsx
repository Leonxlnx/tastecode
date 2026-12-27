// @vitest-environment happy-dom
import { act, createRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChoiceMenu } from '../../ChoiceMenu'
import { PERMISSIONS } from '../../places'
import { shareOf, waitName, type Wait } from '../questions/wait'
import { WaitRing } from '../questions/WaitRing'
import { WaitRuler } from '../questions/WaitRuler'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {}, finish: () => {} })

const MODES = PERMISSIONS

/** The mode menu as Composer.tsx puts it together. */
function Menu({
  settled,
  picked,
}: {
  settled: (wait: Wait) => void
  picked: (id: string) => void
}) {
  const [on, setOn] = useState(true)
  const [wait, setWait] = useState<Wait>(5)
  return (
    <ChoiceMenu
      open
      fromKeys
      anchor={anchor}
      label="Mode"
      numbered
      width={288}
      choices={MODES.map((one) => ({
        id: one.id,
        label: one.label,
        icon: <one.icon />,
      }))}
      actions={[
        {
          id: 'questions',
          label: 'Ask me questions',
          icon: null,
          on,
          onSelect: () => setOn(!on),
          tune: {
            label: 'A question waits for you',
            value: waitName(wait),
            mark: <WaitRing share={shareOf(wait)} />,
            panel: (onLeave) => (
              <WaitRuler wait={wait} onChange={setWait} onSettle={settled} onLeave={onLeave} />
            ),
          },
        },
      ]}
      value="full"
      onPick={picked}
      onClose={() => {}}
    />
  )
}

const anchor = createRef<HTMLElement>()
let nd: HTMLElement
let root: Root
const settled = vi.fn()
const picked = vi.fn()

beforeEach(async () => {
  settled.mockClear()
  picked.mockClear()
  nd = document.createElement('div')
  nd.className = 'nd'
  const button = document.createElement('button')
  nd.append(button)
  document.body.append(nd)
  anchor.current = button
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Menu settled={settled} picked={picked} />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  nd.remove()
})

const press = (key: string, on: Element = nd.querySelector('.yl-cm')!) =>
  act(async () => void on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
const pill = () => nd.querySelector<HTMLButtonElement>('.f-wait-pill')!
const ruler = () => nd.querySelector<HTMLElement>('[role="slider"]')!
const field = () => nd.querySelector<HTMLInputElement>('.f-wait input')
const said = () => ruler().getAttribute('aria-valuetext')
/** How far the two wheels of the number have turned: tens, ones. */
const turned = () =>
  [...nd.querySelectorAll<HTMLElement>('.f-wheel')].map((wheel) =>
    Number(wheel.style.getPropertyValue('--f-wheel-at')),
  )
const fill = (text: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(field(), text)
    field()!.dispatchEvent(new Event('input', { bubbles: true }))
  })

describe('the Mode menu', () => {
  it('names each mode, without a word on what it does, and which key picks it', async () => {
    const rows = [...nd.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(rows.map((row) => row.querySelector('.yl-dd__label')?.textContent)).toEqual(
      MODES.map((one) => one.label),
    )
    expect(nd.querySelector('.yl-dd__detail')).toBeNull()
    // The chosen one has its check there instead.
    expect(rows.map((row) => row.querySelector('kbd')?.textContent)).toEqual([
      '1',
      '2',
      '3',
      undefined,
    ])
    await press('2')
    expect(picked).toHaveBeenCalledWith('auto')
  })

  it('has how long a question waits beside its switch, and unfolds it', async () => {
    expect(pill().getAttribute('aria-label')).toBe('A question waits for you: 5 min')
    expect(pill().getAttribute('aria-expanded')).toBe('false')
    await act(async () => pill().click())
    expect(pill().getAttribute('aria-expanded')).toBe('true')
    // The press was the pill's, not the switch's.
    expect(nd.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('true')
    await press('ArrowRight', ruler())
    expect(settled).toHaveBeenLastCalledWith(6)
    await press('End', ruler())
    expect(settled).toHaveBeenLastCalledWith(null)
    await press('Escape', ruler())
    expect(pill().getAttribute('aria-expanded')).toBe('false')
  })

  it('is reached with the arrow keys alone', async () => {
    // From the chosen mode, the last one, to the switch.
    await press('ArrowDown')
    await press('ArrowRight')
    expect(pill().getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(ruler())
  })

  it('takes typed minutes once the time is open, where a digit picks no mode', async () => {
    await act(async () => pill().click())
    expect(document.activeElement).toBe(ruler())
    await press('1', ruler())
    expect(picked).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field())
    expect(field()!.value).toBe('1')
    // The rest goes in the field, whose keys the menu doesn't hear.
    await press('2', field()!)
    expect(picked).not.toHaveBeenCalled()
    await fill('12')
    expect(said()).toBe('12 minutes')
    expect(settled).not.toHaveBeenCalled()
    await press('Enter', field()!)
    expect(settled.mock.calls).toEqual([[12]])
    expect(field()).toBeNull()
    expect(document.activeElement).toBe(ruler())
    expect(pill().getAttribute('aria-label')).toBe('A question waits for you: 12 min')
    // Between two marks: the arrow keys go to the one on that side.
    await press('ArrowLeft', ruler())
    expect(settled).toHaveBeenLastCalledWith(10)
  })

  it('takes no more than an hour, and nothing on Escape', async () => {
    await act(async () => pill().click())
    await act(async () => nd.querySelector<HTMLElement>('.f-wait__type')!.click())
    // The time from before stands there until something is typed.
    expect(field()!.value).toBe('')
    expect(nd.querySelector('.f-wheels[data-ghost]')).not.toBeNull()
    expect(turned()).toEqual([0, 5])
    await fill('7')
    await fill('75')
    expect(field()!.value).toBe('7')
    await press('Escape', field()!)
    expect(said()).toBe('5 minutes')
    expect(settled).not.toHaveBeenCalled()
    // Escape was the field's: the time is still open.
    expect(pill().getAttribute('aria-expanded')).toBe('true')
  })

  it('rolls the number up as the time grows, down as it shrinks, and not while it is typed', async () => {
    await act(async () => pill().click())
    const to = async (text: string) => {
      await act(async () => nd.querySelector<HTMLElement>('.f-wait__type')!.click())
      await fill(text)
      await press('Enter', field()!)
    }
    await to('9')
    // Typed: put there. Then on through nought to ten, not back to it, and the same way back.
    expect(turned()).toEqual([0, 9])
    await press('ArrowRight', ruler())
    await vi.waitFor(() => expect(turned()).toEqual([1, 10]))
    await press('ArrowLeft', ruler())
    await vi.waitFor(() => expect(turned()).toEqual([0, 9]))
    // A step in the field rolls as well.
    await act(async () => nd.querySelector<HTMLElement>('.f-wait__type')!.click())
    await press('ArrowUp', field()!)
    expect(field()!.value).toBe('10')
    expect(turned()).toEqual([1, 10])
  })

  it('keeps what was typed when the menu closes before Enter', async () => {
    await act(async () => pill().click())
    await press('4', ruler())
    await fill('45')
    await act(async () => root.render(null))
    expect(settled.mock.calls).toEqual([[45]])
  })

  it('keeps the time it was dragged to when the menu closes in mid drag', async () => {
    await act(async () => pill().click())
    ruler().setPointerCapture = () => {}
    const point = (type: string, clientX: number) =>
      act(
        async () =>
          void ruler().dispatchEvent(
            new PointerEvent(type, { bubbles: true, button: 0, clientX, pointerId: 1 }),
          ),
      )
    await point('pointerdown', 100)
    // Two marks to the left: two minutes more.
    await point('pointermove', 70)
    expect(settled).not.toHaveBeenCalled()
    await act(async () => root.render(null))
    expect(settled).toHaveBeenLastCalledWith(7)
  })

  it('puts the time away with the switch', async () => {
    await act(async () => pill().click())
    await act(async () => nd.querySelector<HTMLElement>('[role="switch"]')!.click())
    expect(pill().disabled).toBe(true)
    expect(pill().getAttribute('aria-expanded')).toBe('false')
  })
})
