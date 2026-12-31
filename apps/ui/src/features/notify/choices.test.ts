// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'

const savePreference = vi.fn()
vi.mock('../../engine/preferences', () => ({ savePreference }))
const { notifyAbout, notifyLevel, setNotifyAbout, setNotifyLevel } = await import('./choices')

beforeEach(() => {
  localStorage.clear()
  savePreference.mockClear()
})

it('tells of everything until something is switched off', () => {
  expect(notifyAbout()).toEqual({ done: true, needs: true, failed: true })
})

it('hears of an error too where it was set to tell only what needs you', () => {
  localStorage.setItem('yolren.notify', 'needs-you')
  expect(notifyAbout()).toEqual({ done: false, needs: true, failed: true })
  localStorage.setItem('yolren.notify', 'off')
  expect(notifyAbout()).toEqual({ done: false, needs: false, failed: false })
})

it('keeps each choice, and the word the server knows', () => {
  setNotifyAbout({ done: false, needs: false, failed: true })
  expect(notifyAbout()).toEqual({ done: false, needs: false, failed: true })
  expect(notifyLevel()).toBe('needs-you')
  expect(savePreference).toHaveBeenLastCalledWith({ notify: 'needs-you' })
  // The same object while nothing changed: it is read in a render.
  expect(notifyAbout()).toBe(notifyAbout())
})

it('gives way to a word set on another device', () => {
  setNotifyAbout({ done: true, needs: false, failed: true })
  localStorage.setItem('yolren.notify', 'off')
  expect(notifyAbout()).toEqual({ done: false, needs: false, failed: false })
  setNotifyLevel('all')
  expect(notifyAbout()).toEqual({ done: true, needs: true, failed: true })
})

it('reads nothing into what it can’t read', () => {
  localStorage.setItem('yolren.notify.about', '{"done":1}')
  expect(notifyAbout().done).toBe(true)
  localStorage.setItem('yolren.notify.about', 'no')
  expect(notifyAbout().needs).toBe(true)
})
