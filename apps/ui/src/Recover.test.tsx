// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Recover, RecoverPart } from './Recover'

function Broken(): never {
  throw new Error('drawn wrong')
}

describe('Recover', () => {
  afterEach(() => {
    delete (window as { harness?: unknown }).harness
    vi.restoreAllMocks()
  })

  it('shows a way back instead of a blank window, and logs the error', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const reported: string[] = []
    ;(window as { harness?: unknown }).harness = {
      reportRendererError: (message: string) => reported.push(message),
    }
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const reload = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...location, reload })

    const page = document.createElement('div')
    const root = createRoot(page)
    await act(async () =>
      root.render(
        <Recover>
          <Broken />
        </Recover>,
      ),
    )

    expect(page.querySelector('[role="alert"]')?.textContent).toContain('Something went wrong')
    expect(reported.some((message) => message.includes('drawn wrong'))).toBe(true)
    expect(logged).toHaveBeenCalled()

    const button = page.querySelector<HTMLButtonElement>('.yl-button')
    expect(button?.textContent).toBe('Reload')
    await act(async () => button?.click())
    expect(reload).toHaveBeenCalledOnce()

    await act(async () => root.unmount())
  })

  it('keeps an error in one part to that part, and draws it anew when asked', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const part = { broken: true }
    const Part = () => (part.broken ? <Broken /> : <p>its changes</p>)
    const page = document.createElement('div')
    const root = createRoot(page)
    await act(async () =>
      root.render(
        <Recover>
          <p>the chat</p>
          <RecoverPart>
            <Part />
          </RecoverPart>
        </Recover>,
      ),
    )
    expect(page.textContent).toContain('the chat')
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('Something went wrong here')
    part.broken = false
    await act(async () => page.querySelector<HTMLButtonElement>('.yl-button')!.click())
    expect(page.textContent).toBe('the chatits changes')
    await act(async () => root.unmount())
  })

  it('draws its children while nothing fails', async () => {
    const page = document.createElement('div')
    const root = createRoot(page)
    await act(async () =>
      root.render(
        <Recover>
          <p>fine</p>
        </Recover>,
      ),
    )
    expect(page.textContent).toBe('fine')
    await act(async () => root.unmount())
  })
})
