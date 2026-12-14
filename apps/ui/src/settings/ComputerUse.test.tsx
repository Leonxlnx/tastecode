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

describe('Settings › Agents › Computer use', () => {
  it('says that each turn asks unless the chat chose Always, and names the stop key', () => {
    draw({})
    const hint = host.querySelector('.yl-set__hint')?.textContent
    expect(hint).toBe(
      `An agent asks before it first uses the computer in a turn, unless you chose Always for that chat. ${COMPUTER_USE_STOP_LABEL} stops it at any time.`,
    )
  })

  it('says what off means while the switch is off', () => {
    draw({ enabled: false })
    expect(host.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('false')
    expect(detail()).toBe('Off: agents don’t get the screen, mouse and keyboard tools')
  })

  it('says what on means while the switch is on', () => {
    draw({ enabled: true })
    expect(host.querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('true')
    expect(detail()).toBe('On: agents can see the screen and use the mouse and keyboard')
  })

  it('follows the switch while it is being turned on or off', () => {
    draw({ enabled: false, busy: 'enable' })
    expect(detail()).toMatch(/^On: /)
    draw({ enabled: true, busy: 'disable' })
    expect(detail()).toMatch(/^Off: /)
  })

  it('shows nothing where computer use is not offered (macOS, Linux)', () => {
    draw({ available: false })
    expect(host.textContent).toBe('')
  })
})
