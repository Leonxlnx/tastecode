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
vi.mock('./Backdrop', () => ({
  Backdrop: ({ config }: { config?: { colour: string } }) => <i data-colour={config?.colour} />,
}))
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
  const choose = (name: string) => press(named('radio', name))
  const checked = (group: string) =>
    named('radiogroup', group)?.querySelector('[aria-checked="true"]')?.textContent ?? null
  const setSlider = (label: string, value: number) =>
    act(async () => {
      const input = q<HTMLInputElement>(`input[aria-label="${label}"]`)!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        String(value),
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })

  it('shows every background as a small picture of itself; one press or an arrow key chooses', async () => {
    const config = await open()
    const { setThemeChoice } = await import('../../theme')
    const tiles = () => [
      ...page.querySelectorAll<HTMLElement>('[aria-label="Background"] .yl-bg__look'),
    ]
    expect(tiles().map((t) => t.textContent)).toEqual([
      'Clouds',
      'Dunes',
      'Horizon',
      'Syntax',
      'Gradient',
      'Pattern',
      'Picture',
      'Off',
    ])
    expect(checked('Background')).toBe('Clouds')
    const shown = () => tiles().map((t) => t.querySelector('img')?.getAttribute('src'))
    await act(async () => setThemeChoice('dark'))
    expect(shown().slice(0, 6)).toEqual(
      ['clouds', 'dunes', 'horizon', 'syntax', 'gradient', 'pattern'].map((name) =>
        expect.stringContaining(`${name}-dark-small`),
      ),
    )
    // Off is said by a mark, not by an empty frame.
    expect(tiles()[7]!.querySelector('svg')).not.toBeNull()
    await act(async () => setThemeChoice('light'))
    expect(shown()[1]).toContain('dunes-light-small')
    await choose('Dunes')
    expect(config.backdrop()).toMatchObject({ source: 'scene', scene: 'dunes' })
    const arrow = (key: string) =>
      act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      })
    // Nothing is laid out here: four in a row, as on a page with room.
    for (const [at, tile] of tiles().entries())
      Object.defineProperty(tile, 'offsetTop', { value: Math.floor(at / 4) * 120 })
    tiles()[1]!.focus()
    await arrow('ArrowRight')
    expect(config.backdrop().scene).toBe('horizon')
    expect(document.activeElement?.textContent).toBe('Horizon')
    await arrow('ArrowDown')
    expect(config.backdrop().source).toBe('picture')
    await arrow('ArrowUp')
    // A picture of the app's has its two switches and nothing to tune.
    expect(checked('Background')).toBe('Horizon')
    expect(named('radiogroup', 'Effect')).toBeNull()
    expect(named('radiogroup', 'Position')).toBeNull()
    await press(named('switch', 'Motion')!)
    await press(named('switch', 'Behind chats')!)
    expect(config.backdrop()).toMatchObject({ still: true, behindChats: true })
  })

  it('shows the page in small over the chosen background, and fades it to the next one', async () => {
    await open()
    const names = () =>
      [...page.querySelectorAll<HTMLElement>('.yl-bg__preview .yl-backdrop-layer')].map(
        (el) => el.dataset['scene'] ?? el.dataset['kind'],
      )
    expect(names()).toEqual(['clouds'])
    await choose('Syntax')
    expect(names()).toEqual(['clouds', 'syntax'])
    expect(page.querySelector('.yl-bg__preview canvas')).toBeNull()
  })

  it('shows the pattern in the colour chosen for it, also while another background is on', async () => {
    await open()
    const tile = () => named('radio', 'Pattern')!
    const colour = () => tile().querySelector<HTMLElement>('[data-colour]')?.dataset['colour']
    await choose('Pattern')
    expect(tile().querySelector('img')?.getAttribute('src')).toContain('pattern-')
    await choose('Mint')
    expect(tile().querySelector('img')).toBeNull()
    expect(colour()).toBe('mint')
    await choose('Dunes')
    expect(colour()).toBe('mint')
    await choose('Pattern')
    await choose('Ember')
    expect(tile().querySelector('img')).not.toBeNull()
  })

  it('uses the default even with the retired layout saved', async () => {
    localStorage.setItem('yolren.home', 'bands')
    localStorage.setItem('yolren.backdrop', JSON.stringify({ source: 'bands' }))
    const config = await open()
    expect(config.backdrop()).toEqual(config.DEFAULT_BACKDROP)
    expect(checked('Background')).toBe('Clouds')
    expect(named('radiogroup', 'New chat page')).toBeNull()
    await press(named('switch', 'Behind chats'))
    expect(config.backdrop().behindChats).toBe(true)
  })

  it('keeps the saved background when switching from Quiet', async () => {
    localStorage.setItem('yolren.home', 'quiet')
    localStorage.setItem('yolren.backdrop', JSON.stringify({ source: 'off' }))
    await open()
    expect(checked('Background')).toBe('Off')
  })

  it('offers the gradient with its position, one effect and Motion', async () => {
    const config = await open()
    await choose('Gradient')
    expect(config.backdrop().source).toBe('gradient')
    expect(checked('Position')).toBe('Left')
    expect(q('.yl-bg__presets')).toBeNull()
    await choose('Low')
    expect(config.backdrop().look).toBe('horizon')
    expect(localStorage.getItem('yolren.backdrop')).toContain('"look":"horizon"')
    // The gradient lives unless Motion is off; Drift is a picture's effect only.
    expect(named('switch', 'Motion')?.getAttribute('aria-checked')).toBe('true')
    expect(named('radio', 'Drift')).toBeNull()
    // One effect, with one strength.
    expect(checked('Effect')).toBe('None')
    expect(q('input[aria-label="Effect amount"]')).toBeNull()
    await choose('Dither')
    expect(config.backdrop().effect).toBe('dither')
    expect(q<HTMLInputElement>('input[aria-label="Effect amount"]')?.value).toBe('60')
    await setSlider('Effect amount', 20)
    expect(config.backdrop().effectAmount).toBe(20)
    // The animation instead: its own choices, no gradient look and no effect.
    await choose('Pattern')
    expect(config.backdrop().source).toBe('pattern')
    expect(named('radiogroup', 'Position')).toBeNull()
    expect(named('radiogroup', 'Effect')).toBeNull()
    expect(page.querySelectorAll('.yl-bg__preset')).toHaveLength(config.BACKDROP_PRESETS.length)
    expect(checkedPreset()).toBe('Quiet')
    await choose('Off')
    expect(config.backdrop().source).toBe('off')
    expect(q('.yl-bg__presets')).toBeNull()
    expect(localStorage.getItem('yolren.backdrop')).toContain('"source":"off"')
  })

  it('takes a preset whole and shows it as the chosen one', async () => {
    const config = await open()
    await choose('Pattern')
    const dots = [...page.querySelectorAll<HTMLElement>('.yl-bg__preset')].find((el) =>
      el.textContent?.includes('Halftone'),
    )!
    await press(dots)
    expect(config.presetOf(config.backdrop())?.id).toBe('halftone')
    expect(dots.getAttribute('aria-checked')).toBe('true')
    await press(named('radio', 'Tiles'))
    expect(config.backdrop().pattern).toBe('tiles')
    expect(config.presetOf(config.backdrop())).toBeUndefined()
    expect(dots.getAttribute('aria-checked')).toBe('false')
  })

  it('has Motion and Behind chats for a pattern as well', async () => {
    const config = await open()
    await choose('Pattern')
    await press(named('switch', 'Motion')!)
    await press(named('switch', 'Behind chats')!)
    expect(config.backdrop()).toMatchObject({ still: true, behindChats: true })
    await choose('Off')
    expect(named('switch', 'Motion')).toBeNull()
    expect(named('switch', 'Behind chats')).toBeNull()
  })

  // Motion and Behind chats are switches of their own: a preset used to turn both back.
  it('leaves Motion and Behind chats as they were set', async () => {
    localStorage.setItem(
      'yolren.backdrop',
      JSON.stringify({ version: 2, source: 'pattern', still: true, behindChats: true }),
    )
    const config = await open()
    await press(
      [...page.querySelectorAll<HTMLElement>('.yl-bg__preset')].find((item) =>
        item.textContent?.includes('Corner'),
      )!,
    )
    expect(config.presetOf(config.backdrop())?.id).toBe('corner')
    expect(config.backdrop()).toMatchObject({ still: true, behindChats: true })
  })

  it('steps numbers within their range, landing on the step grid from an odd value', async () => {
    const config = await open()
    await choose('Pattern')
    await press(
      [...page.querySelectorAll<HTMLElement>('.yl-bg__preset')].find((item) =>
        item.textContent?.includes('ASCII'),
      )!,
    )
    expect(config.backdrop().amount).toBe(36)
    await press(q('[aria-label="More amount"]'))
    expect(config.backdrop().amount).toBe(40)
    await press(q('[aria-label="Less amount"]'))
    await press(q('[aria-label="Less amount"]'))
    expect(config.backdrop().amount).toBe(30)
    expect(q<HTMLButtonElement>('[aria-label="More reach"]')).toHaveProperty('disabled', true)
  })

  // An amount of 0 draws nothing, so the choice reads Off then.
  it('turns off when the amount reaches 0, and choosing Animated brings that strength back', async () => {
    const config = await open()
    await choose('Pattern')
    for (let step = 0; step < 30 && config.backdrop().source !== 'off'; step += 1)
      await press(q('[aria-label="Less amount"]'))
    expect(config.backdrop().source).toBe('off')
    expect(checked('Background')).toBe('Off')
    const kept = config.backdrop().amount
    expect(kept).toBeGreaterThan(0)
    await choose('Pattern')
    expect(config.backdrop()).toMatchObject({ source: 'pattern', amount: kept })
  })

  it('reads Off for an amount of 0 kept from before, and comes back at the default', async () => {
    localStorage.setItem('yolren.backdrop', JSON.stringify({ source: 'pattern', amount: 0 }))
    const config = await open()
    expect(checked('Background')).toBe('Off')
    await choose('Pattern')
    expect(config.backdrop()).toMatchObject({
      source: 'pattern',
      amount: config.DEFAULT_BACKDROP.amount,
    })
  })

  it('offers hue and saturation only for a custom colour, and the angle only for directional patterns', async () => {
    await open()
    await choose('Pattern')
    expect(q('[aria-label="Hue"]')).toBeNull()
    await press(named('radio', 'Custom'))
    expect(q('[aria-label="Hue"]')).not.toBeNull()
    expect(q('[aria-label="Saturation"]')).not.toBeNull()
    expect(q('[aria-label="Angle"]')).not.toBeNull()
    await press(named('radio', 'Aurora'))
    expect(q('[aria-label="Angle"]')).toBeNull()
  })

  it('resets to the default', async () => {
    const config = await open()
    await choose('Pattern')
    await press(named('radio', 'Mint'))
    await press(
      [...page.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => b.textContent === 'Reset',
      )!,
    )
    expect(config.backdrop()).toEqual(config.DEFAULT_BACKDROP)
    expect(checked('Background')).toBe('Clouds')
    await choose('Pattern')
    expect(checkedPreset()).toBe('Quiet')
  })
})

