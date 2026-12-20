// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Settings' own pieces, plain: what is checked here is what the section does with them.
vi.mock('../../Settings', () => ({
  Heading: ({ title, children }: { title: string; children?: ReactNode }) => (
    <div data-heading={title}>{children}</div>
  ),
  Toggle: ({
    label,
    on,
    onChange,
  }: {
    label: string
    on: boolean
    onChange: (on: boolean) => void
  }) => <button role="switch" aria-label={label} aria-checked={on} onClick={() => onChange(!on)} />,
  Segments: ({
    label,
    value,
    options,
    onChange,
  }: {
    label: string
    value: string
    options: { id: string; label: string }[]
    onChange: (id: string) => void
  }) => (
    <div role="radiogroup" aria-label={label}>
      {options.map((one) => (
        <button
          key={one.id}
          role="radio"
          aria-checked={value === one.id}
          onClick={() => onChange(one.id)}
        >
          {one.label}
        </button>
      ))}
    </div>
  ),
}))
vi.mock('../../pages/SwapText', () => ({ SwapText: ({ text }: { text: string }) => <>{text}</> }))
// No field here: the canvas and its worker are DitherField's (DitherField.test.tsx).
vi.mock('./Backdrop', () => ({ Backdrop: () => null }))
// No picture drawn here either: its copy is picture.ts's (picture.test.ts).
vi.mock('./PictureBackdrop', () => ({ PictureBackdrop: () => null, usePictureUrl: () => null }))
// Each case imports a fresh copy of the section after vi.resetModules(), so it starts from its own
// stored config. Cold, the first of those imports also pays the transform of the section and its
// imports (2.3 s of the first case alone on a busy machine, 4-40 ms in the cases after it), and the
// first switch press pays the lazy Backdrop load; under a parallel whole-suite run that pushed the
// first case past its 5 s timeout. Loading both while the file is collected keeps that cost out of
// every timeout; each case still renders a module instance of its own.
import './Appearance'
import './Backdrop'

let page: HTMLDivElement
let root: Root

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

beforeEach(async () => {
  localStorage.clear()
  vi.resetModules()
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})

afterEach(() => {
  act(() => root.unmount())
  page.remove()
})

async function open() {
  const { Appearance } = await import('./Appearance')
  const config = await import('./config')
  await act(async () => root.render(<Appearance />))
  return config
}
const q = <T extends HTMLElement = HTMLElement>(sel: string) => page.querySelector<T>(sel)
const press = (el: HTMLElement | null) =>
  act(async () => {
    el?.click()
  })
const checkedPreset = () =>
  page.querySelector('.yl-bg__preset[aria-checked="true"] .yl-bg__preset-name')?.textContent ?? null
