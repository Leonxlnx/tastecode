import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

// Exercise the registered handler without importing main.ts and starting Electron.
const main = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
const start = main.indexOf("  app.on('before-quit', (event) => {")
const end = main.indexOf("\n  app.on('will-quit'", start)
if (start < 0 || end < 0) throw new Error('The main before-quit handler was not found.')

function fixture(
  dispose: () => void | Promise<void>,
  status = 'preparing',
  serverSupervisor?: { stop: () => Promise<void> },
  runningAgents = 0,
  mainWindow?: { isDestroyed: () => boolean; hide: () => void; isFullScreen?: () => boolean },
  platform: NodeJS.Platform = 'win32',
  luneriHost?: { running: boolean; stop: () => Promise<void> },
  closePipes: () => Promise<void> = () => Promise.resolve(),
  asked: { installingUpdate?: boolean; startAgainAfterQuit?: boolean } = {},
) {
  const events: Array<{ preventDefault: ReturnType<typeof vi.fn> }> = []
  const app = Object.assign(new EventEmitter(), {
    quit: vi.fn(() => {
      const event = { preventDefault: vi.fn() }
      events.push(event)
      app.emit('before-quit', event)
    }),
  })
  const context = {
    app,
    appUpdater: {
      state: () => ({ status }),
      dispose: vi.fn(dispose),
      prepareForQuit: vi.fn<(agentsRunning: boolean) => void>(),
    },
    runningAgents,
    waitingForUpdateCleanup: false,
    waitingForServerShutdown: false,
    waitingForHostShutdown: false,
    serverSupervisor,
    luneriHost,
    appIsQuitting: false,
    runMark: { quit: vi.fn(), alive: vi.fn() },
    previewCaptures: { cancelAll: vi.fn() },
    browserPopups: { closeAll: vi.fn() },
    closeSideChat: vi.fn(),
    mainWindowStatePersistence: { saveAndStop: vi.fn() },
    mainWindow,
    utilityPipes: { closeAll: vi.fn((_limitMs: number) => closePipes()) },
    UTILITY_PIPES_CLOSE_LIMIT_MS: 1_500,
    console: { warn: vi.fn() },
    process: { platform },
    Promise,
    setImmediate,
    installingUpdate: false,
    startAgainAfterQuit: false,
    quitFinished: false,
    // The installer or a relaunch comes first (app-end.test.ts); then the app quits.
    finishQuitting: vi.fn(() => {
      context.quitFinished = true
      app.quit()
    }),
    ...asked,
  }
  vm.runInNewContext(main.slice(start, end), context)
  return { ...context, context, events }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('quit during an app update', () => {
  it.each(['downloading', 'preparing'])(
    'blocks repeated quit while %s, then allows the final quit once',
    async (status) => {
      let finish!: () => void
      const cleanup = new Promise<void>((resolve) => (finish = resolve))
      const { app, appUpdater, context, events, mainWindowStatePersistence } = fixture(
        () => cleanup,
        status,
      )

      app.quit()
      app.quit()
      await flush()
      app.quit()
      expect(events).toHaveLength(3)
      for (const event of events) expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(appUpdater.dispose).toHaveBeenCalledOnce()
      expect(context.appIsQuitting).toBe(false)
      expect(mainWindowStatePersistence.saveAndStop).not.toHaveBeenCalled()

      finish()
      await flush()
      expect(app.quit).toHaveBeenCalledTimes(4)
      expect(events[3]!.preventDefault).not.toHaveBeenCalled()
      expect(appUpdater.dispose).toHaveBeenCalledOnce()
      expect(context.waitingForUpdateCleanup).toBe(false)
      expect(context.appIsQuitting).toBe(true)
      expect(mainWindowStatePersistence.saveAndStop).toHaveBeenCalledOnce()
    },
  )

  it.each(['throw', 'reject'])(
    'finishes quitting without an unhandled failure when cleanup can %s',
    async (failure) => {
      const { app, appUpdater, events, context } = fixture(() => {
        const error = new Error('Cleanup failed')
        if (failure === 'throw') throw error
        return Promise.reject(error)
      })

      expect(() => app.quit()).not.toThrow()
      await flush()
      expect(app.quit).toHaveBeenCalledTimes(2)
      expect(events[0]!.preventDefault).toHaveBeenCalledOnce()
      expect(events[1]!.preventDefault).not.toHaveBeenCalled()
      expect(appUpdater.dispose).toHaveBeenCalledOnce()
      expect(context.waitingForUpdateCleanup).toBe(false)
      expect(context.appIsQuitting).toBe(true)
    },
  )

  it('counts as a quit before the server is asked to end, which may have to be forced', async () => {
    const order: string[] = []
    const stop = vi.fn(() => {
      order.push('server stop')
      return new Promise<void>(() => {})
    })
    const { app, runMark } = fixture(() => {}, 'idle', { stop })
    runMark.quit.mockImplementation(() => order.push('mark gone'))
    app.quit()
    await flush()
    expect(order).toEqual(['mark gone', 'server stop'])
  })

  it('lets chats go on in the new build only when the person pressed Update', async () => {
    const stop = vi.fn(() => Promise.resolve())
    // On macOS the system has the update by then and asks the app to quit; elsewhere it is ours.
    for (const platform of ['win32', 'darwin', 'linux'] as const) {
      stop.mockClear()
      const asked = { installingUpdate: true }
      const updating = fixture(
        () => {},
        'ready',
        { stop },
        2,
        undefined,
        platform,
        undefined,
        undefined,
        asked,
      )
      updating.app.quit()
      await flush()
      expect(updating.runMark.quit).not.toHaveBeenCalled()
      // Fresh, however long the last sign of life was ago.
      expect(updating.runMark.alive).toHaveBeenCalledOnce()
      // The chats at work end with the server, in order, and the quit goes through.
      expect(stop).toHaveBeenCalledOnce()
      expect(updating.finishQuitting).toHaveBeenCalledOnce()
    }

    // A ready update that installs unseen while the person quits: they wanted an end.
    const quitting = fixture(() => {}, 'ready', { stop })
    quitting.app.quit()
    await flush()
    expect(quitting.runMark.quit).toHaveBeenCalledOnce()
  })

  it('destroys every pop-up window first, on every quit request, before the server stops', async () => {
    let finish!: () => void
    const order: string[] = []
    const stop = vi.fn(() => {
      order.push('server stop')
      return new Promise<void>((resolve) => (finish = resolve))
    })
    const mainWindow = { isDestroyed: () => false, hide: vi.fn(() => order.push('hide')) }
    const { app, browserPopups } = fixture(() => {}, 'idle', { stop }, 0, mainWindow)
    browserPopups.closeAll.mockImplementation(() => order.push('pop-ups'))
    app.quit()
    await flush()
    // A page in a pop-up can't hold up the quit after the window is hidden and the server stops.
    expect(order).toEqual(['pop-ups', 'hide', 'server stop'])
    // All of them: no app window is named.
    expect(browserPopups.closeAll).toHaveBeenCalledWith()
    finish()
    await flush()
    expect(app.quit).toHaveBeenCalledTimes(2)
    expect(browserPopups.closeAll).toHaveBeenCalledTimes(2)
  })

  it('allows an ordinary quit without starting update cleanup', () => {
    const { app, appUpdater, events } = fixture(() => {}, 'idle')
    app.quit()
    expect(events[0]!.preventDefault).not.toHaveBeenCalled()
    expect(appUpdater.dispose).not.toHaveBeenCalled()
  })

  it('holds repeated quit requests until the owned server flushes and exits', async () => {
    let finish!: () => void
    const stop = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const { app, events, context, mainWindowStatePersistence } = fixture(() => {}, 'idle', { stop })
    app.quit()
    app.quit()
    await flush()
    expect(stop).toHaveBeenCalledOnce()
    for (const event of events) expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(context.waitingForServerShutdown).toBe(true)
    finish()
    await flush()
    expect(events).toHaveLength(3)
    expect(events[2]!.preventDefault).not.toHaveBeenCalled()
    expect(context.waitingForServerShutdown).toBe(false)
    // Saved before the server stopped; the final quit's call is a no-op in the real persistence.
    expect(mainWindowStatePersistence.saveAndStop).toHaveBeenCalledTimes(2)
  })

  it('hides the window, after saving its state, before the server stops', async () => {
    const calls: string[] = []
    const stop = vi.fn(() => {
      calls.push('server')
      return new Promise<void>(() => {})
    })
    const window = {
      isDestroyed: () => false,
      hide: vi.fn(() => {
        calls.push('hide')
      }),
    }
    const { app, events, mainWindowStatePersistence } = fixture(
      () => {},
      'idle',
      { stop },
      0,
      window,
    )
    mainWindowStatePersistence.saveAndStop.mockImplementation(() => {
      calls.push('save')
    })
    app.quit()
    // At once, not after the server: a stop that never settles still leaves no window up.
    expect(calls).toEqual(['save', 'hide'])
    await flush()
    expect(calls).toEqual(['save', 'hide', 'server'])
    expect(events).toHaveLength(1)
    app.quit()
    expect(window.hide).toHaveBeenCalledOnce()
  })

  it('quits without a window to hide', async () => {
    const stop = vi.fn(async () => {})
    const destroyed = { isDestroyed: () => true, hide: vi.fn() }
    const closed = fixture(() => {}, 'idle', { stop }, 0, destroyed)
    expect(() => closed.app.quit()).not.toThrow()
    expect(destroyed.hide).not.toHaveBeenCalled()
    await flush()
    expect(closed.events).toHaveLength(2)

    const none = fixture(() => {}, 'idle', { stop: vi.fn(async () => {}) })
    expect(() => none.app.quit()).not.toThrow()
    await flush()
    expect(none.events).toHaveLength(2)
  })

  it.each([
    ['darwin', true, false],
    ['darwin', false, true],
    ['win32', true, true],
  ] as const)(
    'on %s with full screen %s hides the window: %s',
    async (platform, fullScreen, hidden) => {
      const calls: string[] = []
      const stop = vi.fn(async () => {
        calls.push('server')
      })
      const window = {
        isDestroyed: () => false,
        isFullScreen: () => fullScreen,
        hide: vi.fn(() => {
          calls.push('hide')
        }),
      }
      const { app, events, mainWindowStatePersistence } = fixture(
        () => {},
        'idle',
        { stop },
        0,
        window,
        platform,
      )
      // The final quit's call is a no-op in the real persistence.
      mainWindowStatePersistence.saveAndStop.mockImplementationOnce(() => {
        calls.push('save')
      })
      app.quit()
      await flush()
      // A native full-screen window on macOS stays up while the server stops, as before.
      expect(calls).toEqual(hidden ? ['save', 'hide', 'server'] : ['save', 'server'])
      expect(events).toHaveLength(2)
      expect(events[1]!.preventDefault).not.toHaveBeenCalled()
    },
  )

  it.each(['save', 'hide'])(
    'still stops the server and quits when the %s fails',
    async (failing) => {
      const stop = vi.fn(async () => {})
      const window = {
        isDestroyed: () => false,
        hide: vi.fn(() => {
          if (failing === 'hide') throw new Error('hide failed')
        }),
      }
      const { app, events, context, mainWindowStatePersistence } = fixture(
        () => {},
        'idle',
        { stop },
        0,
        window,
      )
      if (failing === 'save') {
        mainWindowStatePersistence.saveAndStop.mockImplementation(() => {
          throw new Error('save failed')
        })
      }
      expect(() => app.quit()).not.toThrow()
      expect(context.console.warn).toHaveBeenCalledOnce()
      await flush()
      expect(stop).toHaveBeenCalledOnce()
      expect(events).toHaveLength(2)
      expect(events[1]!.preventDefault).not.toHaveBeenCalled()
      expect(context.waitingForServerShutdown).toBe(false)
      // A save that keeps failing is tried once more by the final quit, which still goes through.
      expect(context.console.warn).toHaveBeenCalledTimes(failing === 'save' ? 2 : 1)
    },
  )

  it('tells the updater whether agents ran before the server stops them', async () => {
    const calls: string[] = []
    const stop = vi.fn(async () => {
      calls.push('server')
    })
    const { app, appUpdater, context } = fixture(() => {}, 'ready', { stop }, 2)
    appUpdater.prepareForQuit.mockImplementation((running) => {
      calls.push(`prepare ${running}`)
    })
    app.quit()
    // The stopped agents report in while the server shuts down.
    context.runningAgents = 0
    await flush()
    expect(calls).toEqual(['prepare true', 'server'])
    expect(appUpdater.prepareForQuit.mock.calls[0]).toEqual([true])

    const idle = fixture(() => {}, 'ready')
    idle.app.quit()
    expect(idle.appUpdater.prepareForQuit).toHaveBeenCalledWith(false)
  })

  it('detaches an update before hiding the window and waiting for server shutdown', async () => {
    const calls: string[] = []
    const stop = vi.fn(async () => {
      calls.push('server')
    })
    const window = {
      isDestroyed: () => false,
      hide: () => {
        calls.push('hide')
      },
    }
    const { app, events } = fixture(
      async () => {
        calls.push('update')
      },
      'preparing',
      { stop },
      0,
      window,
    )
    app.quit()
    await flush()
    expect(calls).toEqual(['update', 'hide', 'server'])
    expect(events).toHaveLength(3)
    expect(events[2]!.preventDefault).not.toHaveBeenCalled()
  })
})

describe('the last step of a quit', () => {
  it('comes once, after the server has stopped', async () => {
    const order: string[] = []
    const stop = vi.fn(async () => void order.push('server'))
    const { app, events, finishQuitting } = fixture(
      () => {},
      'ready',
      { stop },
      0,
      undefined,
      'win32',
      undefined,
      () => Promise.resolve(void order.push('pipes')),
      { installingUpdate: true },
    )
    finishQuitting.mockImplementationOnce(() => {
      order.push('installer')
      app.quit()
    })
    app.quit()
    await flush()
    await flush()
    // The installer ends every process of the app by force, so nothing may still be saving.
    expect(order).toEqual(['server', 'pipes', 'installer'])
    expect(events[0]!.preventDefault).toHaveBeenCalledOnce()
  })

  it.each([{ installingUpdate: true }, { startAgainAfterQuit: true }])(
    'also comes when there was no server to wait for: %o',
    async (asked) => {
      const { app, events, finishQuitting } = fixture(
        () => {},
        'ready',
        undefined,
        0,
        undefined,
        'win32',
        undefined,
        undefined,
        asked,
      )
      app.quit()
      expect(events[0]!.preventDefault).toHaveBeenCalledOnce()
      await flush()
      await flush()
      expect(finishQuitting).toHaveBeenCalledOnce()
      expect(events).toHaveLength(2)
      expect(events[1]!.preventDefault).not.toHaveBeenCalled()
    },
  )

  it('opens the app again for a launch that came while it was quitting', () => {
    const source = main.slice(
      main.indexOf('function openAgain(): void {'),
      main.indexOf('\n/** The last step of every quit'),
    )
    const context = {
      appIsQuitting: false,
      waitingForUpdateCleanup: false,
      startAgainAfterQuit: false,
      showMainWindow: vi.fn(),
    }
    // Drop the return type annotation so the slice runs as JavaScript.
    vm.runInNewContext(`${source.replace('(): void', '()')}\nopenAgain()`, context)
    expect(context.showMainWindow).toHaveBeenCalledOnce()
    expect(context.startAgainAfterQuit).toBe(false)
    for (const state of ['appIsQuitting', 'waitingForUpdateCleanup'] as const) {
      Object.assign(context, { appIsQuitting: false, waitingForUpdateCleanup: false })
      Object.assign(context, { [state]: true, startAgainAfterQuit: false })
      vm.runInNewContext('openAgain()', context)
      expect(context.startAgainAfterQuit).toBe(true)
    }
    expect(context.showMainWindow).toHaveBeenCalledOnce()
    expect(main).toContain("app.on('second-instance', openAgain)")
    expect(main).toContain("app.on('activate', openAgain)")
  })
})

describe('Update in the main process', () => {
  /** Main's handler for Update and what it does with the updater's states after it. */
  function updating(platform: NodeJS.Platform, installable = true) {
    let press!: (event: { sender: unknown }) => Promise<boolean>
    let report!: (state: { status: string; error?: string }) => void
    const context = {
      ipcMain: { handle: (_channel: string, listener: typeof press) => (press = listener) },
      requireOwnRenderer: () => {},
      appUpdater: {
        state: () => ({ status: 'ready', version: '0.6.4' }),
        installable: vi.fn(() => installable),
        install: vi.fn(() => true),
        subscribe: (listener: typeof report) => (report = listener),
      },
      installAttempt: { clear: vi.fn() },
      installingUpdate: false,
      appIsQuitting: false,
      updateWindowDismissed: false,
      userTriggeredUpdate: false,
      showUpdateWindow: vi.fn(),
      hideUpdateWindow: vi.fn(),
      showMainWindow: vi.fn(),
      relaunch: vi.fn(),
      mainWindow: undefined,
      PRODUCT_NAME: 'Syntax',
      app: { quit: vi.fn() },
      process: { platform },
      setImmediate: (run: () => void) => run(),
    }
    const slice = (from: string, to: string) => {
      const start = main.indexOf(from)
      return main.slice(start, main.indexOf(to, start))
    }
    vm.runInNewContext(
      slice("ipcMain.handle('harness:installUpdate'", "\nipcMain.on('harness:setUpdateWindow'") +
        slice('    appUpdater.subscribe((state) => {', '\n    appUpdater.start()'),
      context,
    )
    return { context, press: () => press({ sender: {} }), report }
  }

  it('quits first on Windows, where the installer comes last', async () => {
    const { context, press } = updating('win32')
    expect(await press()).toBe(true)
    expect(context.app.quit).toHaveBeenCalledOnce()
    expect(context.appUpdater.install).not.toHaveBeenCalled()
    // Pressed again while it quits, it changes nothing.
    expect(await press()).toBe(true)
    expect(context.app.quit).toHaveBeenCalledOnce()
  })

  it('hands the update over first on macOS, which quits the app itself', async () => {
    const { context, press } = updating('darwin')
    expect(await press()).toBe(true)
    expect(context.appUpdater.install).toHaveBeenCalledOnce()
    expect(context.app.quit).not.toHaveBeenCalled()
  })

  it('has the window that says so before macOS closes all and waits until none is left', async () => {
    const { context, press } = updating('darwin')
    let loaded!: () => void
    const show = vi.fn(() => expect(context.appUpdater.install).not.toHaveBeenCalled())
    Object.assign(context, {
      updateProgressWindow: undefined,
      pendingUpdateWindowState: null,
      productIconPath: 'icon.png',
      console,
      loadUpdateWindowModule: () =>
        new Promise((resolve) => {
          loaded = () => resolve({ createUpdateProgressWindow: () => ({ show }) })
        }),
    })
    const from = main.indexOf('function showUpdateWindow(')
    // Without its types the slice runs as JavaScript.
    vm.runInNewContext(
      main
        .slice(from, main.indexOf('\nfunction hideUpdateWindow', from))
        .replace(/^.*\{/, 'function showUpdateWindow(state) {'),
      context,
    )
    const pressed = press()
    await flush()
    expect(context.appUpdater.install).not.toHaveBeenCalled()
    loaded()
    expect(await pressed).toBe(true)
    expect(show).toHaveBeenCalledOnce()
    expect(context.appUpdater.install).toHaveBeenCalledOnce()
  })

  it('stays open for an update that cannot be installed', async () => {
    const { context, press } = updating('win32', false)
    expect(await press()).toBe(false)
    expect(context.installingUpdate).toBe(false)
    expect(context.showUpdateWindow).not.toHaveBeenCalled()
    expect(context.app.quit).not.toHaveBeenCalled()
  })

  it('brings the window back when the install fails after it was accepted', async () => {
    const { context, press, report } = updating('darwin')
    await press()
    report({ status: 'error', error: 'read-only volume' })
    expect(context.installingUpdate).toBe(false)
    expect(context.hideUpdateWindow).toHaveBeenCalledOnce()
    expect(context.showMainWindow).toHaveBeenCalledOnce()
    // The window says why now, so the next start has nothing to add.
    expect(context.installAttempt.clear).toHaveBeenCalledOnce()
    // Retry and Update work as before.
    expect(await press()).toBe(true)
    expect(context.appUpdater.install).toHaveBeenCalledTimes(2)
  })

  it('starts the app again when the installer fails at the end of the quit', async () => {
    const { context, press, report } = updating('win32')
    await press()
    context.appIsQuitting = true
    report({ status: 'error', error: 'spawn EACCES' })
    expect(context.relaunch).toHaveBeenCalledOnce()
    expect(context.showMainWindow).not.toHaveBeenCalled()
    // Kept, so the app says at its next start that the update did not install.
    expect(context.installAttempt.clear).not.toHaveBeenCalled()
  })

  it('finishes the quit when macOS turns the update down after the quit was left to it', () => {
    const { context, report } = updating('darwin')
    // The app was opened again while it was quitting, so the quit ended in an install (endApp).
    Object.assign(context, { appIsQuitting: true, installingUpdate: true })
    context.relaunch.mockImplementation(() => {
      // A relaunch only starts the app once this one has exited.
      expect(context.app.quit).not.toHaveBeenCalled()
    })
    report({ status: 'error', error: 'read-only volume' })
    expect(context.relaunch).toHaveBeenCalledOnce()
    expect(context.app.quit).toHaveBeenCalledOnce()
    expect(context.showMainWindow).not.toHaveBeenCalled()
  })
})

describe('an update that installs as the app exits', () => {
  it.each([
    ['is remembered, because nobody hears it fail', '0.6.4', false, ['0.6.4']],
    ['is not there when the quit installs nothing', undefined, false, []],
    ['was remembered at the press of Update already', '0.6.4', true, []],
  ])('%s', (_case, version, installingUpdate, remembered) => {
    let exit!: () => void
    const stop = () => {}
    const started = vi.fn()
    const from = main.indexOf("  app.on('will-quit'")
    vm.runInNewContext(main.slice(from, main.indexOf('\n  void app.whenReady()', from)), {
      app: { on: (_name: string, listener: () => void) => (exit = listener) },
      chatNotifier: { dispose: stop },
      installingUpdate,
      installAttempt: { started },
      appUpdater: { installsOnQuit: () => version, dispose: stop },
      updateProgressWindow: undefined,
      macOSHaptics: { stop },
      keepAwake: { dispose: stop },
      serverSupervisor: undefined,
      luneriHost: undefined,
      tray: undefined,
    })
    exit()
    expect(started.mock.calls.flat()).toEqual(remembered)
  })
})

describe('quit with the interface host running', () => {
  it('waits for the host to end its terminals when no server is owned', async () => {
    let finish!: () => void
    const stopped = new Promise<void>((resolve) => (finish = resolve))
    const host = { running: true, stop: vi.fn(() => stopped) }
    const { app, events, context } = fixture(
      () => {},
      'idle',
      undefined,
      0,
      undefined,
      'win32',
      host,
    )
    app.quit()
    expect(events[0]!.preventDefault).toHaveBeenCalledOnce()
    await flush()
    expect(host.stop).toHaveBeenCalledOnce()
    app.quit()
    expect(events[1]!.preventDefault).toHaveBeenCalledOnce()
    host.running = false
    finish()
    await flush()
    await flush()
    expect(context.waitingForHostShutdown).toBe(false)
    expect(app.quit).toHaveBeenCalledTimes(3)
    expect(events[2]!.preventDefault).not.toHaveBeenCalled()
  })

  it('stops the host together with the owned server', async () => {
    const host = {
      running: true,
      stop: vi.fn(async () => {
        host.running = false
      }),
    }
    const server = { stop: vi.fn(async () => {}) }
    const { app, events } = fixture(() => {}, 'idle', server, 0, undefined, 'win32', host)
    app.quit()
    expect(server.stop).not.toHaveBeenCalled()
    await flush()
    expect(server.stop).toHaveBeenCalledOnce()
    expect(host.stop).toHaveBeenCalledOnce()
    await flush()
    expect(events.at(-1)!.preventDefault).not.toHaveBeenCalled()
  })
})

describe("the utility processes' output pipes", () => {
  it.each([
    ['the owned server', true],
    ['only the host', false],
  ])('closes them after %s stopped and quits only once they are closed', async (_, owned) => {
    let closed!: () => void
    const pipesClosed = new Promise<void>((resolve) => (closed = resolve))
    const order: string[] = []
    const host = {
      running: true,
      stop: vi.fn(async () => {
        order.push('host stop')
        host.running = false
      }),
    }
    const server = owned
      ? {
          stop: vi.fn(async () => {
            order.push('server stop')
          }),
        }
      : undefined
    const { app, utilityPipes } = fixture(
      () => {},
      'idle',
      server,
      0,
      undefined,
      'win32',
      host,
      () => {
        order.push('pipes')
        return pipesClosed
      },
    )
    app.quit()
    await flush()
    await flush()
    expect(utilityPipes.closeAll).toHaveBeenCalledOnce()
    expect(order.at(-1)).toBe('pipes')
    expect(app.quit).toHaveBeenCalledTimes(1)
    closed()
    await flush()
    expect(app.quit).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['the owned server', true],
    ['only the host', false],
  ])('passes the limit and still quits after %s when closing them fails', async (_, owned) => {
    const host = {
      running: true,
      stop: vi.fn(async () => {
        host.running = false
      }),
    }
    const server = owned ? { stop: vi.fn(async () => {}) } : undefined
    const { app, utilityPipes } = fixture(
      () => {},
      'idle',
      server,
      0,
      undefined,
      'win32',
      host,
      () => Promise.reject(new Error('pipes failed')),
    )
    app.quit()
    await flush()
    await flush()
    expect(utilityPipes.closeAll).toHaveBeenCalledWith(1_500)
    expect(app.quit).toHaveBeenCalledTimes(2)
  })
})

describe('while the app quits', () => {
  it('does not bring the hidden window back', () => {
    const source = main.slice(
      main.indexOf('function showMainWindow(): void {'),
      main.indexOf('\nfunction createBackgroundTray'),
    )
    const window = {
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
    }
    const context = {
      appIsQuitting: true,
      mainWindow: window as typeof window | undefined,
      createWindow: vi.fn(),
      restoreMainWindowPresence: vi.fn(),
      reviveCrashedPage: vi.fn(),
      setupFlow: { holdsMain: () => false },
      process,
      app: {},
    }
    // Drop the one return type annotation so the slice runs as JavaScript.
    vm.runInNewContext(`${source.replace('(): void', '()')}\nshowMainWindow()`, context)
    expect(window.show).not.toHaveBeenCalled()
    expect(context.createWindow).not.toHaveBeenCalled()

    context.appIsQuitting = false
    vm.runInNewContext('showMainWindow()', context)
    expect(window.show).toHaveBeenCalledOnce()
    context.mainWindow = undefined
    vm.runInNewContext('showMainWindow()', context)
    expect(context.createWindow).toHaveBeenCalledOnce()
  })

  it('brings the first start’s own window up in place of the one behind it', () => {
    const source = main.slice(
      main.indexOf('function showMainWindow(): void {'),
      main.indexOf('\nfunction createBackgroundTray'),
    )
    const context = {
      appIsQuitting: false,
      mainWindow: {
        isDestroyed: () => false,
        isMinimized: () => false,
        show: vi.fn(),
        focus: vi.fn(),
      },
      createWindow: vi.fn(),
      restoreMainWindowPresence: vi.fn(),
      reviveCrashedPage: vi.fn(),
      setupFlow: { holdsMain: () => true, toFront: vi.fn() },
      process,
      app: {},
    }
    vm.runInNewContext(`${source.replace('(): void', '()')}\nshowMainWindow()`, context)
    expect(context.setupFlow.toFront).toHaveBeenCalledOnce()
    expect(context.mainWindow.show).not.toHaveBeenCalled()
    expect(context.createWindow).not.toHaveBeenCalled()
  })

  it('announces none of the chats the quit stops', () => {
    const start = main.indexOf("ipcMain.on('harness:chatAttention'")
    const source = main.slice(
      start,
      main.indexOf("\nipcMain.on('harness:suspendMenuShortcuts'", start),
    )
    let handler!: (event: { sender: unknown }, report: unknown) => void
    const page = { send: vi.fn() }
    const context = {
      ipcMain: { on: (_channel: string, listener: typeof handler) => (handler = listener) },
      isOwnRenderer: () => true,
      mainWindow: { webContents: page },
      chatNotifier: { report: vi.fn() },
      chatToOpen: undefined,
      appIsQuitting: false,
      process: { platform: 'win32' },
    }
    // Drop the handler's one type annotation so the slice runs as JavaScript.
    vm.runInNewContext(source.replace('report: unknown', 'report'), context)
    const report = { mode: 'needs-you-or-finished', chats: [] }
    handler({ sender: page }, report)
    expect(context.chatNotifier.report).toHaveBeenCalledExactlyOnceWith(report)
    context.appIsQuitting = true
    handler({ sender: page }, report)
    expect(context.chatNotifier.report).toHaveBeenCalledOnce()
  })
})
