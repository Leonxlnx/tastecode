import { describe, expect, it } from 'vitest'
import { DesktopIndicator, INDICATOR_CONFIRM_MS, type IndicatorNotice } from './indicator.js'

const never = new AbortController().signal

describe('the desktop indicator', () => {
  it('waits a few seconds at most for the desktop', () => {
    expect(INDICATOR_CONFIRM_MS).toBe(3_000)
  })

  it('is shown only after the desktop confirms the notice for this use', async () => {
    const notices: IndicatorNotice[] = []
    const indicator = new DesktopIndicator((notice) => notices.push(notice), 1_000)
    expect(await indicator.shown(never)).toBe(false)
    indicator.set(true)
    expect(notices).toEqual([{ type: 'harness:computerUseIndicator', seq: 1, using: true }])
    const waiting = indicator.shown(never)
    indicator.confirm(1, true)
    expect(await waiting).toBe(true)
    expect(await indicator.shown(never)).toBe(true)
  })

  it('does not count an answer to an earlier notice', async () => {
    const notices: IndicatorNotice[] = []
    const indicator = new DesktopIndicator((notice) => notices.push(notice), 50)
    indicator.set(true)
    indicator.confirm(1, true)
    indicator.set(false)
    indicator.set(true)
    // The desktop's answer to the first use comes late: it says nothing about this one.
    indicator.confirm(1, true)
    expect(await indicator.shown(never)).toBe(false)
    indicator.confirm(3, true)
    expect(await indicator.shown(never)).toBe(true)
    expect(notices.map((notice) => [notice.seq, notice.using])).toEqual([
      [1, true],
      [2, false],
      [3, true],
    ])
  })

  it('gives up when the use ends or the call is cancelled while it waits', async () => {
    const indicator = new DesktopIndicator(() => {}, 5_000)
    indicator.set(true)
    const ended = indicator.shown(never)
    indicator.set(false)
    expect(await ended).toBe(false)

    indicator.set(true)
    const cancel = new AbortController()
    const cancelled = indicator.shown(cancel.signal)
    cancel.abort()
    expect(await cancelled).toBe(false)
  })

  it('remembers that the desktop said it cannot show this use, until the next notice', async () => {
    const indicator = new DesktopIndicator(() => {}, 5_000)
    indicator.set(true)
    expect(indicator.refused()).toBe(false)
    indicator.confirm(1, false)
    expect(indicator.refused()).toBe(true)
    // A later wait for the same use does not sit out the timeout.
    const started = Date.now()
    expect(await indicator.shown(never)).toBe(false)
    expect(Date.now() - started).toBeLessThan(1_000)
    // The next use is asked anew.
    indicator.set(false)
    indicator.set(true)
    expect(indicator.refused()).toBe(false)
    indicator.confirm(3, true)
    expect(await indicator.shown(never)).toBe(true)
  })

  it('a desktop that did not answer has not refused', async () => {
    const indicator = new DesktopIndicator(() => {}, 20)
    indicator.set(true)
    expect(await indicator.shown(never)).toBe(false)
    expect(indicator.refused()).toBe(false)
  })

  it('without a working channel nothing is ever shown', async () => {
    const indicator = new DesktopIndicator(() => {
      throw new Error('channel closed')
    }, 20)
    indicator.set(true)
    expect(await indicator.shown(never)).toBe(false)
  })
})
