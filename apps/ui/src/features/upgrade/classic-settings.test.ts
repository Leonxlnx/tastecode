// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import main from '../../main.tsx?raw'
import { MOVED_KEY, moveClassicSettings } from './classic-settings'

describe('the classic settings', () => {
  beforeEach(() => localStorage.clear())

  it('takes over code wrap and the notification level the classic interface kept', () => {
    localStorage.setItem('harness.codeWrap', 'on')
    localStorage.setItem('harness.chatNotifications', 'needs-you')
    moveClassicSettings()
    expect(localStorage.getItem('yolren.chat.codeWrap')).toBe('on')
    expect(localStorage.getItem('yolren.notify')).toBe('needs-you')
    // Read only: the classic keys stay for a rollback.
    expect(localStorage.getItem('harness.codeWrap')).toBe('on')
    expect(localStorage.getItem('harness.chatNotifications')).toBe('needs-you')
  })

  it('never overwrites a choice made here, and looks only once', () => {
    localStorage.setItem('harness.codeWrap', 'on')
    localStorage.setItem('yolren.chat.codeWrap', 'off')
    moveClassicSettings()
    expect(localStorage.getItem('yolren.chat.codeWrap')).toBe('off')
    localStorage.setItem('harness.chatNotifications', 'off')
    moveClassicSettings()
    expect(localStorage.getItem('yolren.notify')).toBeNull()
    expect(localStorage.getItem(MOVED_KEY)).toBe('1')
  })

  it('leaves a value with no exact match alone', () => {
    localStorage.setItem('harness.chatNotifications', 'needs-you-or-finished')
    localStorage.setItem('harness.codeWrap', 'yes')
    moveClassicSettings()
    expect(localStorage.getItem('yolren.notify')).toBeNull()
    expect(localStorage.getItem('yolren.chat.codeWrap')).toBeNull()
  })

  // main.tsx is read while the file is collected, not inside the test: a cold import waits
  // for the transform queue the whole suite shares, which under load outlasted 5 s.
  it('runs before the code blocks and the notifications read their settings', () => {
    const imports = [...main.matchAll(/^import .*'(.+)'$/gm)].map((one) => one[1])
    expect(imports.indexOf('./features/upgrade/classic-settings')).toBeGreaterThan(-1)
    expect(imports.indexOf('./features/upgrade/classic-settings')).toBeLessThan(
      imports.indexOf('./App'),
    )
  })
})
