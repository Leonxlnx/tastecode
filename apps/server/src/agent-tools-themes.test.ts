import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AppCommand, AppResult } from '@harness/contracts'
import { BUILT_IN_THEME_IDS } from '@harness/themes'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentToolsEndpoint, type AppToolsBroker } from './agent-tools-mcp.js'
import { AppCommandCoordinator } from './app-commands.js'
import { createThemeTools } from './theme-tools.js'
import { ThemeLibrary } from './themes.js'

/**
 * The agent tools theme_list, theme_read, theme_write and theme_use, end to end over the endpoint
 * an engine talks to: the library on disk behind them, a window that answers beside them.
 */

type Window = { shown: string[]; heard: AppCommand[] }

let data: string
let library: ThemeLibrary
let commands: AppCommandCoordinator<Window>
let endpoint: AgentToolsEndpoint
let planning = false
let call: (name: string, args: unknown) => Promise<{ text: string; isError?: true }>
let names: () => Promise<string[]>

const SELECTION = { follow: 'dark', dark: 'syntax', light: 'syntax' } as const
const TOKYO = {
  name: 'Tokyo rain',
  look: 'dark',
  base: '#12131c',
  text: '#d3d8ea',
  accent: '#f08fb4',
}

function post(url: string, body: string, authorization: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json', authorization } },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => resolve(Buffer.concat(chunks).toString()))
      },
    )
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}

const answerOf = (command: AppCommand): AppResult => {
  if (command.action === 'theme')
    return {
      commandId: command.commandId,
      ok: true,
      used: {
        before: SELECTION,
        after: { ...SELECTION, dark: command.theme },
        problems: [
          { file: 'rain.glsl', key: 'line 3', kind: 'error', reason: '"foo": undeclared' },
        ],
      },
    }
  return {
    commandId: command.commandId,
    ok: true,
    state: {
      settings: [],
      page: 'chat',
      chatShown: true,
      themes: { ...SELECTION, shown: 'dark' },
    },
  }
}

beforeEach(async () => {
  planning = false
  data = realpathSync(mkdtempSync(path.join(tmpdir(), 'harness-theme-tools-')))
  library = new ThemeLibrary({ folder: path.join(data, 'themes'), changed: () => undefined })
  commands = new AppCommandCoordinator<Window>((window, command) => {
    window.heard.push(command)
    queueMicrotask(() => commands.complete(window, answerOf(command)))
  }, 1_000)
  const app: AppToolsBroker = {
    read: (caller, signal) => commands.read(caller.threadId, signal),
    change: (caller, change, signal) => commands.change(caller.threadId, change, signal),
    planning: () => planning,
    themes: createThemeTools(library, commands),
  }
  const nothing = vi.fn(async () => ({}))
  endpoint = new AgentToolsEndpoint(
    { listModels: nothing, start: nothing, wait: nothing, stop: nothing, usageLimits: nothing },
    undefined,
    undefined,
    app,
  )
  const url = await endpoint.url()
  const grant = endpoint.grant()
  grant.bind('chat-1')
  const rpc = async (method: string, params?: unknown) =>
    JSON.parse(
      await post(
        url,
        JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        grant.authorization,
      ),
    ).result
  call = async (name, args) => {
    const result = await rpc('tools/call', { name, arguments: args })
    return { text: result.content[0].text, ...(result.isError ? { isError: true } : {}) }
  }
  names = async () => (await rpc('tools/list')).tools.map((tool: { name: string }) => tool.name)
})
afterEach(async () => {
  await endpoint.close()
  library.close()
  rmSync(data, { recursive: true, force: true, maxRetries: 5 })
})

const openWindow = (): Window => {
  const window: Window = { shown: ['chat-1'], heard: [] }
  commands.setCapability(window, true, window.shown)
  return window
}