const named = (role: string, name: string) =>
  [...page.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find(
    (el) => el.getAttribute('aria-label') === name || el.textContent?.trim() === name,
  ) ?? null

describe('Settings › Appearance', () => {
  const animate = () => press(named('switch', 'Animated background'))

  it('starts on the gradient, which the animation replaces, and switching off is kept', async () => {
    const config = await open()
    expect(config.backdrop().source).toBe('gradient')
    expect(named('switch', 'Gradient background')?.getAttribute('aria-checked')).toBe('true')
    expect(named('switch', 'Animated background')?.getAttribute('aria-checked')).toBe('false')
    expect(q('.yl-bg__presets')).toBeNull()
    // Its three pictures, Logo first; a choice is kept.
    expect(config.backdrop().look).toBe('logo')
    await press(named('radio', 'From the corner'))
    expect(config.backdrop().look).toBe('corner')
    expect(localStorage.getItem('yolren.backdrop')).toContain('"look":"corner"')
    // One effect over it, with one strength; kept.
    expect(config.backdrop().effect).toBe('none')
    expect(q('input[aria-label="Strength"]')).toBeNull()
    await press(named('radio', 'Dither'))
    expect(config.backdrop().effect).toBe('dither')
    const strength = q<HTMLInputElement>('input[aria-label="Strength"]')!
    expect(strength.value).toBe('35')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        strength,
        '20',
      )
      strength.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(config.backdrop().effectAmount).toBe(20)
    await animate()
    expect(named('radiogroup', 'Gradient')).toBeNull()
    expect(named('radiogroup', 'Effect')).toBeNull()
    expect(config.backdrop().source).toBe('pattern')
    expect(named('switch', 'Gradient background')?.getAttribute('aria-checked')).toBe('false')
    expect(page.querySelectorAll('.yl-bg__preset')).toHaveLength(8)
    expect(checkedPreset()).toBe('Quiet')
    expect(named('radiogroup', 'Pattern')).not.toBeNull()
    await press(named('switch', 'Animated background'))
    expect(config.backdrop().source).toBe('off')
    expect(q('.yl-bg__presets')).toBeNull()
    expect(localStorage.getItem('yolren.backdrop')).toContain('"source":"off"')
  })

  it('takes a preset whole and shows it as the chosen one', async () => {
    const config = await open()
    await animate()
    const vivid = [...page.querySelectorAll<HTMLElement>('.yl-bg__preset')].find((el) =>
      el.textContent?.includes('Vivid'),
    )!
    await press(vivid)
    expect(config.presetOf(config.backdrop())?.id).toBe('vivid')
    expect(vivid.getAttribute('aria-checked')).toBe('true')
    // Changing one part makes it no preset at all.
    await press(named('radio', 'Tiles'))
    expect(config.backdrop().pattern).toBe('tiles')
    expect(config.presetOf(config.backdrop())).toBeUndefined()
    expect(vivid.getAttribute('aria-checked')).toBe('false')
  })

  it('steps numbers within their range, landing on the step grid from an odd value', async () => {
    const config = await open()
    await animate()
    // Streaks: amount 22.
    await press([...page.querySelectorAll<HTMLElement>('.yl-bg__preset')][1]!)
    expect(config.backdrop().amount).toBe(22)
    await press(q('[aria-label="More amount"]'))
    expect(config.backdrop().amount).toBe(25)
    await press(q('[aria-label="Less amount"]'))
    await press(q('[aria-label="Less amount"]'))
    expect(config.backdrop().amount).toBe(15)
    // Reach is at 100 here: no further.
    expect(q<HTMLButtonElement>('[aria-label="More reach"]')).toHaveProperty('disabled', true)
  })

  // The switch read on while an amount of 0 drew nothing.
  it('turns off when the amount reaches 0, and turning it on brings that strength back', async () => {
    const config = await open()
    await animate()
    const before = config.backdrop().amount
    expect(before).toBeGreaterThan(0)
    for (let step = 0; step < 30 && config.backdrop().source !== 'off'; step += 1)
      await press(q('[aria-label="Less amount"]'))
    expect(config.backdrop().source).toBe('off')
    expect(named('switch', 'Animated background')?.getAttribute('aria-checked')).toBe('false')
    // The last strength it drew with is kept.
    const kept = config.backdrop().amount
    expect(kept).toBeGreaterThan(0)
    await press(named('switch', 'Animated background'))
    expect(config.backdrop()).toMatchObject({ source: 'pattern', amount: kept })
    expect(named('switch', 'Animated background')?.getAttribute('aria-checked')).toBe('true')
  })

  it('reads off for an amount of 0 kept from before, and comes back at the default', async () => {
    localStorage.setItem('yolren.backdrop', JSON.stringify({ source: 'pattern', amount: 0 }))
    const config = await open()
    expect(named('switch', 'Animated background')?.getAttribute('aria-checked')).toBe('false')
    await press(named('switch', 'Animated background'))
    expect(config.backdrop()).toMatchObject({
      source: 'pattern',
      amount: config.DEFAULT_BACKDROP.amount,
    })
  })

  it('offers hue and saturation only for a custom colour, and the angle only for directional patterns', async () => {
    await open()
    await animate()
    expect(q('[aria-label="Hue"]')).toBeNull()
    await press(named('radio', 'Custom'))
    expect(q('[aria-label="Hue"]')).not.toBeNull()
    expect(q('[aria-label="Saturation"]')).not.toBeNull()
    expect(q('[aria-label="Angle"]')).not.toBeNull()
    await press(named('radio', 'Aurora'))
    expect(q('[aria-label="Angle"]')).toBeNull()
  })

  it('resets to the default, which is the gradient', async () => {
    const config = await open()
    await animate()
    await press(named('radio', 'Mint'))
    expect(checkedPreset()).toBeNull()
    await press(
      [...page.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent === 'Reset',
      )!,
    )
    expect(config.backdrop()).toEqual(config.DEFAULT_BACKDROP)
    expect(config.backdrop().source).toBe('gradient')
    expect(named('switch', 'Gradient background')?.getAttribute('aria-checked')).toBe('true')
    expect(q('.yl-bg__presets')).toBeNull()
    // The animation turned on again starts from Quiet.
    await animate()
    expect(checkedPreset()).toBe('Quiet')
  })
})

