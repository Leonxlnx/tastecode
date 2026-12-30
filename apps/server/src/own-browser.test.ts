import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OwnBrowserStatus } from '@harness/contracts'
import { greetServer, OwnBrowser, type Launch, type OwnBrowserPlaces } from './own-browser.js'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function folder(): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'harness-own-browser-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

const put = (...parts: string[]) => {
  const file = path.join(...parts)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, '')
  return file
}

/** A computer of the test's own: no real browser, program or home folder is looked at. */
function computer(platform: NodeJS.Platform = 'linux') {
  const home = folder()
  const programs = new Map<string, string>([['npx', '/opt/node/bin/npx']])
  const open = new Set<number>()
  const places: OwnBrowserPlaces = {
    platform,
    home,
    env: { LOCALAPPDATA: path.join(home, 'Local') },
    locate: async (command) => programs.get(command),
    listens: async (port) => open.has(port),
  }
  const chrome =
    platform === 'win32'
      ? path.join(home, 'Local', 'Google', 'Chrome', 'User Data')
      : path.join(home, '.config', 'google-chrome')
  const edge =
    platform === 'win32'
      ? path.join(home, 'Local', 'Microsoft', 'Edge', 'User Data')
      : path.join(home, '.config', 'microsoft-edge')
  return { places, programs, open, chrome, edge }
}

