// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  finishOnboard,
  goToStep,
  judge,
  ONBOARD_KEY,
  onboardKept,
  resetOnboardForTests,
  settle,
  showOnboardAgain,
  stepFrom,
  STEPS,
  usedBefore,
} from './state'

beforeEach(() => {
  localStorage.clear()
  resetOnboardForTests()
})

describe('when the first start shows', () => {
  it('is due for a profile with no chats, no projects and no earlier version', () => {
    expect(judge(0, 0, false)).toBe('welcome')
    settle(0, 0)
    expect(onboardKept()).toBe('welcome')
    expect(localStorage.getItem(ONBOARD_KEY)).toBe('welcome')
  })

  it('never shows for a profile that already has chats or projects', () => {
    expect(judge(3, 0, false)).toBe('skip')
    expect(judge(0, 1, false)).toBe('skip')
    settle(2, 0)
    expect(onboardKept()).toBe('skip')
  })

  it('never shows for an existing user who updates (an earlier version left its marks)', () => {
    localStorage.setItem('yolren.welcome', 'done')
    expect(usedBefore()).toBe(true)
    settle(0, 0)
    expect(onboardKept()).toBe('skip')

    localStorage.clear()
    resetOnboardForTests()
    localStorage.setItem('yolren.imports.offer.1', 'skip')
    settle(0, 0)
    expect(onboardKept()).toBe('skip')

    localStorage.clear()
    resetOnboardForTests()
    localStorage.setItem('yolren.projects', JSON.stringify(['E:/code/app']))
    settle(0, 0)
    expect(onboardKept()).toBe('skip')
  })

  it('is judged once: a profile judged before stays as it is', () => {
    settle(0, 0)
    settle(5, 5)
    expect(onboardKept()).toBe('welcome')
  })
})

describe('where it stands and that it never comes again', () => {
  it('comes back at the step it was left at when the window is closed in the middle', () => {
    settle(0, 0)
    goToStep('chats')
    resetOnboardForTests()
    expect(onboardKept()).toBe('chats')
  })

  it('never comes again once finished, after a restart too', () => {
    settle(0, 0)
    finishOnboard()
    resetOnboardForTests()
    settle(0, 0)
    expect(onboardKept()).toBe('done')
  })

  it('goes through the steps there are, either way, and ends after the last', () => {
    expect(stepFrom('welcome', 1)).toBe('agents')
    expect(stepFrom('chats', 1)).toBeNull()
    expect(stepFrom('welcome', -1)).toBeNull()
    const none = STEPS.filter((step) => step !== 'chats')
    expect(stepFrom('notify', 1, none)).toBeNull()
    expect(stepFrom('notify', -1, none)).toBe('look')
  })

  it('goes on here when the steps’ own window goes on or finishes', () => {
    settle(0, 0)
    localStorage.setItem(ONBOARD_KEY, 'look')
    dispatchEvent(new StorageEvent('storage', { key: ONBOARD_KEY, newValue: 'look' }))
    expect(onboardKept()).toBe('look')
    localStorage.setItem(ONBOARD_KEY, 'done')
    dispatchEvent(new StorageEvent('storage', { key: ONBOARD_KEY, newValue: 'done' }))
    expect(onboardKept()).toBe('done')
  })

  it('goes on after a step that is no longer asked, and is through where that was the last', () => {
    localStorage.setItem(ONBOARD_KEY, 'mode')
    resetOnboardForTests()
    expect(onboardKept()).toBe('notify')
    localStorage.setItem(ONBOARD_KEY, 'project')
    resetOnboardForTests()
    expect(onboardKept()).toBe('done')
  })

  it('comes again from the first step when asked from Settings', () => {
    settle(3, 3)
    showOnboardAgain()
    expect(onboardKept()).toBe('welcome')
  })

  it('a step kept in storage that is not a step reads as not judged', () => {
    localStorage.setItem(ONBOARD_KEY, 'nonsense')
    resetOnboardForTests()
    expect(onboardKept()).toBeNull()
  })
})
