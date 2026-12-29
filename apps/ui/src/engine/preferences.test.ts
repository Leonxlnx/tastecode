// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Connection } from './core/types'
import { followPreferences, savePreference } from './preferences'

beforeEach(() => localStorage.clear())

function fixture() {
  const request = vi.fn()
  const on = vi.fn()
  const onResync = vi.fn()
  return {
    request,
    on,
    start: () => followPreferences({ request, on, onResync } as unknown as Connection),
  }
}

it('imports missing desktop choices, follows pushes without echo, and writes single fields', async () => {
  const client = fixture()
  localStorage.setItem('yolren.notify', 'needs-you')
  localStorage.setItem('yolren.chat.bullets', 'off')
  const seeded = {
    notify: 'needs-you',
    bullets: false,
    whileWorking: 'now',
    thinking: true,
    limitDisplay: 'used',
  }
  client.request.mockResolvedValueOnce({ whileWorking: 'now' }).mockResolvedValueOnce(seeded)
  client.start()
  await vi.waitFor(() => expect(client.request).toHaveBeenCalledTimes(2))
  expect(client.request).toHaveBeenLastCalledWith('preferences.update', {
    changes: seeded,
    initialize: true,
  })
  client.on.mock.calls[0]![1]({ thinking: false, limitDisplay: 'remaining' })
  expect(localStorage.getItem('yolren.chat.thinking')).toBe('off')
  expect(localStorage.getItem('yolren.usage.limitDisplay')).toBe('remaining')
  expect(client.request).toHaveBeenCalledTimes(2)
  client.request.mockResolvedValueOnce({ notify: 'off' })
  savePreference({ notify: 'off' })
  await Promise.resolve()
  expect(client.request).toHaveBeenLastCalledWith('preferences.update', {
    changes: { notify: 'off' },
  })
})

it('keeps the window working when an older computer lacks preferences', async () => {
  const client = fixture()
  client.request.mockRejectedValue(new Error('unknown method'))
  localStorage.setItem('yolren.chat.whileWorking', 'now')
  client.start()
  await Promise.resolve()
  savePreference({ notify: 'all' })
  expect(client.request).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('yolren.chat.whileWorking')).toBe('now')
})