describe('theme tools', () => {
  it('are offered with a library behind them', async () => {
    expect(await names()).toEqual(
      expect.arrayContaining(['theme_list', 'theme_read', 'theme_write', 'theme_use']),
    )
  })

  it('make a theme from nothing: the guide, a write, its problems, and its use', async () => {
    const window = openWindow()
    const list = JSON.parse((await call('theme_list', {})).text)
    expect(list.guide).toContain('# Themes')
    // The app shows no backgrounds, so an agent isn't told how to write one.
    expect(list.guide).not.toContain('vec3 paint')
    expect(list.themes[0]).toEqual({ id: 'syntax', name: 'Syntax', looks: ['dark', 'light'] })
    expect(list.themes.map((one: { id: string }) => one.id)).toEqual([...BUILT_IN_THEME_IDS])
    expect(list.using).toEqual({ look: 'dark', dark: 'syntax', light: 'syntax', shown: 'dark' })

    const wrote = JSON.parse(
      (
        await call('theme_write', {
          theme: { ...TOKYO, colors: { 'text-soft': '#2a2c3a' } },
          program: 'vec3 paint(vec2 uv, vec2 px, float t) { while (true) {} return base; }',
        })
      ).text,
    )
    expect(wrote).toMatchObject({ id: 'tokyo-rain', looks: ['dark'] })
    expect(
      wrote.problems.map((one: { file: string; kind: string }) => [one.file, one.kind]),
    ).toEqual([
      ['theme.json', 'corrected'],
      ['wallpaper.glsl', 'error'],
    ])
    expect(wrote.next).toContain('replace: true')

    const again = await call('theme_write', { id: 'tokyo-rain', theme: TOKYO })
    expect(again.isError).toBe(true)
    expect(again.text).toContain('replace')
    const fixed = JSON.parse(
      (
        await call('theme_write', {
          id: 'tokyo-rain',
          theme: TOKYO,
          program: 'vec3 paint(vec2 uv, vec2 px, float t) { return base; }',
          replace: true,
        })
      ).text,
    )
    expect(fixed.problems).toEqual([])

    const read = JSON.parse((await call('theme_read', { id: 'tokyo-rain' })).text)
    expect(JSON.parse(read.theme).name).toBe('Tokyo rain')
    expect(read.programs['wallpaper.glsl']).toContain('return base')

    const used = JSON.parse((await call('theme_use', { id: 'tokyo-rain' })).text)
    expect(used.before.dark).toBe('syntax')
    expect(used.after.dark).toBe('tokyo-rain')
    // What only the graphics card can say comes back too.
    expect(used.problems[0]).toMatchObject({ file: 'rain.glsl', key: 'line 3' })
    expect(window.heard.at(-1)).toMatchObject({ action: 'theme', theme: 'tokyo-rain', show: true })
  })

  it('write one program of two and leave the other as it is', async () => {
    openWindow()
    const program = (body: string) => `vec3 paint(vec2 uv, vec2 px, float t) { ${body} }`
    const side = { base: '#101418', text: '#dfe6ee', accent: '#79b8ff' }
    const theme = {
      name: 'Two skies',
      look: 'both',
      dark: { ...side, wallpaper: { program: 'night.glsl' } },
      light: { ...side, base: '#fafafa', text: '#202020', wallpaper: { program: 'day.glsl' } },
    }
    const write = (more: object) => call('theme_write', { theme, ...more })
    await write({ program: program('return base;'), program_file: 'night.glsl' })
    const id = 'two-skies'
    await write({
      id,
      replace: true,
      program: program('return accent;'),
      program_file: 'day.glsl',
    })
    const read = JSON.parse((await call('theme_read', { id })).text)
    expect(read.programs['night.glsl']).toContain('return base')
    expect(read.programs['day.glsl']).toContain('return accent')
    expect(read.problems.filter((one: { kind: string }) => one.kind === 'error')).toEqual([])
  })

  it('use a theme only in the window that shows the chat, and only looks it has', async () => {
    await call('theme_write', { theme: TOKYO })
    const nowhere = await call('theme_use', { id: 'tokyo-rain' })
    expect(nowhere.isError).toBe(true)
    expect(nowhere.text).toMatch(/window/)
    const window = openWindow()
    const light = await call('theme_use', { id: 'tokyo-rain', look: 'light' })
    expect(light.isError).toBe(true)
    expect(light.text).toContain('only dark')
    const none = await call('theme_use', { id: 'nowhere' })
    expect(none.isError).toBe(true)
    expect(window.heard).toEqual([])
    expect((await call('theme_use', { id: 'syntax' })).isError).toBeUndefined()
  })

  it('write and use nothing in a turn that only plans, and still read', async () => {
    const window = openWindow()
    planning = true
    expect((await call('theme_write', { theme: TOKYO })).text).toContain('only plans')
    expect((await call('theme_use', { id: 'syntax' })).text).toContain('only plans')
    expect((await library.list()).themes).toEqual([])
    expect(window.heard).toEqual([])
    expect((await call('theme_list', {})).isError).toBeUndefined()
  })

  it.each([
    ['theme_read', { id: '../../secret' }],
    ['theme_read', { id: 'none' }],
    ['theme_write', { theme: 'dark' }],
    ['theme_write', { id: '../x', theme: TOKYO }],
    ['theme_write', { id: 'syntax', theme: TOKYO, replace: true }],
    ['theme_write', { theme: TOKYO, threadId: 'chat-2' }],
    ['theme_use', { id: 'syntax', look: 'neon' }],
  ])('refuse %s %j', async (name, args) => {
    openWindow()
    expect((await call(name, args)).isError).toBe(true)
  })
})
