import { describe, expect, it } from 'vitest'
import { NativeMenuDispatch } from './native-menu-dispatch.js'

function target() {
  const sent: unknown[][] = []
  let destroyed = false
  return {
    sent,
    destroy: () => {
      destroyed = true
    },
    isDestroyed: () => destroyed,
    send: (channel: string, message: unknown) => {
      sent.push([channel, message])
    },
  }
}

const dispatcher = () => new NativeMenuDispatch<ReturnType<typeof target>, string>('menu')

describe('native menu dispatch', () => {
  it('holds actions for a loading window until its listener is ready', () => {
    const dispatch = dispatcher()
    const window = target()

    dispatch.send(window, 'settings')
    expect(window.sent).toEqual([])
    dispatch.markReady(window)
    expect(window.sent).toEqual([['menu', 'settings']])
    dispatch.send(window, 'new-chat')
    expect(window.sent).toHaveLength(2)
  })

  it('waits again after a reload and drops actions for a destroyed window', () => {
    const dispatch = dispatcher()
    const window = target()
    dispatch.markReady(window)

    dispatch.reset(window)
    dispatch.send(window, 'search')
    expect(window.sent).toEqual([])
    window.destroy()
    dispatch.markReady(window)
    dispatch.send(window, 'new-chat')
    expect(window.sent).toEqual([])
  })
})