describe('Settings › Appearance › Picture', () => {
  const choose = (file: File) =>
    act(async () => {
      const input = q<HTMLInputElement>('input[type="file"]')!
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })

  it('is off by default, and turning it on turns the animation off', async () => {
    const config = await open()
    expect(named('switch', 'Picture background')?.getAttribute('aria-checked')).toBe('false')
    expect(q('input[aria-label="Blur"]')).toBeNull()
    await press(named('switch', 'Picture background'))
    expect(config.backdrop().source).toBe('picture')
    expect(named('switch', 'Gradient background')?.getAttribute('aria-checked')).toBe('false')
    expect(named('switch', 'Animated background')?.getAttribute('aria-checked')).toBe('false')
    expect(q('.yl-bg__presets')).toBeNull()
    expect(page.textContent).toContain('No picture yet')
    expect(q('input[aria-label="Blur"]')).not.toBeNull()
    // And the animation back turns the picture off.
    await press(named('switch', 'Animated background'))
    expect(config.backdrop().source).toBe('pattern')
    expect(named('switch', 'Picture background')?.getAttribute('aria-checked')).toBe('false')
  })

  it('offers only PNG, JPEG and WebP, and says why another file is refused', async () => {
    await open()
    await press(named('switch', 'Picture background'))
    expect(q<HTMLInputElement>('input[type="file"]')?.accept).toBe(
      'image/png,image/jpeg,image/webp',
    )
    await choose(new File(['<svg/>'], 'sky.svg', { type: 'image/svg+xml' }))
    expect(q('[role="alert"]')?.textContent).toBe('Choose a PNG, JPEG or WebP picture.')
    await choose(new File(['nope'], 'sky.png', { type: 'image/png' }))
    expect(q('[role="alert"]')?.textContent).toBe('That picture could not be opened.')
  })

  it('shows a kept picture with Change and Remove; Remove forgets it and turns it off', async () => {
    const picture = await import('./picture')
    picture.savePicture('data:image/png;base64,iVBORw0KGgo=')
    picture.setPictureLook({ amount: 40 })
    localStorage.setItem('yolren.backdrop', JSON.stringify({ source: 'picture' }))
    const config = await open()
    expect(page.textContent).toContain('Your picture')
    const button = (name: string) =>
      [...page.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === name)
    expect(button('Change…')).toBeDefined()
    const amount = q<HTMLInputElement>('input[aria-label="Amount"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(amount, '45')
      amount.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(picture.pictureLook().amount).toBe(45)
    await press(button('Remove')!)
    expect(picture.keptPicture()).toEqual({ known: true })
    expect(config.backdrop().source).toBe('off')
  })
})
