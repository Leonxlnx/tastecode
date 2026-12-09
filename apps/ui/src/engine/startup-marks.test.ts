// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { reportWhenKnown } from './index'

function store(known = false) {
  const listeners = new Set<() => void>()
  return {
    known,
    listeners,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    change(next: boolean) {
      this.known = next
      for (const listener of [...listeners]) listener()
    },
  }
}

describe('the startup benchmark marks', () => {
  it('says once when the projects and the providers are first known', () => {
    const projects = store()
    const roster = store()
    const report = vi.fn()
    reportWhenKnown(projects, roster, report)
    expect(report).not.toHaveBeenCalled()

    roster.change(true)
    expect(report.mock.calls).toEqual([['catalog-ready']])
    projects.change(false)
    expect(report).toHaveBeenCalledTimes(1)
    projects.change(true)
    projects.change(true)
    roster.change(true)
    expect(report.mock.calls).toEqual([['catalog-ready'], ['projects-ready']])
    // Nothing keeps listening once both are said.
    expect(projects.listeners.size).toBe(0)
    expect(roster.listeners.size).toBe(0)
  })

  it('says at once what is known already', () => {
    const report = vi.fn()
    reportWhenKnown(store(true), store(true), report)
    expect(report.mock.calls).toEqual([['projects-ready'], ['catalog-ready']])
  })
})
