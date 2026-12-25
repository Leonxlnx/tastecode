// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerUseState } from '@yolren/contracts'
import { COMPUTER_USE_STOP_LABEL } from '@harness/contracts/computer-stop-key'
import { ComputerUse } from './ComputerUse'

const computer = vi.hoisted(() => ({
  state: { known: true, available: true, enabled: false, using: [] } as ComputerUseState,
  set: vi.fn(),
}))

vi.mock('../features/computer/computer', () => ({
  useComputerUse: () => computer.state,
  setComputerUse: computer.set,
}))
// Settings' heading and switch only: the whole Settings module would start the window's engine.
vi.mock('../Settings', () => ({
  Heading: ({ title }: { title: string }) => <h2>{title}</h2>,
  Toggle: ({ label, detail, on }: { label: string; detail: string; on: boolean }) => (
    <button role="switch" aria-checked={on}>
      <span className="label">{label}</span>
      <span className="detail">{detail}</span>
    </button>
  ),
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (state: Partial<ComputerUseState>) => {
  computer.state = { known: true, available: true, enabled: false, using: [], ...state }
  act(() => root.render(<ComputerUse />))
}
const detail = () => host.querySelector('.detail')?.textContent
const checked = () => host.querySelector('[role="switch"]')?.getAttribute('aria-checked')

describe('Settings › Agents › Computer use', () => {
  it('says that each turn asks unless the chat chose Always, and names the stop key', () => {
    draw({})
    const hint = host.querySelector('.yl-set__hint')?.textContent
    expect(hint).toBe(
      `An agent asks first, unless you chose Always in that chat. ${COMPUTER_USE_STOP_LABEL} stops it at any time.`,
    )
  })

  it('says what the switch gives agents, on or off', () => {
    for (const enabled of [false, true]) {
      draw({ enabled })
      expect(checked()).toBe(String(enabled))
      expect(detail()).toBe('They can see the screen and use the mouse and keyboard')
    }
  })

  it('follows the switch while it is being turned on or off', () => {
    draw({ enabled: false, busy: 'enable' })
    expect(checked()).toBe('true')
    draw({ enabled: true, busy: 'disable' })
    expect(checked()).toBe('false')
  })

  it('shows nothing where computer use is not offered (macOS, Linux)', () => {
    draw({ available: false })
    expect(host.textContent).toBe('')
  })
})
