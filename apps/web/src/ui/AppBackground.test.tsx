// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DISPLAY_IMAGE_VERSION,
  displayImageVersion,
  type BackgroundImageStore,
} from '../app-background-image.js'

afterEach(async () => {
  cleanup()
  document.querySelectorAll('body > .stage').forEach((stage) => stage.remove())
  localStorage.clear()
  delete window.harness
  const { resetAppBackgroundForTests } = await import('../app-background.js')
  resetAppBackgroundForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetModules()
})

function root() {
  return document.documentElement.dataset
}

/** The app's stage, which the field's canvas is put into. */
function addStage(): HTMLElement {
  const stage = document.createElement('div')
  stage.className = 'stage'
  document.body.append(stage)
  return stage
}

describe('AppBackground in the browser shell', () => {
  it('stays solid in a browser even with translucency on by default, with its field on ink', async () => {
    const { AppBackground } = await import('./AppBackground.js')
    const stage = addStage()
    const { container } = render(<AppBackground />)
    // Style None draws the window's own dither field; a browser has no OS
    // material, so it stands on the solid window.
    await waitFor(() => expect(root()['appBg']).toBe('field'))
    const layer = container.querySelector<HTMLElement>('.app-bg')
    expect(layer?.dataset['mode']).toBe('field')
    // The field lives in the stage, as in Sable, not in the layer behind the window.
    await waitFor(() => expect(stage.querySelector('canvas.app-bg__field')).not.toBeNull())
    expect(layer?.querySelector('canvas')).toBeNull()
  })

  it('takes the field away while Settings covers the window', async () => {
    const { AppBackground } = await import('./AppBackground.js')
    const stage = addStage()
    const { container, rerender } = render(<AppBackground />)
    await waitFor(() => expect(stage.querySelector('.app-bg__field')).not.toBeNull())
    rerender(<AppBackground covered />)
    expect(container.querySelector('.app-bg')).not.toBeNull()
    expect(stage.querySelector('.app-bg__field')).toBeNull()
  })

  it('paints the chosen effect behind the window and removes it again', async () => {
    const { AppBackground } = await import('./AppBackground.js')
    const { writeAppBackground } = await import('../app-background.js')
    const { container } = render(<AppBackground />)

    act(() => writeAppBackground({ mode: 'effect', effect: 'halftone' }))
    const layer = await waitFor(() => {
      const element = container.querySelector<HTMLElement>('.app-bg')
      expect(element).not.toBeNull()
      return element!
    })
    expect(layer.dataset['mode']).toBe('effect')
    expect(layer.dataset['effect']).toBe('halftone')
    expect(layer.getAttribute('aria-hidden')).toBe('true')
    expect(root()['appBg']).toBe('effect')
    expect(root()['appBgEffect']).toBe('halftone')
    // Its tile is handed to the stylesheet; Dim reaches it as a factor.
    expect(layer.style.getPropertyValue('--app-bg-pattern')).toMatch(/^url\("data:image\/svg\+xml,/)
    expect(layer.style.getPropertyValue('--app-bg-pattern-size')).toBe('16px 448px')
    expect(layer.style.getPropertyValue('--app-bg-dim')).toBe('1')
    act(() => writeAppBackground({ dim: 75 }))
    expect(layer.style.getPropertyValue('--app-bg-dim')).toBe('1.5')

    const halftone = layer.style.getPropertyValue('--app-bg-pattern')
    act(() => writeAppBackground({ effect: 'dither' }))
    expect(layer.dataset['effect']).toBe('dither')
    expect(root()['appBgEffect']).toBe('dither')
    expect(layer.style.getPropertyValue('--app-bg-pattern')).toMatch(/^url\("data:image\/svg/)
    expect(layer.style.getPropertyValue('--app-bg-pattern')).not.toBe(halftone)

    // Back to None: the effect goes and the window's own field returns.
    act(() => writeAppBackground({ mode: 'none' }))
    expect(container.querySelector<HTMLElement>('.app-bg')?.dataset['mode']).toBe('field')
    expect(root()['appBg']).toBe('field')
    expect(root()['appBgEffect']).toBeUndefined()
  })
})

describe('AppBackground in the desktop shell', () => {
  async function desktop(support: 'material' | 'vibrancy' | 'none') {
    const getWindowMaterialSupport = vi.fn(async () => support)
    window.harness = {
      isDesktop: true,
      getWindowMaterialSupport,
    } as unknown as NonNullable<Window['harness']>
    const { AppBackground } = await import('./AppBackground.js')
    const store = await import('../app-background.js')
    return { AppBackground, store, getWindowMaterialSupport }
  }

  it('asks the shell nothing while translucency is turned off and Style is None', async () => {
    const { AppBackground, store, getWindowMaterialSupport } = await desktop('vibrancy')
    store.writeAppBackground({ translucent: false })
    render(<AppBackground />)
    await act(async () => {})
    expect(getWindowMaterialSupport).not.toHaveBeenCalled()
    await waitFor(() => expect(root()['appBg']).toBe('field'))
  })

  it.each(['vibrancy', 'material'] as const)(
    'applies translucent panes by default on %s and turns solid when switched off',
    async (support) => {
      const { AppBackground, store } = await desktop(support)
      const { container } = render(<AppBackground />)

      await waitFor(() => expect(root()['appBg']).toBe('transparent'))
      // Translucent paints only the field: the OS backdrop is the background.
      expect(container.querySelector<HTMLElement>('.app-bg')?.dataset['mode']).toBe('transparent')

      act(() => store.writeAppBackground({ translucent: false }))
      await waitFor(() => expect(root()['appBg']).toBe('field'))

      act(() => store.writeAppBackground({ translucent: true }))
      await waitFor(() => expect(root()['appBg']).toBe('transparent'))
    },
  )

  it('keeps the window solid where the OS cannot draw behind the window', async () => {
    const { AppBackground, getWindowMaterialSupport } = await desktop('none')
    const { container } = render(<AppBackground />)
    await waitFor(() => expect(getWindowMaterialSupport).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(root()['appBg']).toBe('field'))
    expect(container.querySelector<HTMLElement>('.app-bg')?.dataset['mode']).toBe('field')
  })
})

describe('AppBackgroundLayer', () => {
  it('shows the stored display copy through a blob: URL and revokes it', async () => {
    const display = new Blob(['display'], { type: 'image/webp' })
    const images: BackgroundImageStore = {
      load: vi.fn(async () => ({
        original: new Blob(['original'], { type: 'image/webp' }),
        display,
        displayVersion: DISPLAY_IMAGE_VERSION,
      })),
      save: vi.fn(async () => undefined),
      saveDisplay: vi.fn(async () => true),
      clear: vi.fn(async () => undefined),
    }
    const createObjectURL = vi.fn(() => 'blob:tastecode/one')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
    const { AppBackgroundLayer } = await import('./AppBackgroundLayer.js')

    const { container, unmount } = render(
      <AppBackgroundLayer
        background={{
          translucent: true,
          mode: 'image',
          effect: 'dither',
          image: 'rev-1',
          dim: 50,
          blur: 14,
        }}
        images={images}
      />,
    )
    const layer = container.querySelector<HTMLElement>('.app-bg')!
    expect(layer.dataset['mode']).toBe('image')
    expect(layer.dataset['ready']).toBeUndefined()

    await waitFor(() => expect(layer.dataset['ready']).toBe(''))
    expect(createObjectURL).toHaveBeenCalledWith(display)
    expect(layer.style.getPropertyValue('--app-bg-image')).toBe('url("blob:tastecode/one")')
    expect(images.save).not.toHaveBeenCalled()
    expect(root()['appBg']).toBe('image')

    unmount()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:tastecode/one')
    expect(root()['appBg']).toBeUndefined()
  })

  it('dims the picture by the Dim level and swaps in a new blur without a gap', async () => {
    const first = new Blob(['blur 14'], { type: 'image/webp' })
    const second = new Blob(['blur 30'], { type: 'image/webp' })
    const original = new Blob(['original'], { type: 'image/webp' })
    const load = vi
      .fn<BackgroundImageStore['load']>()
      .mockResolvedValueOnce({ original, display: first, displayVersion: DISPLAY_IMAGE_VERSION })
      .mockResolvedValue({ original, display: second, displayVersion: displayImageVersion(30) })
    const images: BackgroundImageStore = {
      load,
      save: vi.fn(async () => undefined),
      saveDisplay: vi.fn(async () => true),
      clear: vi.fn(async () => undefined),
    }
    let made = 0
    const createObjectURL = vi.fn(() => `blob:tastecode/${++made}`)
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
    const { AppBackgroundLayer } = await import('./AppBackgroundLayer.js')
    const background = {
      translucent: true,
      mode: 'image',
      effect: 'dither',
      image: 'rev-1',
      dim: 50,
      blur: 14,
    } as const

    const view = render(<AppBackgroundLayer background={background} images={images} />)
    const layer = view.container.querySelector<HTMLElement>('.app-bg')!
    expect(layer.style.getPropertyValue('--app-bg-dim')).toBe('1')
    await waitFor(() => expect(layer.dataset['ready']).toBe(''))

    view.rerender(<AppBackgroundLayer background={{ ...background, dim: 20 }} images={images} />)
    expect(layer.style.getPropertyValue('--app-bg-dim')).toBe('0.4')

    // A drag across the slider rebuilds once, after it rests.
    for (const blur of [18, 22, 26, 30]) {
      view.rerender(<AppBackgroundLayer background={{ ...background, blur }} images={images} />)
    }
    expect(load).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(createObjectURL).toHaveBeenLastCalledWith(second))
    expect(load).toHaveBeenCalledTimes(2)
    // The old picture stayed up until the new one was ready, then was let go.
    expect(layer.dataset['ready']).toBe('')
    expect(layer.style.getPropertyValue('--app-bg-image')).toBe('url("blob:tastecode/2")')
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:tastecode/1')
    expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:tastecode/2')
  })

  it('shows the plain background when no image is stored yet', async () => {
    const images: BackgroundImageStore = {
      load: vi.fn(async () => undefined),
      save: vi.fn(async () => undefined),
      saveDisplay: vi.fn(async () => true),
      clear: vi.fn(async () => undefined),
    }
    const { AppBackgroundLayer } = await import('./AppBackgroundLayer.js')
    const { container } = render(
      <AppBackgroundLayer
        background={{
          translucent: true,
          mode: 'image',
          effect: 'dither',
          image: undefined,
          dim: 50,
          blur: 14,
        }}
        images={images}
      />,
    )
    await act(async () => {})
    expect(images.load).not.toHaveBeenCalled()
    const layer = container.querySelector<HTMLElement>('.app-bg')!
    expect(layer.dataset['ready']).toBeUndefined()
    expect(layer.style.getPropertyValue('--app-bg-image')).toBe('')
  })
})