describe('Settings › Appearance › Picture', () => {
  const pick = (file: File) =>
    act(async () => {
      const input = q<HTMLInputElement>('input[type="file"]')!
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })

  it('is one of the choices, with its own rows and the effect; the gradient brings its rows back', async () => {
    const config = await open()
    expect(q('input[aria-label="Picture blur"]')).toBeNull()
    await press(named('radio', 'Picture'))
    expect(config.backdrop().source).toBe('picture')
    // Nothing to set until there is one.
    expect(page.textContent).toContain('Drop a picture here')
    expect(q('input[aria-label="Picture blur"]')).toBeNull()
    expect(named('radiogroup', 'Effect')).toBeNull()
    expect(named('radiogroup', 'Position')).toBeNull()
    await press(named('radio', 'Gradient'))
    expect(config.backdrop().source).toBe('gradient')
    expect(q('input[aria-label="Picture blur"]')).toBeNull()
  })

  it('offers only PNG, JPEG and WebP, and says why another file is refused', async () => {
    await open()
    await press(named('radio', 'Picture'))
    expect(q<HTMLInputElement>('input[type="file"]')?.accept).toBe(
      'image/png,image/jpeg,image/webp',
    )
    await pick(new File(['<svg/>'], 'sky.svg', { type: 'image/svg+xml' }))
    expect(q('[role="alert"]')?.textContent).toBe('Choose a PNG, JPEG or WebP picture.')
    await pick(new File(['nope'], 'sky.png', { type: 'image/png' }))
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
    await act(async () => {
      const input = q<HTMLInputElement>('input[aria-label="Picture brightness"]')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '45')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(picture.pictureLook().amount).toBe(45)
    await press(button('Remove')!)
    expect(picture.keptPicture()).toEqual({ known: true })
    expect(config.backdrop().source).toBe('off')
  })
})
