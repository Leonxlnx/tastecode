import { describe, expect, it, vi } from 'vitest'
import { endApp } from './app-end.js'

function ending(
  options: {
    installRequested?: boolean
    startAgain?: boolean
    onQuit?: string
    installs?: boolean
  } = {},
) {
  const calls: string[] = []
  const note = (name: string) => vi.fn(() => void calls.push(name))
  endApp({
    updater: {
      install: () => {
        calls.push('install')
        return options.installs ?? true
      },
      installsOnQuit: () => options.onQuit,
    },
    installRequested: options.installRequested ?? false,
    startAgain: options.startAgain ?? false,
    onInstall: note('installing'),
    relaunch: note('relaunch'),
    quit: note('quit'),
  })
  return calls
}

describe('the end of a quit', () => {
  it('just quits, also with an update that installs itself on the way out', () => {
    expect(ending()).toEqual(['quit'])
    expect(ending({ onQuit: '0.6.4' })).toEqual(['quit'])
  })

  it('starts the installer after Update, which quits the app and opens it again', () => {
    expect(ending({ installRequested: true })).toEqual(['installing', 'install'])
  })

  it('comes back when the installer could not be started', () => {
    expect(ending({ installRequested: true, installs: false })).toEqual([
      'installing',
      'install',
      'relaunch',
      'quit',
    ])
  })

  it('starts again for someone who opened the app while it was quitting', () => {
    expect(ending({ startAgain: true })).toEqual(['relaunch', 'quit'])
  })

  it('lets the installer bring the app back when that quit installs an update', () => {
    expect(ending({ startAgain: true, onQuit: '0.6.4' })).toEqual(['installing', 'install'])
  })
})