function ownBrowser(
  places: OwnBrowserPlaces,
  greet: (launch: Launch) => Promise<string> = async () => 'server',
) {
  let kept: readonly string[] = []
  const told: OwnBrowserStatus[] = []
  const onServers = vi.fn()
  const greeted = vi.fn(greet)
  const own = new OwnBrowser({
    read: () => kept,
    write: (ids) => {
      kept = ids
    },
    onStatus: (status) => told.push(status),
    onServers,
    places,
    greet: greeted,
  })
  return {
    own,
    greeted,
    told,
    onServers,
    kept: () => kept,
    way: (id: string) => own.status().ways.find((one) => one.id === id),
    commands: () =>
      own
        .servers()
        .map((server) =>
          server.enabled && server.transport.type === 'stdio'
            ? [server.id, server.transport.command, ...(server.transport.args ?? [])]
            : [],
        ),
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("the user's own browser", () => {
  it('is off, not looked at and not started until it is connected', async () => {
    const { places } = computer()
    const locate = vi.fn(places.locate)
    const { own, greeted } = ownBrowser({ ...places, locate })
    await own.start()
    const status = await own.refresh()
    expect(status.ways.map((way) => [way.id, way.state])).toEqual([
      ['chrome', 'off'],
      ['playwright', 'off'],
      ['browse', 'off'],
      ['aside', 'off'],
    ])
    expect(own.servers()).toEqual([])
    expect(own.instructions()).toBeUndefined()
    expect(locate).not.toHaveBeenCalled()
    expect(greeted).not.toHaveBeenCalled()
  })

  it('connects Chrome with its documented command, once Chrome lets programs in', async () => {
    const { places, chrome, open } = computer()
    mkdirSync(chrome, { recursive: true })
    const { own, way, commands, kept, onServers } = ownBrowser(places)
    await own.set('chrome', true)
    await settle()
    expect(kept()).toEqual(['chrome'])
    expect(way('chrome')).toEqual({
      id: 'chrome',
      on: true,
      state: 'needs',
      needs: 'permission',
    })
    expect(commands()).toEqual([
      [
        'chrome-devtools',
        '/opt/node/bin/npx',
        '-y',
        'chrome-devtools-mcp@1',
        '--autoConnect',
        '--no-usage-statistics',
        '--no-performance-crux',
      ],
    ])
    expect(onServers).toHaveBeenCalledOnce()

    writeFileSync(path.join(chrome, 'DevToolsActivePort'), '9222\n/devtools/browser/abc')
    expect((await own.refresh()).ways[0]).toMatchObject({ state: 'needs', needs: 'permission' })
    open.add(9222)
    expect((await own.refresh()).ways[0]).toEqual({ id: 'chrome', on: true, state: 'connected' })

    await own.set('chrome', false)
    expect(way('chrome')).toEqual({ id: 'chrome', on: false, state: 'off' })
    expect(own.servers()).toEqual([])
    expect(onServers).toHaveBeenCalledTimes(2)
  })

  it('says when Chrome or Node.js is not on this computer', async () => {
    const { places, programs } = computer()
    const { own, way } = ownBrowser(places)
    await own.set('chrome', true)
    await settle()
    expect(way('chrome')).toMatchObject({ state: 'needs', needs: 'browser' })
    programs.delete('npx')
    await own.set('chrome', true)
    expect(way('chrome')).toMatchObject({ state: 'needs', needs: 'node' })
    expect(own.servers()).toEqual([])
  })

  it('finds the Playwright extension in the browser and profile that have it', async () => {
    const { places, chrome, edge } = computer()
    const extension = ['Extensions', 'mmlmfjhmonkocbjadbfplnigmagldckm', 'manifest.json']
    mkdirSync(path.join(chrome, 'Default'), { recursive: true })
    const { own, way, commands } = ownBrowser(places)
    await own.set('playwright', true)
    await settle()
    expect(way('playwright')).toMatchObject({ state: 'needs', needs: 'extension' })

    put(edge, 'Profile 2', ...extension)
    await own.refresh()
    await settle()
    expect(way('playwright')).toMatchObject({ state: 'connected' })
    const command = ['playwright-extension', '/opt/node/bin/npx', '-y', '@playwright/mcp@0']
    expect(commands()).toEqual([
      [...command, '--extension', '--browser=msedge', '--profile-dir-name=Profile 2'],
    ])

    put(chrome, 'Default', ...extension)
    await own.refresh()
    expect(commands()).toEqual([[...command, '--extension']])
  })

  it('starts what npm put behind a batch file without one on Windows', async () => {
    const { places, programs } = computer('win32')
    const node = folder()
    programs.set('npx', put(node, 'npx.cmd'))
    const { own, way, commands } = ownBrowser(places)
    await own.set('chrome', true)
    expect(way('chrome')).toMatchObject({ needs: 'node' })

    const exe = put(node, 'node.exe')
    const script = put(node, 'node_modules', 'npm', 'bin', 'npx-cli.js')
    await own.refresh()
    expect(commands()[0]!.slice(0, 5)).toEqual([
      'chrome-devtools',
      exe,
      script,
      '-y',
      'chrome-devtools-mcp@1',
    ])
  })

  it('takes OpenCode Browse and Aside as their own installers left them', async () => {
    const { places, programs } = computer()
    const { own, way, commands } = ownBrowser(places, async ({ command }) => path.basename(command))
    await own.set('browse', true)
    await own.set('aside', true)
    expect(way('browse')).toMatchObject({ state: 'needs', needs: 'program' })
    expect(way('aside')).toMatchObject({ state: 'needs', needs: 'program' })
    expect(own.servers()).toEqual([])

    programs.set('browse', '/home/me/.local/bin/browse')
    programs.set('aside', '/home/me/.aside/cli/aside')
    await own.refresh()
    await settle()
    expect(way('browse')).toMatchObject({ state: 'connected' })
    expect(way('aside')).toMatchObject({ state: 'connected' })
    expect(commands()).toEqual([
      ['browse', '/home/me/.local/bin/browse', 'mcp'],
      ['aside', '/home/me/.aside/cli/aside', 'mcp'],
    ])
  })

  it('does not take another program that is called browse, too', async () => {
    const { places, programs } = computer()
    programs.set('browse', '/usr/bin/browse')
    const { own, way } = ownBrowser(places, async () => 'something-else')
    await own.set('browse', true)
    await settle()
    expect(way('browse')).toMatchObject({ state: 'needs', needs: 'program' })
    expect(own.servers()).toEqual([])
  })

  it('leaves a server that does not start out of the chats, and tries again when asked', async () => {
    const { places, programs } = computer()
    programs.set('aside', '/bin/aside')
    let answer: { yes: (name: string) => void; no: (error: Error) => void } | undefined
    const { own, way, greeted, told } = ownBrowser(
      places,
      () => new Promise((yes, no) => (answer = { yes, no })),
    )
    await own.set('aside', true)
    expect(way('aside')).toMatchObject({ state: 'checking' })
    expect(own.servers()).toHaveLength(1)
    answer!.no(new Error('not signed in'))
    await settle()
    expect(way('aside')).toEqual({ id: 'aside', on: true, state: 'failed', error: 'not signed in' })
    expect(own.servers()).toEqual([])
    await own.refresh()
    expect(greeted).toHaveBeenCalledOnce()

    await own.set('aside', true)
    answer!.yes('aside')
    await settle()
    expect(way('aside')).toMatchObject({ state: 'connected' })
    expect(own.servers()).toHaveLength(1)
    expect(told.at(-1)).toEqual(own.status())
  })

  it('drops the answer of a server that was disconnected meanwhile', async () => {
    const { places, programs } = computer()
    programs.set('aside', '/bin/aside')
    let fail = (_error: Error) => {}
    const { own, way } = ownBrowser(places, () => new Promise((_, reject) => (fail = reject)))
    await own.set('aside', true)
    await own.set('aside', false)
    fail(new Error('stopped'))
    await settle()
    expect(way('aside')).toEqual({ id: 'aside', on: false, state: 'off' })
  })

  it('tells a chat which browser is for what, in one sentence', async () => {
    const { places, programs } = computer()
    programs.set('aside', '/bin/aside')
    const { own } = ownBrowser(places)
    await own.set('aside', true)
    const words = own.instructions()!
    expect(words).toContain('own browser_* tools')
    expect(words).toContain('the MCP server "aside" (Aside)')
    expect(words.split('\n')).toHaveLength(2)
  })

  it('refuses a way there is not', async () => {
    const { own, kept } = ownBrowser(computer().places)
    await expect(own.set('other', true)).rejects.toThrow('no such way')
    expect(kept()).toEqual([])
  })
})

describe('greeting a server', () => {
  const script = (text: string) => {
    const file = path.join(folder(), 'server.mjs')
    writeFileSync(file, text)
    return { command: process.execPath, args: [file] }
  }

  it('hears what it calls itself, and stops it', async () => {
    const launch = script(`
      import readline from 'node:readline'
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const { id, method } = JSON.parse(line)
        if (method !== 'initialize') process.exit(3)
        const result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'browse', version: '1' } }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
      })
    `)
    await expect(greetServer(launch, 30_000)).resolves.toBe('browse')
  })

  it('passes on why it did not start', async () => {
    const launch = script(`
      console.error('npm error code ENOTFOUND')
      console.error('npm error network request failed')
      console.error('npm error A complete log of this run can be found in: somewhere')
      process.exit(1)
    `)
    await expect(greetServer(launch, 30_000)).rejects.toThrow('network request failed')
  })
})
