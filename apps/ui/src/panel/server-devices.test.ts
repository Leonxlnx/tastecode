// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { systemOf } from './server-devices'

describe("a device's system", () => {
  it('puts the name before a bare version', () => {
    expect(systemOf({ platform: 'android', version: '15' })).toBe('Android 15')
    expect(systemOf({ platform: 'ios', version: '18.2' })).toBe('iOS 18.2')
    expect(systemOf({ platform: 'android', version: '' })).toBe('Android')
  })

  it('does not say the name twice when the server already did', () => {
    expect(systemOf({ platform: 'android', version: 'Android 16.0' })).toBe('Android 16.0')
    expect(systemOf({ platform: 'android', version: 'Android' })).toBe('Android')
    expect(systemOf({ platform: 'ios', version: 'iOS 18 2' })).toBe('iOS 18 2')
  })
})
