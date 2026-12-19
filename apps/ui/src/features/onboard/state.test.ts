// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  finishOnboard,
  goToStep,
  judge,
  nextOf,
  ONBOARD_KEY,
  onboardKept,
  resetOnboardForTests,
  settle,
  showOnboardAgain,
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

  it('goes through the four steps in order and ends after the last', () => {
    expect(nextOf('welcome')).toBe('agents')
    expect(nextOf('agents')).toBe('chats')
    expect(nextOf('chats')).toBe('project')
    expect(nextOf('project')).toBeNull()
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
