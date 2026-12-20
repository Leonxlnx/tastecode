import { describe, expect, it, vi } from 'vitest'
import { MOST_HELD, ToastHold } from './toast-hold.js'

const toast = (name: string, log: string[]) => () => {
  log.push(`show ${name}`)
  return { close: () => void log.push(`close ${name}`) }
}

describe('notifications while an agent uses the computer', () => {
  it('show at once while the computer is free', () => {
    const log: string[] = []
    const hold = new ToastHold()
    hold.show(toast('a', log))
    expect(log).toEqual(['show a'])
  })

  it('wait while the pill is up and show in order when it goes', () => {
    const log: string[] = []
    const hold = new ToastHold()
    hold.setHeld(true)
    hold.show(toast('a', log))
    hold.show(toast('b', log))
    expect(log).toEqual([])
    hold.setHeld(false)
    expect(log).toEqual(['show a', 'show b'])
    // Shown once only.
    hold.setHeld(true)
    hold.setHeld(false)
    expect(log).toEqual(['show a', 'show b'])
  })

  it('never show one that was closed while it waited, and close a shown one through its handle', () => {
    const log: string[] = []
    const hold = new ToastHold()
    hold.setHeld(true)
    const a = hold.show(toast('a', log))
    const b = hold.show(toast('b', log))
    a?.close()
    hold.setHeld(false)
    expect(log).toEqual(['show b'])
    b?.close()
    expect(log).toEqual(['show b', 'close b'])
  })

  it('show the rest when one held cannot be shown', () => {
    const log: string[] = []
    const hold = new ToastHold()
    hold.setHeld(true)
    hold.show(toast('a', log))
    hold.show(() => {
      throw new Error('no notification server')
    })
    const c = hold.show(toast('c', log))
    expect(() => hold.setHeld(false)).not.toThrow()
    expect(log).toEqual(['show a', 'show c'])
    c?.close()
    expect(log).toEqual(['show a', 'show c', 'close c'])
  })

  it('hold the newest ones only, past the most it keeps', () => {
    const log: string[] = []
    const hold = new ToastHold()
    hold.setHeld(true)
    for (let at = 1; at <= MOST_HELD + 5; at++) hold.show(toast(String(at), log))
    hold.setHeld(false)
    expect(log).toHaveLength(MOST_HELD)
    expect(log[0]).toBe('show 6')
    expect(log.at(-1)).toBe(`show ${MOST_HELD + 5}`)
  })

  it('pass an unsupported notification (none shown) through', () => {
    const hold = new ToastHold()
    const show = vi.fn(() => undefined)
    expect(hold.show(show)).toBeUndefined()
    expect(show).toHaveBeenCalledOnce()
  })
})
