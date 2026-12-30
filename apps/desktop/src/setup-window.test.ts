import { describe, expect, it } from 'vitest'
import {
  createSetupWindow,
  SETUP_END,
  SETUP_SIZE,
  SETUP_WAIT_MS,
  setupBounds,
  type Glass,
  type SetupMain,
  type SetupTarget,
} from './setup-window.js'

const handle = (name: string) => Buffer.from(name)

function world({
  poured = 'liquid' as ReturnType<Glass['pour']>,
  glass = true,
  fullScreen = false,
  reduced = false,
  quitting = false,
} = {}) {
  const look = { dark: true }
  const log: string[] = []
  const timers: Array<{ run: () => void; at: number }> = []
  let ready = () => {}
  const closed: Array<() => void> = []
  const gone = { main: false, setup: false }
  let mainShown = false

  const main: SetupMain = {
    isDestroyed: () => gone.main,
    isVisible: () => mainShown,
    isFullScreen: () => fullScreen,
    getNativeWindowHandle: () => handle('main'),
    showInactive: () => log.push('main under'),
    hide: () => {
      mainShown = false
      log.push('main hidden')
    },
    focus: () => log.push('main focus'),
    setOpacity: (opacity) => log.push(`main opacity ${opacity}`),
  }
  const setup: SetupTarget = {
    isDestroyed: () => gone.setup,
    isVisible: () => true,
    getNativeWindowHandle: () => handle('setup'),
    show: () => log.push('setup shown'),
    showInactive: () => log.push('setup under'),
    hide: () => log.push('setup hidden'),
    focus: () => log.push('setup focus'),
    moveTop: () => log.push('setup on top'),
    setOpacity: () => {},
    setWindowButtonVisibility: (visible) => log.push(`buttons ${visible}`),
    destroy: () => {
      gone.setup = true
      log.push('setup gone')
      for (const listener of closed) listener()
    },
    on: (_event, listener) => closed.push(listener),
  }
  const flow = createSetupWindow({
    glass: glass
      ? {
          pour: () => poured,
          tint: (_window, r, _g, _b, a, ms) =>
            log.push(`tint ${Math.round(r * 255)} ${a} in ${ms}`),
          grow: (from, into, ms) => log.push(`${from} grows into ${into} in ${ms}`),
          fade: (from, to, ms) => log.push(`${from} fades to ${to} in ${ms}`),
        }
      : undefined,
    main: () => main,
    create: () => {
      log.push('made')
      return { window: setup, ready: new Promise<void>((resolve) => (ready = resolve)) }
    },
    showMain: () => {
      if (flow.holdsMain()) return log.push('main kept back')
      mainShown = true
      return log.push('main shown')
    },
    tellClosed: () => log.push('told closed'),
    setPending: (pending) => log.push(`pending ${pending}`),
    reducedMotion: () => reduced,
    dark: () => look.dark,
    ending: () => quitting,
    later: (run, ms) => timers.push({ run, at: ms }),
  })
  return {
    flow,
    log,
    look,
    setMainShown: () => (mainShown = true),
    paint: () => ready(),
    close: () => {
      gone.setup = true
      for (const listener of closed) listener()
    },
    wait: () => {
      for (const { run } of timers.splice(0).sort((a, b) => a.at - b.at)) run()
    },
  }
}

async function opened(options?: Parameters<typeof world>[0]) {
  const it = world(options)
  it.flow.hold()
  const answer = it.flow.open()
  it.paint()
  expect(await answer).toBe(true)
  return it
}

