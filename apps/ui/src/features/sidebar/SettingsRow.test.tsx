// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { SettingsRow } from './SettingsRow'

vi.mock('./UpdateRow', () => ({ UpdateRow: () => null }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('Settings at the sidebar foot', () => {
  it('is one labelled row that opens and closes Settings and says so', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const toggle = vi.fn()
    await act(async () => root.render(<SettingsRow open={false} onToggle={toggle} />))
    const row = host.querySelector('button')!
    expect(row.textContent).toContain('Settings')
    expect(row.getAttribute('aria-pressed')).toBe('false')
    expect(row.getAttribute('aria-keyshortcuts')).toMatch(/,$/)
    await act(async () => row.click())
    expect(toggle).toHaveBeenCalledTimes(1)
    await act(async () => root.render(<SettingsRow open onToggle={toggle} />))
    expect(row.getAttribute('aria-pressed')).toBe('true')
    expect(row.hasAttribute('data-on')).toBe(true)
    await act(async () => root.unmount())
  })
})
