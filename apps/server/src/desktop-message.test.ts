import { describe, expect, it } from 'vitest'
import { desktopMessage } from './desktop-message.js'

describe('desktop messages', () => {
  it('reads shutdown and the stop of computer use, and nothing else', () => {
    expect(desktopMessage({ type: 'harness:shutdown' })).toEqual({ type: 'shutdown' })
    expect(desktopMessage({ type: 'harness:stopComputerUse' })).toEqual({ type: 'stopComputerUse' })
    expect(desktopMessage({ type: 'harness:stopComputerUse', threadId: 't' })).toBeUndefined()
    expect(desktopMessage({ type: 'harness:shutdown', seq: 1 })).toBeUndefined()
    expect(desktopMessage({ type: 'other' })).toBeUndefined()
    expect(desktopMessage(['harness:shutdown'])).toBeUndefined()
    expect(desktopMessage(null)).toBeUndefined()
    expect(desktopMessage('harness:shutdown')).toBeUndefined()
  })

  it('reads that the terminals of a request have ended, exactly', () => {
    expect(desktopMessage({ type: 'harness:terminalsEnded', seq: 2 })).toEqual({
      type: 'terminalsEnded',
      seq: 2,
    })
    expect(desktopMessage({ type: 'harness:terminalsEnded' })).toBeUndefined()
    expect(desktopMessage({ type: 'harness:terminalsEnded', seq: '2' })).toBeUndefined()
    expect(desktopMessage({ type: 'harness:terminalsEnded', seq: 2, folder: 'x' })).toBeUndefined()
  })

  it("reads the desktop's answer about the computer-use pill, exactly", () => {
    expect(desktopMessage({ type: 'harness:computerUseShown', seq: 3, shown: true })).toEqual({
      type: 'computerUseShown',
      seq: 3,
      shown: true,
    })
    expect(desktopMessage({ type: 'harness:computerUseShown', seq: 3, shown: false })).toEqual({
      type: 'computerUseShown',
      seq: 3,
      shown: false,
    })
    for (const wrong of [
      { type: 'harness:computerUseShown', seq: 3 },
      { type: 'harness:computerUseShown', seq: '3', shown: true },
      { type: 'harness:computerUseShown', seq: 1.5, shown: true },
      { type: 'harness:computerUseShown', seq: 3, shown: 'yes' },
      { type: 'harness:computerUseShown', seq: 3, shown: true, extra: 1 },
      { type: 'harness:computerUseShown' },
    ])
      expect(desktopMessage(wrong)).toBeUndefined()
  })
})