describe('the first start’s own window', () => {
  it('stands in the middle of the screen, a little over it', () => {
    const at = setupBounds({ x: 100, y: 40, width: 1600, height: 1000 })
    expect(at).toMatchObject(SETUP_SIZE)
    expect(at.x).toBe(600)
    expect(at.y).toBeGreaterThan(40)
    expect(at.y + at.height / 2).toBeLessThan(40 + 500)
  })

  it('comes up in place of the main one, which a first launch never shows before', async () => {
    const { flow, log } = await opened()
    expect(log).toEqual(['made', 'tint 12 0.58 in 0', 'pending true', 'setup shown', 'setup focus'])
    expect(flow.holdsMain()).toBe(true)
  })

  it('hides a main window that was there already (Show again)', async () => {
    const it = world()
    it.setMainShown()
    const answer = it.flow.open()
    it.paint()
    await answer
    expect(it.log).toContain('main hidden')
  })

  it('shows the main window when no steps are due, or when the page never says', () => {
    const none = world()
    none.flow.hold()
    expect(none.flow.holdsMain()).toBe(true)
    none.flow.none()
    expect(none.log).toEqual(['main shown'])
    none.wait()
    expect(none.log).toEqual(['main shown'])

    const silent = world()
    silent.flow.hold()
    silent.wait()
    expect(silent.log).toEqual(['main shown'])
    expect(SETUP_WAIT_MS).toBeGreaterThan(1_000)
  })

  it.each([
    ['there is no glass', { glass: false }],
    ['the glass can’t be poured', { poured: 'none' as const }],
    ['the main window is in full screen', { fullScreen: true }],
  ])('leaves the steps to the main window where %s', async (_why, options) => {
    const { flow, log } = world(options)
    flow.hold()
    expect(await flow.open()).toBe(false)
    expect(flow.holdsMain()).toBe(false)
    expect(log).not.toContain('setup shown')
    expect(log).not.toContain('pending true')
    if (options.glass !== false) expect(log.at(-1)).toBe('main shown')
  })

  it('leaves them to it, too, when its own page never comes', async () => {
    const it = world()
    it.flow.hold()
    const answer = it.flow.open()
    it.wait()
    expect(await answer).toBe(false)
    expect(it.log).not.toContain('setup shown')
    expect(it.log).not.toContain('told closed')
    expect(it.log.slice(-3)).toEqual(['pending false', 'setup gone', 'main shown'])
  })

  it('leaves them to a main window that came up because the page took too long', async () => {
    const it = world()
    it.flow.hold()
    it.wait()
    expect(await it.flow.open()).toBe(false)
    expect(it.log).toEqual(['main shown'])
    // Asked for again later, they have their own.
    const again = it.flow.open()
    it.paint()
    expect(await again).toBe(true)
    expect(it.log).toContain('main hidden')

    const slow = world()
    slow.flow.hold()
    slow.wait()
    slow.flow.none()
    const asked = slow.flow.open()
    slow.paint()
    expect(await asked).toBe(true)
  })

  it('is not skipped by quitting the app in the middle', async () => {
    const it = await opened({ quitting: true })
    it.log.length = 0
    it.close()
    expect(it.log).toEqual([])
  })

  it('brings itself up, not the main window, while it is there', async () => {
    const { flow, log } = await opened()
    log.length = 0
    expect(flow.toFront()).toBe(true)
    expect(log).toEqual(['setup shown', 'setup focus'])
  })

  it('is tinted as the look that is picked in it, and not once it is gone', async () => {
    const it = await opened()
    it.log.length = 0
    it.look.dark = false
    it.flow.look()
    expect(it.log).toEqual(['tint 255 0.5 in 200'])
    it.close()
    it.log.length = 0
    it.flow.look()
    expect(it.log).toEqual([])
  })

  it('grows into the app, which comes up under it', async () => {
    const { flow, log, wait } = await opened()
    log.length = 0
    flow.finish()
    flow.finish()
    wait()
    expect(log).toEqual([
      'buttons false',
      'main opacity 0',
      'main under',
      'setup on top',
      `setup grows into main in ${SETUP_END.grow}`,
      `main fades to 1 in ${SETUP_END.main}`,
      `setup fades to 0 in ${SETUP_END.clear}`,
      'main opacity 1',
      'setup gone',
      'pending false',
      'main shown',
    ])
    expect(flow.holdsMain()).toBe(false)
    expect(flow.toFront()).toBe(false)
  })

  it('just gives way with reduced motion', async () => {
    const { flow, log } = await opened({ reduced: true })
    log.length = 0
    flow.finish()
    expect(log).toEqual(['main shown', 'setup gone', 'pending false'])
  })

  it('counts as skipped when it is closed', async () => {
    const { flow, log, close } = await opened()
    log.length = 0
    close()
    expect(log).toEqual(['pending false', 'told closed', 'main shown'])
    expect(flow.holdsMain()).toBe(false)
  })

  it('opens once however often the page asks', async () => {
    const it = world()
    const first = it.flow.open()
    expect(await it.flow.open()).toBe(true)
    it.paint()
    await first
    expect(it.log.filter((line) => line === 'made')).toHaveLength(1)
  })
})
