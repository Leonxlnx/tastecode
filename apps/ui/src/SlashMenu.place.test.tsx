// @vitest-environment happy-dom
import type { ChatCommand } from '@yolren/contracts'
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The row highlight glides with the Web Animations API, which the test page lacks.
vi.mock('./menu', () => ({ light: () => {} }))

const { hangOver, SlashMenu } = await import('./SlashMenu')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const rect = (left: number, right: number) =>
  ({
    left,
    right,
    top: 300,
    bottom: 400,
    width: right - left,
    height: 100,
    x: left,
    y: 300,
  }) as DOMRect

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

/** The card beside the sheet, in a chat column from `column[0]` to `column[1]`. */
const card = async (column: [number, number]) => {
  const sheet = [column[0] + 32, Math.min(column[0] + 372, column[1] - 32)] as const
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('nd-main')) return rect(...column)
    if (this.matches('.yl-slash')) return rect(...sheet)
    if (this.matches('form')) return rect(column[0] + 32, column[1] - 32)
    return rect(0, 0)
  })
  const anchor = createRef<HTMLFormElement>()
  const commands: ChatCommand[] = [{ name: 'clear', description: 'Start over' }]
  const menu = (open: boolean) => (
    <div className="nd-main">
      <form ref={anchor} />
      <SlashMenu
        open={open}
        anchor={anchor}
        commands={commands}
        active={0}
        onActive={() => {}}
        onPick={() => {}}
      />
    </div>
  )
  await act(async () => root.render(menu(false)))
  await act(async () => root.render(menu(true)))
  const side = host.querySelector<HTMLElement>('.yl-slash__side')!
  const left = parseFloat(side.style.left)
  return {
    left,
    right: left + parseFloat(side.style.width),
    out: side.hasAttribute('data-no-room'),
  }
}

it('stands beside the sheet at its own width where there is room', async () => {
  expect(await card([240, 1272])).toEqual({ left: 620, right: 868, out: false })
})

it('gets narrower rather than leaving the chat’s column in the smallest window', async () => {
  const { left, right, out } = await card([8, 552])
  expect(out).toBe(false)
  expect(left).toBeGreaterThan(380)
  expect(right).toBeLessThanOrEqual(552 - 8)
})

it('is left out where the column has no room for it, never past the window’s edge', async () => {
  expect((await card([8, 452])).out).toBe(true)
})

it('never lies over the tabs, which end where the chat’s column begins', () => {
  const sheet = document.createElement('div')
  const box = { ...rect(40, 740), top: 420, bottom: 520 } as DOMRect
  hangOver(sheet, box, 440, 44)
  expect(sheet.dataset['side']).toBe('above')
  // The box's top, less the gap to it, the tabs and the gap to those.
  expect(sheet.style.maxHeight).toBe(`${420 - 8 - 44 - 8}px`)
  hangOver(sheet, box, 440)
  expect(sheet.style.maxHeight).toBe(`${420 - 8 - 16}px`)
})
