// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { menuWidth } from './ProfileMenu'

describe('the profile menu width', () => {
  it('is wider off the Mac so "Keyboard shortcuts" and "Ctrl /" fit on one row', () => {
    expect(menuWidth(false)).toBeGreaterThan(menuWidth(true))
    expect(menuWidth(true)).toBe(216)
  })
})
