import { describe, expect, it } from 'vitest'
import { RAIL_WIDTH } from '../features/sidebar/layout'
import { panelFits, railFits, roomIn } from './room'

const at = (room: number) => ({ room, rail: RAIL_WIDTH })
/** The right panel at its narrowest. */
const PANEL = 320

describe('what a window has room for', () => {
  it('has the sidebar beside a page from 768 px, and beside a page and the panel from 1024', () => {
    expect([767, 768].map((room) => railFits(at(room), 0))).toEqual([false, true])
    expect([1023, 1024].map((room) => railFits(at(room), PANEL))).toEqual([false, true])
  })

  it('has the panel beside a chat from 700 px, the sidebar folded for it', () => {
    expect([699, 700].map((room) => panelFits(at(room), PANEL, true))).toEqual([false, true])
    expect(panelFits(at(700), PANEL, false)).toBe(true)
  })

  it('never folds the panel over a chat that has room once the sidebar is gone', () => {
    for (let room = 700; room < 2000; room += 1) expect(panelFits(at(room), PANEL, true)).toBe(true)
  })

  it('says all of it for one width at once', () => {
    expect(roomIn(at(683), PANEL, true)).toEqual({ panel: false, rail: false, between: false })
    expect(roomIn(at(900), PANEL, true)).toEqual({ panel: true, rail: true, between: false })
    expect(roomIn(at(1366), PANEL, true)).toEqual({ panel: true, rail: true, between: true })
  })

  it('holds halves of a common screen: 1366, 1536 and 1920 px', () => {
    // The sidebar beside the page; the panel beside the chat.
    const holds = (room: number) => [railFits(at(room), 0), panelFits(at(room), PANEL, true)]
    expect(holds(683)).toEqual([false, false])
    expect(holds(768)).toEqual([true, true])
    expect(holds(960)).toEqual([true, true])
  })
})
